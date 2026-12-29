import * as NodeCrypto from "@effect/platform-node/NodeCrypto";
import * as NodeServices from "@effect/platform-node/NodeServices";
import { assert, describe, it } from "@effect/vitest";
import {
  CommandId,
  EnvironmentId,
  EventId,
  MessageId,
  ProjectId,
  ThreadId,
  TurnItemId,
} from "@t3tools/contracts/baseSchemas";
import type { ModelSelection } from "@t3tools/contracts/modelSelection";
import type {
  OrchestrationV2DomainEvent,
  OrchestrationV2ProviderFailure,
  OrchestrationV2Run,
} from "@t3tools/contracts/orchestrationV2";
import { ProviderDriverKind, ProviderInstanceId } from "@t3tools/contracts/providerInstance";
import type {
  ServerProviderResetCredits,
  ServerProviderUsageWindow,
} from "@t3tools/contracts/providerUsageLimits";
import type { ServerProvider } from "@t3tools/contracts/server";
import * as McpProviderSessions from "@t3tools/provider-core/server/McpProviderSessions";
import type { ProviderInstance } from "@t3tools/provider-core/server/driver";
import type * as ProviderAdapter from "@t3tools/provider-core/server/ProviderAdapter";
import * as DateTime from "effect/DateTime";
import * as Deferred from "effect/Deferred";
import * as Effect from "effect/Effect";
import * as Fiber from "effect/Fiber";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Ref from "effect/Ref";
import * as Stream from "effect/Stream";
import * as TestClock from "effect/testing/TestClock";
import * as FetchHttpClient from "effect/http/FetchHttpClient";

import * as CheckpointStore from "../checkpointing/CheckpointStore.ts";
import * as ServerConfig from "../config.ts";
import * as ServerEnvironment from "../environment/ServerEnvironment.ts";
import * as ProviderFallback from "../fallback/ProviderFallback.ts";
import * as ProviderFallbackStore from "../fallback/ProviderFallbackStore.ts";
import * as McpSessionRegistryTestkit from "../mcp/McpSessionRegistry.testkit.ts";
import * as SqlitePersistence from "../persistence/Sqlite.ts";
import * as ModelManifest from "../provider/ModelManifest.ts";
import * as ProviderInstanceRegistry from "../provider/ProviderInstanceRegistry.ts";
import * as ProviderRegistry from "../provider/ProviderRegistry.ts";
import * as ServerSettings from "../serverSettings.ts";
import * as SourceControlProviderRegistry from "../sourceControl/SourceControlProviderRegistry.ts";
import * as VcsDriverRegistry from "../vcs/VcsDriverRegistry.ts";
import * as VcsProcess from "../vcs/VcsProcess.ts";
import * as AccountFailover from "./AccountFailover.ts";
import { CodexProviderCapabilities } from "./Adapters/CodexAdapterSupport.ts";
import * as EventSink from "./EventSink.ts";
import * as Orchestrator from "./Orchestrator.ts";
import * as ProjectStore from "./ProjectStore.ts";
import * as RuntimeLayer from "./runtimeLayer.ts";
import * as ThreadManagementService from "./ThreadManagementService.ts";
import { BACKGROUND_WORK_REFUSALS } from "./UserFacingErrors.ts";
import * as ProviderTurnStartTestkit from "./ProviderTurnStartService.testkit.ts";

// The test clock starts at the epoch.
const HOUR = 3_600_000;
const inHours = (hours: number) => DateTime.formatIso(DateTime.makeUnsafe(hours * HOUR));
const driver = ProviderDriverKind.make("codex");
const environmentId = EnvironmentId.make("environment:account-failover");
const modelSelection = {
  instanceId: ProviderInstanceId.make("codex"),
  model: "gpt-5.4",
} satisfies ModelSelection;
const alternateInstanceId = ProviderInstanceId.make("codex_alternate");

describe("accountMoveNotice", () => {
  it("names both accounts and when the used-up one resets", () => {
    const label = (instanceId: string) => (instanceId === "codex" ? "c2" : "c5");
    const formatTime = (at: number, now: number) => formatResetTimeUtc(at, now);
    assert.equal(
      AccountFailover.accountMoveNotice(
        {
          type: "move",
          from: modelSelection.instanceId,
          to: alternateInstanceId,
          usedUpUntil: HOUR,
        },
        { now: 0, label, formatTime },
      ),
      "Moved from c2 to c5: c2's usage limit is reached until 01:00.",
    );
    assert.equal(
      AccountFailover.accountMoveNotice(
        {
          type: "stay",
          from: modelSelection.instanceId,
          freesUp: { instanceId: alternateInstanceId, at: 50 * HOUR },
          unread: [],
        },
        { now: 0, label, formatTime },
      ),
      "No other account is ready. c5 frees up first, at Sat 02:00.",
    );
  });
});

const formatResetTimeUtc = (at: number, now: number) =>
  AccountFailover.formatResetTime(at, now, "UTC");

function usage(sessionUsed: number): ReadonlyArray<ServerProviderUsageWindow> {
  return [
    {
      id: "five_hour",
      kind: "session",
      label: "Session",
      usedPercent: sessionUsed,
      windowDurationMins: 300,
      resetsAt: inHours(2),
    },
    {
      id: "seven_day",
      kind: "weekly",
      label: "Weekly",
      usedPercent: 10,
      windowDurationMins: 7 * 24 * 60,
      resetsAt: inHours(150),
    },
  ];
}

function snapshot(
  instanceId: ProviderInstanceId,
  displayName: string,
  email: string,
  sessionUsed: number,
): ServerProvider {
  return {
    instanceId,
    driver,
    displayName,
    enabled: true,
    installed: true,
    version: "test",
    status: "ready",
    auth: { status: "authenticated", email },
    checkedAt: inHours(0),
    models: [],
    slashCommands: [],
    skills: [],
    usageLimits: { checkedAt: inHours(0), windows: usage(sessionUsed) },
  };
}

