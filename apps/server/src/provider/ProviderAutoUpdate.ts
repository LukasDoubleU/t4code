import type { ProviderInstanceId, ServerProvider } from "@t3tools/contracts";
import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Queue from "effect/Queue";
import * as Schedule from "effect/Schedule";
import type * as Scope from "effect/Scope";
import * as Semaphore from "effect/Semaphore";
import * as Stream from "effect/Stream";

import * as ServerConfig from "../config.ts";
import * as ProjectionStore from "../orchestration-v2/ProjectionStore.ts";
import * as ThreadManagementService from "../orchestration-v2/ThreadManagementService.ts";
import { forkParked } from "../serverActivation.ts";
import * as ServerSettings from "../serverSettings.ts";
import * as ProviderMaintenanceRunner from "./providerMaintenanceRunner.ts";
import * as ProviderRegistry from "./ProviderRegistry.ts";

const RUN_END_STATUSES: ReadonlyArray<string> = [
  "completed",
  "failed",
  "cancelled",
  "interrupted",
  "rolled_back",
];

/** The version to install when the update prompt would offer a one-click Update. */
function autoUpdateVersion(provider: ServerProvider): string | null {
  const advisory = provider.versionAdvisory;
  const updateStatus = provider.updateState?.status;
  return provider.enabled &&
    provider.installed &&
    advisory?.status === "behind_latest" &&
    advisory.canUpdate &&
    provider.compatibilityAdvisory?.latestVersionStatus !== "broken" &&
    provider.compatibilityAdvisory?.latestVersionStatus !== "unsupported" &&
    updateStatus !== "queued" &&
    updateStatus !== "running"
    ? advisory.latestVersion
    : null;
}

export class ProviderAutoUpdate extends Context.Service<
  ProviderAutoUpdate,
  {
    /**
     * Updates one provider the last check found behind, through the Update button's operation,
     * when no run of its driver is active. Each instance tries a version once, so a failure
     * leaves the normal prompt. Succeeds with whether it ran an update.
     */
    readonly check: Effect.Effect<boolean>;
    /** Checks on start, after each provider check, settings change, and finished run. */
    readonly start: () => Effect.Effect<void, never, Scope.Scope>;
  }
>()("t3/provider/ProviderAutoUpdate") {}

const make = Effect.gen(function* () {
  const config = yield* ServerConfig.ServerConfig;
  const providerRegistry = yield* ProviderRegistry.ProviderRegistry;
  const maintenanceRunner = yield* ProviderMaintenanceRunner.ProviderMaintenanceRunner;
  const serverSettings = yield* ServerSettings.ServerSettingsService;
  const projections = yield* ProjectionStore.ProjectionStoreV2;
  const threads = yield* ThreadManagementService.ThreadManagementService;
  const attempted = new Map<ProviderInstanceId, string>();
  const passes = yield* Semaphore.make(1);
  // Whether the last pass left a found version waiting for runs, so run ends are worth a pass.
  let held = false;

  const pendingCandidates = Effect.fn("ProviderAutoUpdate.pendingCandidates")(function* () {
    const settings = yield* serverSettings.getSettings;
    if (!settings.enableProviderUpdateChecks || !settings.autoUpdateProviders) return [];
    const providers = yield* providerRegistry.getProviders;
    return providers.flatMap((provider) => {
      const version = autoUpdateVersion(provider);
      return version !== null && attempted.get(provider.instanceId) !== version
        ? [{ provider, version }]
        : [];
    });
  });

  // An update replaces the binary every instance of the driver may run, so any of their runs holds it.
  const busyDrivers = Effect.fn("ProviderAutoUpdate.busyDrivers")(function* () {
    const active = new Set(yield* projections.listInstancesWithActiveRuns());
    const providers = yield* providerRegistry.getProviders;
    return new Set(
      providers
        .filter((provider) => active.has(provider.instanceId))
        .map((provider) => provider.driver),
    );
  });

  // One update per pass, so each update follows a fresh read of the setting, rows and runs.
  const runPass = Effect.fn("ProviderAutoUpdate.check")(function* () {
    const candidates = yield* pendingCandidates();
    if (candidates.length === 0) {
      held = false;
      return false;
    }
    const busy = yield* busyDrivers();
    held = candidates.some(({ provider }) => busy.has(provider.driver));
    const next = candidates.find(({ provider }) => !busy.has(provider.driver));
    if (next === undefined) return false;
    const { provider, version } = next;
    attempted.set(provider.instanceId, version);
    yield* Effect.logInfo("Updating provider automatically", {
      provider: provider.driver,
      instanceId: provider.instanceId,
      version,
    });
    yield* maintenanceRunner
      .updateProvider({ provider: provider.driver, instanceId: provider.instanceId })
      .pipe(
        Effect.catch((error) =>
          Effect.logWarning("Automatic provider update failed", {
            provider: provider.driver,
            instanceId: provider.instanceId,
            reason: error.reason,
          }),
        ),
      );
    return true;
  });

  const check = passes
    .withPermits(1)(runPass())
    .pipe(Effect.catchCause((cause) => Effect.logError(cause).pipe(Effect.as(false))));

  const start: ProviderAutoUpdate["Service"]["start"] = Effect.fn("ProviderAutoUpdate.start")(
    function* () {
      // A dev server sees only its own runs but would replace the machine's CLIs.
      if (config.devUrl !== undefined) return;
      const wakes = yield* Queue.sliding<void>(1);
      const wake = Queue.offer(wakes, undefined).pipe(Effect.asVoid);
      yield* forkParked(
        Effect.gen(function* () {
          yield* wake;
          return yield* Effect.forever(
            Queue.take(wakes).pipe(
              Effect.andThen(check),
              // Wakes during an update coalesce; after one, other candidates need another pass.
              Effect.flatMap((updated) => (updated ? wake : Effect.void)),
            ),
          );
        }),
      );
      // Each provider check publishes the list, so this follows the check's own cadence.
      yield* forkParked(Stream.runForEach(providerRegistry.streamChanges, () => wake));
      yield* forkParked(Stream.runForEach(serverSettings.streamChanges, () => wake));
      yield* forkParked(
        threads.streamDomainEvents.pipe(
          Stream.filter(
            (event) =>
              held &&
              event.type === "run.updated" &&
              RUN_END_STATUSES.includes(event.payload.status),
          ),
          Stream.runForEach(() => wake),
          Effect.catchCause((cause) =>
            Effect.logWarning("Run events for automatic provider updates stopped", { cause }),
          ),
          // Resubscribe, or an update held for running work would wait for the next check.
          Effect.repeat(Schedule.spaced("5 seconds")),
        ),
      );
    },
  );

  return ProviderAutoUpdate.of({ check, start });
});

export const layer = Layer.effect(ProviderAutoUpdate, make);
