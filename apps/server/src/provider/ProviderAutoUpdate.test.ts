import { assert, describe, it } from "@effect/vitest";
import {
  ProjectId,
  ProviderDriverKind,
  ProviderInstanceId,
  ServerProviderUpdateError,
  ThreadId,
  type OrchestrationV2ThreadShell,
  type ServerProvider,
} from "@t3tools/contracts";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Ref from "effect/Ref";
import * as Stream from "effect/Stream";

import * as ThreadManagementService from "../orchestration-v2/ThreadManagementService.ts";
import * as ServerSettings from "../serverSettings.ts";
import * as ProviderAutoUpdate from "./ProviderAutoUpdate.ts";
import * as ProviderMaintenanceRunner from "./providerMaintenanceRunner.ts";
import * as ProviderRegistry from "./ProviderRegistry.ts";

const CLAUDE = ProviderDriverKind.make("claudeAgent");
const CODEX = ProviderDriverKind.make("codex");
const CLAUDE_MAIN = ProviderInstanceId.make("claudeAgent");
const CLAUDE_WORK = ProviderInstanceId.make("claudeAgent_work");
const CODEX_MAIN = ProviderInstanceId.make("codex");
const NOW = "2026-12-01T12:00:00.000Z";

function provider(input: {
  readonly instanceId: ProviderInstanceId;
  readonly driver: ProviderDriverKind;
  readonly latestVersion: string;
  readonly canUpdate?: boolean;
}): ServerProvider {
  return {
    instanceId: input.instanceId,
    driver: input.driver,
    enabled: true,
    installed: true,
    version: "1.0.0",
    status: "ready",
    auth: { status: "authenticated" },
    checkedAt: NOW,
    models: [],
    slashCommands: [],
    skills: [],
    versionAdvisory: {
      status: input.latestVersion === "1.0.0" ? "current" : "behind_latest",
      currentVersion: "1.0.0",
      latestVersion: input.latestVersion,
      updateCommand: null,
      canUpdate: input.canUpdate ?? true,
      checkedAt: NOW,
      message: null,
    },
  };
}

function shell(
  id: string,
  providerInstanceId: ProviderInstanceId,
  activityRunStatus: OrchestrationV2ThreadShell["activityRunStatus"],
): OrchestrationV2ThreadShell {
  const threadId = ThreadId.make(id);
  return {
    id: threadId,
    projectId: ProjectId.make("project"),
    title: "Thread",
    providerInstanceId,
    modelSelection: { instanceId: providerInstanceId, model: "test-model" },
    runtimeMode: "full-access",
    interactionMode: "default",
    worktreePath: null,
    activeProviderThreadId: null,
    lineage: { rootThreadId: threadId, parentThreadId: null, relationshipToParent: null },
    forkedFrom: null,
    createdBy: "user",
    creationSource: "web",
    activeRunId: null,
    latestVisibleMessage: null,
    hasActionableProposedPlan: false,
    itemCount: 0,
    visibleItemCount: 0,
    lastVisitedAt: null,
    deletedAt: null,
    branch: null,
    linkedPullRequest: null,
    status: "running",
    activityRunStatus,
    pendingRuntimeRequest: null,
    pendingBackgroundTasks: [],
    latestRunId: null,
    latestRunRequestedAt: null,
    latestRunStartedAt: null,
    latestRunCompletedAt: null,
    latestUserMessageAt: null,
    createdAt: DateTime.makeUnsafe(NOW),
    updatedAt: DateTime.makeUnsafe(NOW),
    archivedAt: null,
    settledOverride: null,
    settledAt: null,
    snoozedUntil: null,
    snoozedAt: null,
    pinnedAt: null,
  };
}