const orchestrationAdapter = {
  instanceId: modelSelection.instanceId,
  driver,
  getCapabilities: () => Effect.succeed(CodexProviderCapabilities),
  planSelectionTransition: () => Effect.succeed({ type: "apply_on_next_turn" }),
  openSession: () => Effect.die("these tests never start a provider turn"),
} as ProviderAdapter.ProviderAdapter["Service"];
const instance = (
  instanceId: ProviderInstanceId,
  driverKind = driver,
  instanceSnapshot = { getSnapshot: Effect.succeed({}) } as unknown as ProviderInstance["snapshot"],
) =>
  ({
    instanceId,
    driverKind,
    continuationIdentity: { driverKind, continuationKey: `${driverKind}:${instanceId}` },
    displayName: instanceId,
    enabled: true,
    snapshot: instanceSnapshot,
    orchestrationAdapter: { ...orchestrationAdapter, instanceId, driver: driverKind },
    textGeneration: {} as ProviderInstance["textGeneration"],
  }) satisfies ProviderInstance;

// The fallback chain's second entry runs on another driver.
const antigravityDriver = ProviderDriverKind.make("antigravity");
const chainSelection = {
  instanceId: ProviderInstanceId.make("antigravity"),
  model: "gemini-3-pro",
} satisfies ModelSelection;
// A second Codex account stays off the chain, where account failover could move a thread.
const chainInstances = [
  instance(modelSelection.instanceId),
  instance(alternateInstanceId),
  instance(chainSelection.instanceId, antigravityDriver),
];

const layerPlatformTest = Layer.mergeAll(
  NodeServices.layer,
  NodeCrypto.layer,
  Layer.mock(SourceControlProviderRegistry.SourceControlProviderRegistry)({
    resolveLink: () => Effect.die("unused title link"),
  }),
);
/** The alternate account as the server last read it, and its instance's usage probe. */
interface AlternateAccount {
  readonly reading: ServerProvider;
  readonly snapshot: ProviderInstance["snapshot"];
}

// Read before its session window ended, so the reading no longer says what is left.
const staleAlternate: ServerProvider = {
  ...snapshot(alternateInstanceId, "c5", "five@example.com", 90),
  usageLimits: {
    checkedAt: inHours(-6),
    windows: usage(90).map((window) =>
      window.kind === "session" ? { ...window, resetsAt: inHours(-1) } : window,
    ),
  },
};

const probedAlternate = (
  probe: ReturnType<NonNullable<ProviderInstance["snapshot"]["refreshUsage"]>>,
  afterProbe: ServerProvider,
): AlternateAccount => ({
  reading: staleAlternate,
  snapshot: {
    getSnapshot: Effect.succeed(afterProbe),
    refreshUsage: () => probe,
  } as unknown as ProviderInstance["snapshot"],
});
const freshAlternate = snapshot(alternateInstanceId, "c5", "five@example.com", 10);

/** The thread's account with its weekly window used up for three days and resets banked. */
interface BankedAccount {
  readonly reading: ServerProvider;
  readonly instance: ProviderInstance;
}

const weeklyUsedUp = (
  instanceId: ProviderInstanceId,
  displayName: string,
  email: string,
  resetCredits?: ServerProviderResetCredits,
): ServerProvider => {
  const reading = snapshot(instanceId, displayName, email, 10);
  return {
    ...reading,
    usageLimits: {
      checkedAt: inHours(0),
      windows: usage(10).map((window) =>
        window.kind === "weekly" ? { ...window, usedPercent: 100, resetsAt: inHours(72) } : window,
      ),
      ...(resetCredits === undefined ? {} : { resetCredits }),
    },
  };
};

const weeklyResets = (count: number, expiresInHours: number): ServerProviderResetCredits => ({
  availableCount: count,
  nextExpiresAt: inHours(expiresInHours),
  nextCreditId: "weekly_credit",
  options: [
    {
      creditId: "weekly_credit",
      label: "Weekly reset",
      description: "Refills your weekly limit.",
      kind: "weekly",
      availableCount: count,
      expiresAt: inHours(expiresInHours),
    },
  ],
});

/** Records each redemption in `redeemed`; after one the account shows a reset fewer. */
const bankedAccount = (
  expiresInHours: number,
  redeemed: Array<string | undefined>,
): BankedAccount => {
  const reading = weeklyUsedUp(
    modelSelection.instanceId,
    "c2",
    "two@example.com",
    weeklyResets(2, expiresInHours),
  );
  let current = reading;
  return {
    reading,
    instance: {
      ...instance(modelSelection.instanceId, driver, {
        getSnapshot: Effect.sync(() => current),
        refreshUsage: () => Effect.void,
      } as unknown as ProviderInstance["snapshot"]),
      displayName: "c2",
      consumeResetCredit: (creditId) =>
        Effect.sync(() => {
          redeemed.push(creditId);
          current = {
            ...snapshot(modelSelection.instanceId, "c2", "two@example.com", 10),
            usageLimits: {
              checkedAt: inHours(0),
              windows: usage(10),
              resetCredits: weeklyResets(1, expiresInHours),
            },
          };
          return "reset" as const;
        }),
    },
  };
};

const layerServerConfig = ServerConfig.layerTest(process.cwd(), {
  prefix: "t3-orchestration-v2-account-failover-",
});

/**
 * An orchestrator whose server reads `sessionUsed` percent of the thread's account session. With
 * `chain`, the project runs a fallback chain of its one Codex account, then Antigravity.
 */
