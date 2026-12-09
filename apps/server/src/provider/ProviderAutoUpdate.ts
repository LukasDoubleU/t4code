import type { ProviderDriverKind, ProviderInstanceId, ServerProvider } from "@t3tools/contracts";
import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Queue from "effect/Queue";
import type * as Scope from "effect/Scope";
import * as Semaphore from "effect/Semaphore";
import * as Stream from "effect/Stream";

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

/**
 * The version to install when the update prompt would offer a one-click Update; `ownQueued` is an
 * instance this service holds queued while turns run.
 */
function autoUpdateVersion(provider: ServerProvider, ownQueued: boolean): string | null {
  const advisory = provider.versionAdvisory;
  const updateStatus = provider.updateState?.status;
  return provider.enabled &&
    provider.installed &&
    advisory?.status === "behind_latest" &&
    advisory.canUpdate &&
    provider.compatibilityAdvisory?.latestVersionStatus !== "broken" &&
    provider.compatibilityAdvisory?.latestVersionStatus !== "unsupported" &&
    updateStatus !== "running" &&
    (updateStatus !== "queued" || ownQueued)
    ? advisory.latestVersion
    : null;
}

export class ProviderAutoUpdate extends Context.Service<
  ProviderAutoUpdate,
  {
    /**
     * Updates each provider the last check found behind, through the Update button's operation,
     * once no turn of that provider runs. Each instance tries a version once, so a failure leaves
     * the normal prompt.
     */
    readonly check: Effect.Effect<void>;
    /** Checks on start, after each provider check, settings change, and finished run. */
    readonly start: () => Effect.Effect<void, never, Scope.Scope>;
  }
>()("t3/provider/ProviderAutoUpdate") {}

const make = Effect.gen(function* () {
  const providerRegistry = yield* ProviderRegistry.ProviderRegistry;
  const maintenanceRunner = yield* ProviderMaintenanceRunner.ProviderMaintenanceRunner;
  const serverSettings = yield* ServerSettings.ServerSettingsService;
  const threads = yield* ThreadManagementService.ThreadManagementService;
  const attempted = new Map<ProviderInstanceId, string>();
  const waiting = new Set<ProviderInstanceId>();
  const passes = yield* Semaphore.make(1);

  // Clients show a queued update instead of the prompt. `keep` are about to update, so their
  // state is not cleared first.
  const setWaiting = Effect.fn("ProviderAutoUpdate.setWaiting")(function* (
    instanceIds: ReadonlyArray<ProviderInstanceId>,
    keep: ReadonlyArray<ProviderInstanceId> = [],
  ) {
    const added = instanceIds.filter((id) => !waiting.has(id));
    const removed = [...waiting].filter((id) => !instanceIds.includes(id) && !keep.includes(id));
    waiting.clear();
    for (const id of instanceIds) waiting.add(id);
    if (removed.length > 0) {
      yield* providerRegistry.setProviderMaintenanceActionState({
        instanceIds: removed,
        action: "update",
        state: null,
      });
    }
    if (added.length > 0) {
      yield* providerRegistry.setProviderMaintenanceActionState({
        instanceIds: added,
        action: "update",
        state: {
          status: "queued",
          startedAt: null,
          finishedAt: null,
          message: "Waiting for running turns to finish.",
          output: null,
        },
      });
    }
  });

  const driversWithRunningTurns = Effect.fn("ProviderAutoUpdate.driversWithRunningTurns")(
    function* (providers: ReadonlyArray<ServerProvider>) {
      const driverByInstance = new Map(providers.map((p) => [p.instanceId, p.driver] as const));
      const snapshot = yield* threads.getShellSnapshot();
      const drivers = new Set<ProviderDriverKind>();
      for (const shell of snapshot.threads) {
        const driver = driverByInstance.get(shell.providerInstanceId);
        if (driver !== undefined && (shell.activityRunStatus ?? null) !== null) drivers.add(driver);
      }
      return drivers;
    },
  );

  const runPass = Effect.fn("ProviderAutoUpdate.check")(function* () {
    const settings = yield* serverSettings.getSettings;
    const providers = yield* providerRegistry.getProviders;
    const pendingVersion = (provider: ServerProvider, ownQueued: boolean) => {
      const version = autoUpdateVersion(provider, ownQueued);
      return version !== null && attempted.get(provider.instanceId) !== version ? version : null;
    };
    const candidates =
      settings.enableProviderUpdateChecks && settings.autoUpdateProviders
        ? providers.filter(
            (provider) => pendingVersion(provider, waiting.has(provider.instanceId)) !== null,
          )
        : [];
    if (candidates.length === 0) return yield* setWaiting([]);

    // An update replaces the binary every instance of the driver may run, so any of their turns holds it.
    const busyDrivers = yield* driversWithRunningTurns(providers);
    const blocked = candidates.filter((provider) => busyDrivers.has(provider.driver));
    const ready = candidates.filter((provider) => !busyDrivers.has(provider.driver));
    yield* setWaiting(
      blocked.map((provider) => provider.instanceId),
      ready.map((provider) => provider.instanceId),
    );
    for (const candidate of ready) {
      // An earlier update in this pass may have covered this instance's installation too.
      const current = (yield* providerRegistry.getProviders).find(
        (provider) => provider.instanceId === candidate.instanceId,
      );
      // Its queued state, if any, is the one this pass set and kept for the update.
      const version = current === undefined ? null : pendingVersion(current, true);
      if (version === null) continue;
      attempted.set(candidate.instanceId, version);
      yield* Effect.logInfo("Updating provider automatically", {
        provider: candidate.driver,
        instanceId: candidate.instanceId,
        version,
      });
      yield* maintenanceRunner
        .updateProvider({ provider: candidate.driver, instanceId: candidate.instanceId })
        .pipe(
          Effect.catch((error) =>
            Effect.logWarning("Automatic provider update failed", {
              provider: candidate.driver,
              instanceId: candidate.instanceId,
              reason: error.reason,
            }),
          ),
        );
    }
  });

  const check = passes
    .withPermits(1)(runPass())
    .pipe(Effect.ignoreCause({ log: true }));

  const start: ProviderAutoUpdate["Service"]["start"] = Effect.fn("ProviderAutoUpdate.start")(
    function* () {
      const wakes = yield* Queue.sliding<void>(1);
      const wake = Queue.offer(wakes, undefined).pipe(Effect.asVoid);
      yield* forkParked(
        Effect.gen(function* () {
          yield* wake;
          return yield* Effect.forever(Queue.take(wakes).pipe(Effect.andThen(check)));
        }),
      );
      // Each provider check publishes the list, so this follows the check's own cadence.
      yield* forkParked(Stream.runForEach(providerRegistry.streamChanges, () => wake));
      yield* forkParked(Stream.runForEach(serverSettings.streamChanges, () => wake));
      yield* forkParked(
        threads.streamDomainEvents.pipe(
          Stream.filter(
            (event) =>
              waiting.size > 0 &&
              event.type === "run.updated" &&
              RUN_END_STATUSES.includes(event.payload.status),
          ),
          Stream.runForEach(() => wake),
          Effect.ignoreCause({ log: true }),
        ),
      );
    },
  );

  return ProviderAutoUpdate.of({ check, start });
});

export const layer = Layer.effect(ProviderAutoUpdate, make);