// The runner fails every update the way the Update button sees it: a failed state on the row.
const makeHarness = Effect.fn("makeHarness")(function* (
  initialProviders: ReadonlyArray<ServerProvider>,
) {
  const providers = yield* Ref.make(initialProviders);
  const shells = yield* Ref.make<ReadonlyArray<OrchestrationV2ThreadShell>>([]);
  const updates = yield* Ref.make<ReadonlyArray<ProviderInstanceId | undefined>>([]);
  const setState: ProviderRegistry.ProviderRegistry["Service"]["setProviderMaintenanceActionState"] =
    ({ instanceIds, state }) =>
      Ref.updateAndGet(providers, (rows) =>
        rows.map((row) => {
          if (!instanceIds.includes(row.instanceId)) return row;
          const { updateState: _previous, ...rest } = row;
          return state === null ? rest : { ...row, updateState: state };
        }),
      );
  const layer = ProviderAutoUpdate.layer.pipe(
    Layer.provide(
      Layer.mergeAll(
        Layer.mock(ProviderRegistry.ProviderRegistry)({
          getProviders: Ref.get(providers),
          setProviderMaintenanceActionState: setState,
          streamChanges: Stream.never,
        }),
        Layer.mock(ProviderMaintenanceRunner.ProviderMaintenanceRunner)({
          updateProvider: (target) =>
            Effect.gen(function* () {
              const instanceId = typeof target === "string" ? undefined : target.instanceId;
              yield* Ref.update(updates, (calls) => [...calls, instanceId]);
              yield* setState({
                instanceIds: instanceId === undefined ? [] : [instanceId],
                action: "update",
                state: {
                  status: "failed",
                  startedAt: NOW,
                  finishedAt: NOW,
                  message: "Update command exited with code 1.",
                  output: null,
                },
              });
              return yield* new ServerProviderUpdateError({
                provider: typeof target === "string" ? target : target.provider,
                reason: "Update command exited with code 1.",
              });
            }),
        }),
        Layer.mock(ThreadManagementService.ThreadManagementService)({
          getShellSnapshot: () =>
            Ref.get(shells).pipe(
              Effect.map((threads) => ({
                schemaVersion: 1,
                snapshotSequence: 0,
                threads,
                archivedThreads: [],
              })),
            ),
          streamDomainEvents: Stream.never,
        }),
      ),
    ),
    Layer.provideMerge(ServerSettings.ServerSettingsService.layerTest()),
  );
  return { providers, shells, updates, layer };
});

describe("ProviderAutoUpdate", () => {
  it.effect("tries each found version once, and only with the setting on", () =>
    Effect.gen(function* () {
      const harness = yield* makeHarness([
        provider({ instanceId: CLAUDE_MAIN, driver: CLAUDE, latestVersion: "2.0.0" }),
        provider({
          instanceId: CODEX_MAIN,
          driver: CODEX,
          latestVersion: "2.0.0",
          canUpdate: false,
        }),
      ]);
      yield* Effect.gen(function* () {
        const autoUpdate = yield* ProviderAutoUpdate.ProviderAutoUpdate;
        const settings = yield* ServerSettings.ServerSettingsService;

        yield* settings.updateSettings({ autoUpdateProviders: false });
        yield* autoUpdate.check;
        assert.deepStrictEqual(yield* Ref.get(harness.updates), []);

        yield* settings.updateSettings({ autoUpdateProviders: true });
        yield* autoUpdate.check;
        yield* autoUpdate.check;
        // The failure stays on the row for the prompt; the same version is not retried.
        assert.deepStrictEqual(yield* Ref.get(harness.updates), [CLAUDE_MAIN]);
        const failed = (yield* Ref.get(harness.providers)).find(
          (row) => row.instanceId === CLAUDE_MAIN,
        );
        assert.strictEqual(failed?.updateState?.status, "failed");

        yield* Ref.update(harness.providers, (rows) =>
          rows.map((row) =>
            row.instanceId === CLAUDE_MAIN
              ? provider({ instanceId: CLAUDE_MAIN, driver: CLAUDE, latestVersion: "2.1.0" })
              : row,
          ),
        );
        yield* autoUpdate.check;
        assert.deepStrictEqual(yield* Ref.get(harness.updates), [CLAUDE_MAIN, CLAUDE_MAIN]);
      }).pipe(Effect.provide(harness.layer));
    }),
  );

  it.effect("waits while a turn of the same provider runs, then updates", () =>
    Effect.gen(function* () {
      const harness = yield* makeHarness([
        provider({ instanceId: CLAUDE_MAIN, driver: CLAUDE, latestVersion: "2.0.0" }),
        provider({ instanceId: CLAUDE_WORK, driver: CLAUDE, latestVersion: "1.0.0" }),
      ]);
      yield* Effect.gen(function* () {
        const autoUpdate = yield* ProviderAutoUpdate.ProviderAutoUpdate;
        // Another instance of the driver runs the same binary; a warm session has no run status.
        yield* Ref.set(harness.shells, [
          shell("busy", CLAUDE_WORK, "running"),
          shell("warm", CLAUDE_MAIN, null),
        ]);
        yield* autoUpdate.check;
        assert.deepStrictEqual(yield* Ref.get(harness.updates), []);
        const queued = (yield* Ref.get(harness.providers)).find(
          (row) => row.instanceId === CLAUDE_MAIN,
        );
        assert.strictEqual(queued?.updateState?.status, "queued");

        yield* Ref.set(harness.shells, [
          shell("busy", CLAUDE_WORK, null),
          shell("other", CODEX_MAIN, "running"),
        ]);
        yield* autoUpdate.check;
        assert.deepStrictEqual(yield* Ref.get(harness.updates), [CLAUDE_MAIN]);
      }).pipe(Effect.provide(harness.layer));
    }),
  );
});