const layerRuntime = (
  sessionUsed: number,
  chain = false,
  alternate?: AlternateAccount,
  banked?: BankedAccount,
) =>
  AccountFailover.layerReactor.pipe(
    Layer.provideMerge(
      Layer.mergeAll(RuntimeLayer.layer, RuntimeLayer.layerEventSink, ProjectStore.layer),
    ),
    Layer.provideMerge(AccountFailover.layerPolicy),
    Layer.provideMerge(
      chain
        ? ProviderFallback.layer.pipe(
            Layer.provide(ProviderFallbackStore.layer),
            Layer.provide(FetchHttpClient.layer),
          )
        : Layer.empty,
    ),
    Layer.provide(
      Layer.mergeAll(
        Layer.mock(ProviderRegistry.ProviderRegistry)({
          getProviders: Effect.succeed(
            chain
              ? [
                  snapshot(modelSelection.instanceId, "Codex", "two@example.com", sessionUsed),
                  snapshot(alternateInstanceId, "c5", "five@example.com", 10),
                  {
                    ...snapshot(chainSelection.instanceId, "Antigravity", "ag@example.com", 0),
                    driver: antigravityDriver,
                  },
                ]
              : [
                  banked?.reading ??
                    snapshot(modelSelection.instanceId, "c2", "two@example.com", sessionUsed),
                  alternate?.reading ?? freshAlternate,
                ],
          ),
        }),
        Layer.succeed(
          ServerEnvironment.ServerEnvironmentIdentity,
          ServerEnvironment.ServerEnvironmentIdentity.of({
            getEnvironmentId: Effect.succeed(environmentId),
          }),
        ),
        ModelManifest.layerTest,
        FetchHttpClient.layer,
      ),
    ),
    Layer.provide(McpSessionRegistryTestkit.layer),
    Layer.provide(McpProviderSessions.layer),
    Layer.provide(SqlitePersistence.layerMemory),
    Layer.provide(
      CheckpointStore.layer.pipe(
        Layer.provide(VcsDriverRegistry.layer),
        Layer.provide(VcsProcess.layer),
        Layer.provide(layerServerConfig),
        Layer.provide(layerPlatformTest),
      ),
    ),
    Layer.provide(layerServerConfig),
    Layer.provide(
      ServerSettings.layerTest(
        chain
          ? {
              providerInstances: {
                [modelSelection.instanceId]: { driver: "codex", enabled: true },
                [alternateInstanceId]: { driver: "codex", enabled: true },
                [chainSelection.instanceId]: { driver: "antigravity", enabled: true },
              },
              providerFallbackChain: [modelSelection, chainSelection],
            }
          : {
              providerInstances: {
                [modelSelection.instanceId]: {
                  driver: "codex",
                  enabled: true,
                  ...(banked === undefined ? {} : { config: { autoRedeemResetCredits: true } }),
                },
                [alternateInstanceId]: { driver: "codex", enabled: true },
              },
            },
      ),
    ),
    Layer.provide(
      Layer.sync(ProviderInstanceRegistry.ProviderInstanceRegistry, () => {
        const listed = chain
          ? chainInstances
          : [
              banked?.instance ?? instance(modelSelection.instanceId),
              alternate === undefined
                ? instance(alternateInstanceId)
                : instance(alternateInstanceId, driver, alternate.snapshot),
            ];
        return {
          getInstance: (instanceId) =>
            Effect.succeed(listed.find((candidate) => candidate.instanceId === instanceId)),
          listInstances: Effect.succeed(listed),
          listUnavailable: Effect.succeed([]),
          streamChanges: Stream.empty,
          subscribeChanges: Effect.never,
        };
      }),
    ),
    // Git, project lookup, setup scripts and task folders, as upstream's turn-start tests stub them.
    Layer.provide(ProviderTurnStartTestkit.layer),
    Layer.provide(layerPlatformTest),
  );

const createThread = Effect.fn("AccountFailoverTest.createThread")(function* (name: string) {
  const orchestrator = yield* Orchestrator.OrchestratorV2;
  const projects = yield* ProjectStore.ProjectStoreV2;
  const threadId = ThreadId.make(`account-failover:${name}`);
  const projectId = ProjectId.make(`account-failover:project:${name}`);
  const createdAt = DateTime.formatIso(yield* DateTime.now);
  yield* projects.apply({
    sequence: 0,
    eventId: EventId.make(`seed:${projectId}`),
    aggregateKind: "project",
    aggregateId: projectId,
    occurredAt: createdAt,
    commandId: null,
    causationEventId: null,
    correlationId: null,
    metadata: {},
    type: "project.created",
    payload: {
      projectId,
      title: "Account failover",
      workspaceRoot: process.cwd(),
      defaultModelSelection: modelSelection,
      scripts: [],
      createdAt,
      updatedAt: createdAt,
    },
  });
  yield* orchestrator.dispatch({
    type: "thread.create",
    commandId: CommandId.make(`account-failover:create:${name}`),
    threadId,
    projectId,
    title: "Long-lived thread",
    modelSelection,
    runtimeMode: "full-access",
    interactionMode: "default",
    branch: null,
    worktreePath: null,
    createdBy: "user",
    creationSource: "web",
  });
  return threadId;
});

const sendMessage = (
  threadId: ThreadId,
  key: string,
  dispatchMode: "defer_start" | "queue_after_active" | "start_immediately",
) =>
  Effect.flatMap(Orchestrator.OrchestratorV2, (orchestrator) =>
    orchestrator.dispatch({
      type: "message.dispatch",
      commandId: CommandId.make(`${threadId}:${key}`),
      threadId,
      messageId: MessageId.make(`${threadId}:${key}`),
      text: key,
      attachments: [],
      dispatchMode: { type: dispatchMode },
      createdBy: "user",
      creationSource: "web",
    }),
  );

const codexUsageLimit: OrchestrationV2ProviderFailure = {
  class: "usage_limit",
  message: "You've hit your usage limit.",
  code: "usageLimitExceeded",
  retryable: null,
  resetAt: inHours(1),
};

/** Ends `run` the way an adapter reports an account's usage limit, and returns that event. */
const failOnUsageLimit = Effect.fn("AccountFailoverTest.failOnUsageLimit")(function* (
  run: OrchestrationV2Run,
  failure: OrchestrationV2ProviderFailure = codexUsageLimit,
) {
  const events = yield* EventSink.EventSinkV2;
  const now = yield* DateTime.now;
  const failed: OrchestrationV2DomainEvent = {
    id: EventId.make(`${run.id}:failed`),
    type: "run.updated",
    threadId: run.threadId,
    runId: run.id,
    occurredAt: now,
    payload: { ...run, status: "failed", completedAt: now },
  };
  yield* events.write({
    events: [
      {
        id: EventId.make(`${run.id}:limit`),
        type: "turn-item.updated",
        threadId: run.threadId,
        occurredAt: now,
        payload: {
          id: TurnItemId.make(`${run.id}:limit`),
          type: "error",
          threadId: run.threadId,
          runId: run.id,
          nodeId: run.rootNodeId,
          providerThreadId: null,
          providerTurnId: null,
          nativeItemRef: null,
          parentItemId: null,
          ordinal: 2,
          status: "failed",
          title: "Usage limit reached",
          startedAt: now,
          completedAt: now,
          updatedAt: now,
          failure,
        },
      },
      failed,
    ],
  });
  return failed;
});

const notices = (threadId: ThreadId) =>
  Effect.flatMap(Orchestrator.OrchestratorV2, (orchestrator) =>
    orchestrator.getThreadRecords(threadId, ["turnItems"], { turnItemTypes: ["system_notice"] }),
  ).pipe(
    Effect.map(({ turnItems }) =>
      turnItems.flatMap((item) =>
        item.type === "system_notice" ? [{ runId: item.runId, message: item.message }] : [],
      ),
    ),
  );

it.layer(layerRuntime(10))("a turn that hits its account's usage limit", (it) => {
  it.effect("continues once on the recommended account, and its queue follows", () =>
    Effect.gen(function* () {
      const orchestrator = yield* Orchestrator.OrchestratorV2;
      const events = yield* EventSink.EventSinkV2;
      const reactor = yield* AccountFailover.AccountFailoverReactor;
      const threadId = yield* createThread("move");
      yield* sendMessage(threadId, "Start work.", "defer_start");
      yield* sendMessage(threadId, "Follow up.", "queue_after_active");
      const [source, queued] = (yield* orchestrator.getThreadProjection(threadId)).runs as [
        OrchestrationV2Run,
        OrchestrationV2Run,
      ];
      yield* reactor.handle(yield* failOnUsageLimit(source));

      const moved = yield* orchestrator.getThreadProjection(threadId);
      const continuation = moved.runs.find((run) => run.id !== source.id && run.id !== queued.id)!;
      assert.equal(continuation.providerInstanceId, alternateInstanceId);
      assert.deepStrictEqual(moved.thread.modelSelection, {
        ...modelSelection,
        instanceId: alternateInstanceId,
      });
      const message = moved.messages.find(
        (candidate) => candidate.id === continuation.userMessageId,
      );
      // A native resume: the conversation shows that the thread resumed, not a prompt.
      assert.equal(continuation.manualContinuationOfRunId, source.id);
      assert.equal(message?.text, "");
      assert.equal(message?.notification?.summary, "Resumed thread");
      assert.equal(message?.createdBy, "agent");
      assert.deepStrictEqual(yield* notices(threadId), [
        {
          runId: source.id,
          message: `Moved from c2 to c5: c2's usage limit is reached until ${AccountFailover.formatResetTime(HOUR, 0)}.`,
        },
      ]);

      // The message queued for the used-up account starts on the new one, not back on c2.
      const now = yield* DateTime.now;
      yield* events.write({
        events: [
          {
            id: EventId.make(`${continuation.id}:completed`),
            type: "run.updated",
            threadId,
            runId: continuation.id,
            occurredAt: now,
            payload: { ...continuation, status: "completed", completedAt: now },
          },
        ],
      });
      const started = yield* orchestrator
        .streamStoredEventsFrom({ threadId, eventType: "run.updated" })
        .pipe(
          Stream.filter(
            (stored) =>
              stored.event.type === "run.updated" &&
              stored.event.runId === queued.id &&
              stored.event.payload.status !== "queued",
          ),
          Stream.runHead,
        );
      assert.equal(Option.getOrThrow(started).event.providerInstanceId, alternateInstanceId);
    }),
  );

  it.effect("waits for the used-up account's background work, then moves on its wake", () =>
    Effect.gen(function* () {
      const orchestrator = yield* Orchestrator.OrchestratorV2;
      const backgroundWork = yield* Ref.make(true);
      // The orchestrator refuses a switch that would end the replaced session's background work.
      const reactor = yield* AccountFailover.AccountFailoverReactor.pipe(
        Effect.provide(
          Layer.fresh(AccountFailover.layerReactor).pipe(
            Layer.provide(
              Layer.succeed(Orchestrator.OrchestratorV2, {
                ...orchestrator,
                dispatch: (command) =>
                  Effect.flatMap(Ref.get(backgroundWork), (running) =>
                    running &&
                    command.type === "message.dispatch" &&
                    command.manualContinuationOfRunId !== undefined
                      ? Effect.fail(
                          new Orchestrator.OrchestratorDispatchError({
                            commandId: command.commandId,
                            commandType: command.type,
                            cause: BACKGROUND_WORK_REFUSALS.providerSwitch,
                          }),
                        )
                      : orchestrator.dispatch(command),
                  ),
              }),
            ),
          ),
        ),
      );
      const threadId = yield* createThread("background-work");
      yield* sendMessage(threadId, "Start work.", "defer_start");
      const [source] = (yield* orchestrator.getThreadProjection(threadId)).runs as [
        OrchestrationV2Run,
      ];
      const until = AccountFailover.formatResetTime(HOUR, 0);

      yield* reactor.handle(yield* failOnUsageLimit(source));

      assert.lengthOf((yield* orchestrator.getThreadProjection(threadId)).runs, 1);
      assert.deepStrictEqual(yield* notices(threadId), [
        {
          runId: source.id,
          message: `Stays on c2 for now: moving to c5 would end c2's running background agents and commands. c2's usage limit is reached until ${until}.`,
        },
      ]);

      // The work ends, and its wake waits behind the limit until the move.
      yield* TestClock.adjust("1 second");
      yield* Ref.set(backgroundWork, false);
      const wake = yield* orchestrator.dispatch({
        type: "message.dispatch",
        commandId: CommandId.make(`${threadId}:wake`),
        threadId,
        messageId: MessageId.make(`${threadId}:wake`),
        text: "Background task completed.",
        notification: {
          source: { kind: "background_task" },
          outcome: "completed",
          summary: "Subagent finished",
        },
        attachments: [],
        dispatchMode: { type: "queue_after_active" },
        createdBy: "agent",
        creationSource: "provider",
      });
      const queued = wake.storedEvents.find((stored) => stored.event.type === "run.created")!;
      assert.isTrue(
        queued.event.type === "run.created" && queued.event.payload.status === "queued",
      );
      yield* reactor.handle(queued.event);

      const moved = yield* orchestrator.getThreadProjection(threadId);
      const continuation = moved.runs.find(
        (run) => run.status !== "queued" && run.id !== source.id,
      )!;
      assert.equal(continuation.providerInstanceId, alternateInstanceId);
      assert.deepStrictEqual(yield* notices(threadId), [
        {
          runId: source.id,
          message: `Moved from c2 to c5: c2's usage limit is reached until ${until}.`,
        },
      ]);

      // The wake follows the thread to the new account instead of taking it back.
      const events = yield* EventSink.EventSinkV2;
      const now = yield* DateTime.now;
      yield* events.write({
        events: [
          {
            id: EventId.make(`${continuation.id}:completed`),
            type: "run.updated",
            threadId,
            runId: continuation.id,
            occurredAt: now,
            payload: { ...continuation, status: "completed", completedAt: now },
          },
        ],
      });
      const started = yield* orchestrator
        .streamStoredEventsFrom({ threadId, eventType: "run.updated" })
        .pipe(
          Stream.filter(
            (stored) =>
              stored.event.type === "run.updated" &&
              queued.event.type === "run.created" &&
              stored.event.runId === queued.event.payload.id &&
              stored.event.payload.status !== "queued",
          ),
          Stream.runHead,
        );
      assert.equal(Option.getOrThrow(started).event.providerInstanceId, alternateInstanceId);
    }),
  );

  it.effect("does not move a turn that already continues a move", () =>
    Effect.gen(function* () {
      const orchestrator = yield* Orchestrator.OrchestratorV2;
      const reactor = yield* AccountFailover.AccountFailoverReactor;
      const threadId = yield* createThread("once");
      yield* sendMessage(threadId, "Start work.", "defer_start");
      const [source] = (yield* orchestrator.getThreadProjection(threadId)).runs as [
        OrchestrationV2Run,
      ];
      yield* reactor.handle(yield* failOnUsageLimit(source));
      const continuation = (yield* orchestrator.getThreadProjection(threadId)).runs.find(
        (run) => run.id !== source.id,
      )!;

      yield* reactor.handle(yield* failOnUsageLimit(continuation));

      const after = yield* orchestrator.getThreadProjection(threadId);
      assert.lengthOf(after.runs, 2);
      assert.equal(after.thread.modelSelection.instanceId, alternateInstanceId);
      assert.deepStrictEqual(
        (yield* notices(threadId)).map((notice) => notice.runId),
        [source.id],
      );
    }),
  );

  it.effect("leaves a thread that opted out on its account, until it opts back in", () =>
    Effect.gen(function* () {
      const orchestrator = yield* Orchestrator.OrchestratorV2;
      const reactor = yield* AccountFailover.AccountFailoverReactor;
      const threadId = yield* createThread("opt-out");
      const setFailover = (enabled: boolean) =>
        orchestrator.dispatch({
          type: "thread.metadata.update",
          commandId: CommandId.make(`${threadId}:failover:${enabled}`),
          threadId,
          accountFailover: enabled,
        });
      yield* setFailover(false);
      assert.isNotNull((yield* orchestrator.getThreadShell(threadId))?.accountFailoverDisabledAt);
      yield* sendMessage(threadId, "Start work.", "defer_start");
      const [source] = (yield* orchestrator.getThreadProjection(threadId)).runs as [
        OrchestrationV2Run,
      ];

      yield* reactor.handle(yield* failOnUsageLimit(source));

      const after = yield* orchestrator.getThreadProjection(threadId);
      assert.lengthOf(after.runs, 1);
      assert.equal(after.thread.modelSelection.instanceId, modelSelection.instanceId);
      assert.deepStrictEqual(yield* notices(threadId), []);
      yield* setFailover(true);
      assert.isNull((yield* orchestrator.getThreadShell(threadId))?.accountFailoverDisabledAt);
    }),
  );
  it.effect("leaves a side chat on its account", () =>
    Effect.gen(function* () {
      const orchestrator = yield* Orchestrator.OrchestratorV2;
      const reactor = yield* AccountFailover.AccountFailoverReactor;
      const parentId = yield* createThread("side-chat-parent");
      const threadId = ThreadId.make("account-failover:side-chat");
      yield* orchestrator.dispatch({
        type: "thread.fork",
        commandId: CommandId.make(`${threadId}:fork`),
        sourceThreadId: parentId,
        targetThreadId: threadId,
        sourcePoint: { type: "latest_stable" },
        sideChat: true,
        createdBy: "user",
        creationSource: "web",
      });
      yield* sendMessage(threadId, "Quick question.", "defer_start");
      const [source] = (yield* orchestrator.getThreadProjection(threadId)).runs as [
        OrchestrationV2Run,
      ];

      yield* reactor.handle(yield* failOnUsageLimit(source));

      const after = yield* orchestrator.getThreadProjection(threadId);
      assert.isTrue(after.thread.lineage.sideChat);
      assert.lengthOf(after.runs, 1);
      assert.deepStrictEqual(yield* notices(threadId), []);
    }),
  );
});

it.layer(layerRuntime(100))("a turn on an account its reading shows used up", (it) => {
  it.effect("starts on the recommended account instead", () =>
    Effect.gen(function* () {
      const threads = yield* ThreadManagementService.ThreadManagementService;
      const orchestrator = yield* Orchestrator.OrchestratorV2;
      const threadId = yield* createThread("redirect");

      yield* threads.dispatch({
        type: "message.dispatch",
        commandId: CommandId.make(`${threadId}:hello`),
        threadId,
        messageId: MessageId.make(`${threadId}:hello`),
        text: "Hello",
        attachments: [],
        modelSelection,
        dispatchMode: { type: "start_immediately" },
        createdBy: "user",
        creationSource: "web",
      });

      const projection = yield* orchestrator.getThreadProjection(threadId);
      assert.deepStrictEqual(
        projection.runs.map((run) => run.providerInstanceId),
        [alternateInstanceId],
      );
      assert.equal(projection.thread.modelSelection.instanceId, alternateInstanceId);
      assert.deepStrictEqual(yield* notices(threadId), [
        {
          runId: projection.runs[0]!.id,
          message: `Moved from c2 to c5: c2's usage limit is reached until ${AccountFailover.formatResetTime(2 * HOUR, 0)}.`,
        },
      ]);
    }),
  );

  it.effect("stays on its account when the thread opted out", () =>
    Effect.gen(function* () {
      const threads = yield* ThreadManagementService.ThreadManagementService;
      const orchestrator = yield* Orchestrator.OrchestratorV2;
      const threadId = yield* createThread("redirect-opt-out");
      yield* orchestrator.dispatch({
        type: "thread.metadata.update",
        commandId: CommandId.make(`${threadId}:failover:false`),
        threadId,
        accountFailover: false,
      });

      yield* threads.dispatch({
        type: "message.dispatch",
        commandId: CommandId.make(`${threadId}:hello`),
        threadId,
        messageId: MessageId.make(`${threadId}:hello`),
        text: "Hello",
        attachments: [],
        dispatchMode: { type: "start_immediately" },
        createdBy: "user",
        creationSource: "web",
      });

      const projection = yield* orchestrator.getThreadProjection(threadId);
      assert.deepStrictEqual(
        projection.runs.map((run) => run.providerInstanceId),
        [modelSelection.instanceId],
      );
      assert.deepStrictEqual(yield* notices(threadId), []);
    }),
  );
});

/** Starts a thread's first turn and ends it on its account's usage limit. */
const limitedTurn = Effect.fn("AccountFailoverTest.limitedTurn")(function* (name: string) {
  const orchestrator = yield* Orchestrator.OrchestratorV2;
  const threadId = yield* createThread(name);
  yield* sendMessage(threadId, "Start work.", "defer_start");
  const [source] = (yield* orchestrator.getThreadProjection(threadId)).runs as [OrchestrationV2Run];
  return { threadId, source, failed: yield* failOnUsageLimit(source) };
});

/** The turn stayed on its used-up account, as when no other account's reading shows room. */
const assertStayed = Effect.fn("AccountFailoverTest.assertStayed")(function* (
  threadId: ThreadId,
  source: OrchestrationV2Run,
) {
  const orchestrator = yield* Orchestrator.OrchestratorV2;
  const projection = yield* orchestrator.getThreadProjection(threadId);
  assert.deepStrictEqual(
    projection.runs.map((run) => run.id),
    [source.id],
  );
  assert.deepStrictEqual(yield* notices(threadId), [
    {
      runId: source.id,
      message: `No other account is ready. c2 frees up first, at ${AccountFailover.formatResetTime(HOUR, 0)}.`,
    },
  ]);
});

it.layer(layerRuntime(10, false, probedAlternate(Effect.void, freshAlternate)))(
  "a turn that hits its limit while the other account's reading is stale",
  (it) => {
    it.effect("reads that account's usage, then moves there", () =>
      Effect.gen(function* () {
        const orchestrator = yield* Orchestrator.OrchestratorV2;
        const reactor = yield* AccountFailover.AccountFailoverReactor;
        const { threadId, source, failed } = yield* limitedTurn("stale-reading");

        yield* reactor.handle(failed);

        const moved = yield* orchestrator.getThreadProjection(threadId);
        assert.deepStrictEqual(
          moved.runs.map((run) => run.providerInstanceId),
          [modelSelection.instanceId, alternateInstanceId],
        );
        assert.deepStrictEqual(yield* notices(threadId), [
          {
            runId: source.id,
            message: `Moved from c2 to c5: c2's usage limit is reached until ${AccountFailover.formatResetTime(HOUR, 0)}.`,
          },
        ]);
      }),
    );
  },
);

it.layer(layerRuntime(100, false, probedAlternate(Effect.void, freshAlternate)))(
  "a turn on a used-up account while the other account's reading is stale",
  (it) => {
    it.effect("reads that account's usage, then starts there", () =>
      Effect.gen(function* () {
        const threads = yield* ThreadManagementService.ThreadManagementService;
        const orchestrator = yield* Orchestrator.OrchestratorV2;
        const threadId = yield* createThread("stale-reading-start");

        yield* threads.dispatch({
          type: "message.dispatch",
          commandId: CommandId.make(`${threadId}:hello`),
          threadId,
          messageId: MessageId.make(`${threadId}:hello`),
          text: "Hello",
          attachments: [],
          dispatchMode: { type: "start_immediately" },
          createdBy: "user",
          creationSource: "web",
        });

        const projection = yield* orchestrator.getThreadProjection(threadId);
        assert.deepStrictEqual(
          projection.runs.map((run) => run.providerInstanceId),
          [alternateInstanceId],
        );
      }),
    );
  },
);

it.layer(
  layerRuntime(10, false, probedAlternate(Effect.die("usage probe failed"), staleAlternate)),
)("a turn that hits its limit while the other account's usage probe fails", (it) => {
  it.effect("stays, as without the probe", () =>
    Effect.gen(function* () {
      const reactor = yield* AccountFailover.AccountFailoverReactor;
      const { threadId, source, failed } = yield* limitedTurn("failed-probe");

      yield* reactor.handle(failed);

      yield* assertStayed(threadId, source);
    }),
  );
});

const slowProbeStarted = Deferred.makeUnsafe<void>();
it.layer(
  layerRuntime(
    10,
    false,
    probedAlternate(
      Deferred.succeed(slowProbeStarted, undefined).pipe(Effect.andThen(Effect.never)),
      freshAlternate,
    ),
  ),
)("a turn that hits its limit while the other account's usage probe hangs", (it) => {
  it.effect("stays once the wait for the reading runs out", () =>
    Effect.gen(function* () {
      const reactor = yield* AccountFailover.AccountFailoverReactor;
      const { threadId, source, failed } = yield* limitedTurn("slow-probe");

      const handling = yield* reactor.handle(failed).pipe(Effect.forkChild);
      yield* Deferred.await(slowProbeStarted);
      yield* TestClock.adjust(AccountFailover.USAGE_READ_WAIT);
      yield* Fiber.join(handling);

      yield* assertStayed(threadId, source);
    }),
  );
});

it.layer(layerRuntime(10, true))("a turn on a provider fallback chain", (it) => {
  it.effect("moves to the next entry on another driver once, then asks for attention", () =>
    Effect.gen(function* () {
      const orchestrator = yield* Orchestrator.OrchestratorV2;
      const reactor = yield* AccountFailover.AccountFailoverReactor;
      const threadId = yield* createThread("chain");
      yield* sendMessage(threadId, "Start work.", "defer_start");
      const [source] = (yield* orchestrator.getThreadProjection(threadId)).runs as [
        OrchestrationV2Run,
      ];
      yield* reactor.handle(
        yield* failOnUsageLimit(source, { ...codexUsageLimit, quota: "exhausted" }),
      );

      const moved = yield* orchestrator.getThreadProjection(threadId);
      const continuation = moved.runs.find((run) => run.id !== source.id)!;
      assert.equal(continuation.providerInstanceId, chainSelection.instanceId);
      assert.deepStrictEqual(continuation.modelSelection, chainSelection);
      assert.equal(continuation.manualContinuationOfRunId, source.id);
      assert.deepStrictEqual(yield* notices(threadId), [
        {
          runId: source.id,
          message: `Fallback chain: moved from Codex (gpt-5.4) to Antigravity (gemini-3-pro): its usage limit is reached until ${AccountFailover.formatResetTime(HOUR, 0)}.`,
        },
      ]);
      assert.isNull(moved.thread.attention ?? null);

      // Each entry is tried once per turn: the first stays cooling, so the chain is spent.
      yield* reactor.handle(
        yield* failOnUsageLimit(continuation, {
          class: "usage_limit",
          message: "You have reached your Antigravity quota for this period.",
          code: "RESOURCE_EXHAUSTED",
          retryable: true,
          resetAt: inHours(3),
          quota: "exhausted",
        }),
      );
      const spent = yield* orchestrator.getThreadProjection(threadId);
      assert.lengthOf(spent.runs, 2);
      assert.equal(
        (yield* notices(threadId)).find((notice) => notice.runId === continuation.id)?.message,
        `Fallback chain: no entry is ready after Antigravity (gemini-3-pro): its usage limit is reached until ${AccountFailover.formatResetTime(3 * HOUR, 0)}. Codex (gpt-5.4) frees up first, at ${AccountFailover.formatResetTime(HOUR, 0)}.`,
      );
      assert.equal(
        spent.thread.attention?.reason,
        "Every entry of the provider fallback chain is used up.",
      );
    }),
  );

  it.effect("stays on its entry, not another account, when the limit was read from text", () =>
    Effect.gen(function* () {
      const orchestrator = yield* Orchestrator.OrchestratorV2;
      const reactor = yield* AccountFailover.AccountFailoverReactor;
      const threadId = yield* createThread("chain-text");
      yield* sendMessage(threadId, "Start work.", "defer_start");
      const [source] = (yield* orchestrator.getThreadProjection(threadId)).runs as [
        OrchestrationV2Run,
      ];
      // As Codex's managed errors are classified: a usage limit, but without a structured quota.
      yield* reactor.handle(
        yield* failOnUsageLimit(source, {
          ...codexUsageLimit,
          code: "subscription_sharing_usage_limit_exceeded",
        }),
      );
      const after = yield* orchestrator.getThreadProjection(threadId);
      assert.lengthOf(after.runs, 1);
      assert.equal(after.thread.modelSelection.instanceId, modelSelection.instanceId);
      assert.deepStrictEqual(yield* notices(threadId), []);
    }),
  );
});

const lapsingRedemptions: Array<string | undefined> = [];
it.layer(layerRuntime(10, false, undefined, bankedAccount(24, lapsingRedemptions)))(
  "a turn whose account has a banked reset about to lapse",
  (it) => {
    it.effect("redeems it and continues on its account, though another one is ready", () =>
      Effect.gen(function* () {
        const orchestrator = yield* Orchestrator.OrchestratorV2;
        const reactor = yield* AccountFailover.AccountFailoverReactor;
        const threadId = yield* createThread("lapsing-reset");
        yield* sendMessage(threadId, "Start work.", "defer_start");
        const [source] = (yield* orchestrator.getThreadProjection(threadId)).runs as [
          OrchestrationV2Run,
        ];

        yield* reactor.handle(yield* failOnUsageLimit(source));

        assert.deepStrictEqual(lapsingRedemptions, ["weekly_credit"]);
        const after = yield* orchestrator.getThreadProjection(threadId);
        const continuation = after.runs.find((run) => run.id !== source.id)!;
        assert.equal(continuation.providerInstanceId, modelSelection.instanceId);
        assert.equal(continuation.manualContinuationOfRunId, source.id);
        assert.deepStrictEqual(yield* notices(threadId), [
          {
            runId: source.id,
            message: `Redeemed a banked reset on c2 (Weekly reset) before it expires at ${AccountFailover.formatResetTime(24 * HOUR, 0)}. 1 banked reset left.`,
          },
        ]);

        // A failure of the continuation spends no second reset and does not move.
        yield* reactor.handle(yield* failOnUsageLimit(continuation));
        assert.deepStrictEqual(lapsingRedemptions, ["weekly_credit"]);
        assert.lengthOf((yield* orchestrator.getThreadProjection(threadId)).runs, 2);
      }),
    );
  },
);

const blockedAlternate = weeklyUsedUp(alternateInstanceId, "c5", "five@example.com");
const longWaitRedemptions: Array<string | undefined> = [];
it.layer(
  layerRuntime(
    10,
    false,
    {
      reading: blockedAlternate,
      snapshot: {
        getSnapshot: Effect.succeed(blockedAlternate),
        refreshUsage: () => Effect.void,
      } as unknown as ProviderInstance["snapshot"],
    },
    bankedAccount(300, longWaitRedemptions),
  ),
)("a turn whose account would wait days, with no other account ready", (it) => {
  it.effect("redeems a banked reset that refills the used-up window", () =>
    Effect.gen(function* () {
      const orchestrator = yield* Orchestrator.OrchestratorV2;
      const reactor = yield* AccountFailover.AccountFailoverReactor;
      const threadId = yield* createThread("long-wait-reset");
      yield* sendMessage(threadId, "Start work.", "defer_start");
      const [source] = (yield* orchestrator.getThreadProjection(threadId)).runs as [
        OrchestrationV2Run,
      ];

      yield* reactor.handle(yield* failOnUsageLimit(source));

      assert.deepStrictEqual(longWaitRedemptions, ["weekly_credit"]);
      const continuation = (yield* orchestrator.getThreadProjection(threadId)).runs.find(
        (run) => run.id !== source.id,
      )!;
      assert.equal(continuation.providerInstanceId, modelSelection.instanceId);
      assert.deepStrictEqual(yield* notices(threadId), [
        {
          runId: source.id,
          message: `Redeemed a banked reset on c2 (Weekly reset) instead of waiting until ${AccountFailover.formatResetTime(72 * HOUR, 0)}. 1 banked reset left.`,
        },
      ]);
    }),
  );
});

const keptRedemptions: Array<string | undefined> = [];
it.layer(layerRuntime(10, false, undefined, bankedAccount(300, keptRedemptions)))(
  "a turn whose account has a banked reset, with another account ready",
  (it) => {
    it.effect("keeps the reset and moves", () =>
      Effect.gen(function* () {
        const orchestrator = yield* Orchestrator.OrchestratorV2;
        const reactor = yield* AccountFailover.AccountFailoverReactor;
        const threadId = yield* createThread("kept-reset");
        yield* sendMessage(threadId, "Start work.", "defer_start");
        const [source] = (yield* orchestrator.getThreadProjection(threadId)).runs as [
          OrchestrationV2Run,
        ];

        yield* reactor.handle(yield* failOnUsageLimit(source));

        assert.deepStrictEqual(keptRedemptions, []);
        const continuation = (yield* orchestrator.getThreadProjection(threadId)).runs.find(
          (run) => run.id !== source.id,
        )!;
        assert.equal(continuation.providerInstanceId, alternateInstanceId);
      }),
    );
  },
);

const sharedRedemptions: Array<string | undefined> = [];
it.layer(layerRuntime(10, false, undefined, bankedAccount(24, sharedRedemptions)))(
  "two threads that hit the same account's usage limit",
  (it) => {
    it.effect("the second follows the first onto the reset account, and neither loops", () =>
      Effect.gen(function* () {
        const orchestrator = yield* Orchestrator.OrchestratorV2;
        const reactor = yield* AccountFailover.AccountFailoverReactor;
        const startThread = Effect.fn("AccountFailoverTest.startThread")(function* (name: string) {
          const threadId = yield* createThread(name);
          yield* sendMessage(threadId, "Start work.", "defer_start");
          const [source] = (yield* orchestrator.getThreadProjection(threadId)).runs as [
            OrchestrationV2Run,
          ];
          return { threadId, source };
        });
        const continuationOf = Effect.fn("AccountFailoverTest.continuationOf")(function* (thread: {
          readonly threadId: ThreadId;
          readonly source: OrchestrationV2Run;
        }) {
          return (yield* orchestrator.getThreadProjection(thread.threadId)).runs.find(
            (run) => run.id !== thread.source.id,
          );
        });
        const first = yield* startThread("shared-reset-a");
        const second = yield* startThread("shared-reset-b");

        yield* reactor.handle(yield* failOnUsageLimit(first.source));
        yield* reactor.handle(yield* failOnUsageLimit(second.source));

        assert.deepStrictEqual(sharedRedemptions, ["weekly_credit"]);
        const secondContinuation = (yield* continuationOf(second))!;
        assert.equal(secondContinuation.providerInstanceId, modelSelection.instanceId);
        assert.equal(secondContinuation.manualContinuationOfRunId, second.source.id);
        assert.deepStrictEqual(yield* notices(second.threadId), [
          {
            runId: second.source.id,
            message: "c2 was just reset with a banked reset. The turn continues there.",
          },
        ]);

        // Both continuations fail again: no second reset, no further continuation or move.
        yield* reactor.handle(yield* failOnUsageLimit((yield* continuationOf(first))!));
        yield* reactor.handle(yield* failOnUsageLimit(secondContinuation));
        assert.deepStrictEqual(sharedRedemptions, ["weekly_credit"]);
        assert.lengthOf((yield* orchestrator.getThreadProjection(first.threadId)).runs, 2);
        assert.lengthOf((yield* orchestrator.getThreadProjection(second.threadId)).runs, 2);

        // Past the time limit, a turn on the freed account plans as before and moves.
        yield* TestClock.adjust("11 minutes");
        const third = yield* startThread("shared-reset-c");
        yield* reactor.handle(yield* failOnUsageLimit(third.source));
        assert.equal((yield* continuationOf(third))?.providerInstanceId, alternateInstanceId);
        assert.deepStrictEqual(sharedRedemptions, ["weekly_credit"]);
      }),
    );
  },
);

const waitingRedemptions: Array<string | undefined> = [];
it.layer(layerRuntime(10, false, undefined, bankedAccount(24, waitingRedemptions)))(
  "a turn whose reset is redeemed while its account runs background work",
  (it) => {
    it.effect("says it waits, then continues on its account when the work's wake comes", () =>
      Effect.gen(function* () {
        const orchestrator = yield* Orchestrator.OrchestratorV2;
        const backgroundWork = yield* Ref.make(true);
        const reactor = yield* AccountFailover.AccountFailoverReactor.pipe(
          Effect.provide(
            Layer.fresh(AccountFailover.layerReactor).pipe(
              Layer.provide(
                Layer.succeed(Orchestrator.OrchestratorV2, {
                  ...orchestrator,
                  dispatch: (command) =>
                    Effect.flatMap(Ref.get(backgroundWork), (running) =>
                      running &&
                      command.type === "message.dispatch" &&
                      command.manualContinuationOfRunId !== undefined
                        ? Effect.fail(
                            new Orchestrator.OrchestratorDispatchError({
                              commandId: command.commandId,
                              commandType: command.type,
                              cause: BACKGROUND_WORK_REFUSALS.providerSwitch,
                            }),
                          )
                        : orchestrator.dispatch(command),
                    ),
                }),
              ),
            ),
          ),
        );
        const threadId = yield* createThread("reset-background-work");
        yield* sendMessage(threadId, "Start work.", "defer_start");
        const [source] = (yield* orchestrator.getThreadProjection(threadId)).runs as [
          OrchestrationV2Run,
        ];
        const redeemed = `Redeemed a banked reset on c2 (Weekly reset) before it expires at ${AccountFailover.formatResetTime(24 * HOUR, 0)}. 1 banked reset left.`;

        yield* reactor.handle(yield* failOnUsageLimit(source));

        assert.deepStrictEqual(waitingRedemptions, ["weekly_credit"]);
        assert.lengthOf((yield* orchestrator.getThreadProjection(threadId)).runs, 1);
        assert.deepStrictEqual(yield* notices(threadId), [
          {
            runId: source.id,
            message: `${redeemed} The turn continues on c2 once its running background agents and commands finish.`,
          },
        ]);

        // The work ends and its wake retries, as for a refused move: the turn stays on c2.
        yield* TestClock.adjust("1 minute");
        yield* Ref.set(backgroundWork, false);
        const wake = yield* orchestrator.dispatch({
          type: "message.dispatch",
          commandId: CommandId.make(`${threadId}:wake`),
          threadId,
          messageId: MessageId.make(`${threadId}:wake`),
          text: "Background task completed.",
          notification: {
            source: { kind: "background_task" },
            outcome: "completed",
            summary: "Subagent finished",
          },
          attachments: [],
          dispatchMode: { type: "queue_after_active" },
          createdBy: "agent",
          creationSource: "provider",
        });
        const queued = wake.storedEvents.find((stored) => stored.event.type === "run.created")!;
        yield* reactor.handle(queued.event);

        assert.deepStrictEqual(waitingRedemptions, ["weekly_credit"]);
        const continuation = (yield* orchestrator.getThreadProjection(threadId)).runs.find(
          (run) => run.status !== "queued" && run.id !== source.id,
        )!;
        assert.equal(continuation.providerInstanceId, modelSelection.instanceId);
        assert.equal(continuation.manualContinuationOfRunId, source.id);
        assert.sameDeepMembers(yield* notices(threadId), [
          {
            runId: source.id,
            message: `${redeemed} The turn continues on c2 once its running background agents and commands finish.`,
          },
          {
            runId: source.id,
            message: "c2 was just reset with a banked reset. The turn continues there.",
          },
        ]);
      }),
    );
  },
);
