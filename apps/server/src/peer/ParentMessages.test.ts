import * as NodeCrypto from "@effect/platform-node/NodeCrypto";
import { EnvironmentId, RunId, ThreadId } from "@t3tools/contracts/baseSchemas";
import type { OrchestrationV2LinkOrigin } from "@t3tools/contracts/orchestrationV2";
import type {
  OrchestratorMcpParentMessageAck,
  OrchestratorMcpThreadWaitInput,
  OrchestratorMcpThreadWaitResult,
} from "@t3tools/contracts/orchestratorMcp";
import { ProviderInstanceId } from "@t3tools/contracts/providerInstance";
import { expect, it } from "@effect/vitest";
import * as Duration from "effect/Duration";
import * as Effect from "effect/Effect";
import * as Fiber from "effect/Fiber";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as TestClock from "effect/testing/TestClock";

import * as ServerEnvironment from "../environment/ServerEnvironment.ts";
import type * as McpInvocationContext from "../mcp/McpInvocationContext.ts";
import { liveThreadShell } from "../mcp/McpToolAccess.testkit.ts";
import * as ThreadManagement from "../orchestration-v2/ThreadManagementService.ts";
import * as ParentMessages from "./ParentMessages.ts";
import { descriptorOf } from "./PeerLinks.testkit.ts";

// The box runs a task the laptop delegated through its link; the laptop's follower waits on
// the task's thread here. The box has no link back.

const box = descriptorOf("environment-box", "Box");
const laptopId = EnvironmentId.make("environment-laptop");
const task = ThreadId.make("thread:box-task");
const fullAccessTask = ThreadId.make("thread:box-task-full-access");
const parent = ThreadId.make("thread:laptop-parent");
const linkSession = "session:laptop-link";

const shellOf = (id: ThreadId, origin: OrchestrationV2LinkOrigin) => ({
  ...liveThreadShell(id),
  title: "Run the suite",
  linkOrigin: origin,
  delegatedFrom: { environmentId: laptopId, threadId: parent, title: "Laptop parent" },
});
const shells = new Map([
  [task, shellOf(task, { sessionId: linkSession, label: "T3 Code · Laptop", access: "auto" })],
  [
    fullAccessTask,
    shellOf(fullAccessTask, {
      sessionId: linkSession,
      label: "T3 Code · Laptop",
      access: "full-access",
    }),
  ],
]);

const layer = ParentMessages.layer.pipe(
  Layer.provide(
    Layer.mock(ThreadManagement.ThreadManagementService)({
      getThreadShell: (id) => Effect.succeed(shells.get(id) ?? null),
    }),
  ),
  Layer.provide(
    Layer.succeed(ServerEnvironment.ServerEnvironment, {
      getEnvironmentId: Effect.succeed(box.environmentId),
      getDescriptor: Effect.succeed(box),
    }),
  ),
  Layer.provide(NodeCrypto.layer),
);

/** The task's own agent, as its provider session calls the box's tools. */
const taskScope = (threadId: ThreadId = task): McpInvocationContext.McpInvocationScope => ({
  environmentId: box.environmentId,
  requestNamespace: `provider-session:${threadId}`,
  thread: {
    threadId,
    providerSessionId: `provider-session:${threadId}`,
    providerInstanceId: ProviderInstanceId.make("codex"),
  },
  client: undefined,
  capabilities: new Set(["orchestration"]),
  issuedAt: 1,
});

/** A linked environment's wait on the task, collecting with these acks. */
const collectorScope = (
  acks: ReadonlyArray<OrchestratorMcpParentMessageAck>,
  sessionId = linkSession,
): McpInvocationContext.McpInvocationScope => ({
  environmentId: box.environmentId,
  requestNamespace: `client:${sessionId}`,
  thread: undefined,
  client: {
    sessionId,
    label: "T3 Code · Laptop",
    access: "auto",
    linked: true,
    parentMessageAcks: acks,
  },
  capabilities: new Set(["orchestration"]),
  issuedAt: 1,
});

const stillRunning = (input: OrchestratorMcpThreadWaitInput): OrchestratorMcpThreadWaitResult => ({
  threadId: input.threadId,
  runId: RunId.make("run:box-task"),
  status: "running",
  timedOut: true,
});
/** The task keeps running: a full wait never ends, a look at its state answers at once. */
const runningThread = (input: OrchestratorMcpThreadWaitInput) =>
  input.timeoutMs === 1 ? Effect.succeed(stillRunning(input)) : Effect.never;
const answersAtOnce = (input: OrchestratorMcpThreadWaitInput) =>
  Effect.succeed(stillRunning(input));

const toParent = { threadId: parent, message: "Halfway: the unit tests pass." };

it.effect(
  "a fenced task reaches the thread that delegated it, through the wait that collects",
  () =>
    Effect.gen(function* () {
      const messages = yield* ParentMessages.ParentMessages;

      // Nothing collects yet, nor starts to, so there is no way there; the agent hears to put
      // it in its reply.
      const waiting = yield* messages
        .send(taskScope(), laptopId, toParent)
        .pipe(Effect.flip, Effect.forkChild);
      yield* TestClock.adjust(Duration.seconds(10));
      const noCollector = yield* Fiber.join(waiting);
      expect(noCollector.code).toBe("capability_denied");
      expect(noCollector.message).toContain("Put the content in your reply");

      // The laptop's follower waits on the task: its wait now collects.
      yield* messages.duringWait(collectorScope([]), { threadId: task }, answersAtOnce);
      const collecting = yield* messages
        .duringWait(collectorScope([]), { threadId: task }, runningThread)
        .pipe(Effect.forkChild);
      const sending = yield* messages.send(taskScope(), laptopId, toParent).pipe(Effect.forkChild);

      // The message ends the follower's wait early, naming the task and this machine.
      const collected = yield* Fiber.join(collecting);
      expect(collected).toMatchObject({ threadId: task, status: "running" });
      expect(collected.parentMessages).toEqual([
        {
          messageId: expect.any(String),
          message: toParent.message,
          sentFrom: {
            environmentId: box.environmentId,
            threadId: task,
            title: "Run the suite",
            label: "Box",
          },
        },
      ]);
      const messageId = collected.parentMessages![0]!.messageId;

      // A wait from any other session collects nothing and settles nothing.
      const other = yield* messages.duringWait(
        collectorScope([{ messageId, error: "forged" }], "session:someone-else"),
        { threadId: task },
        answersAtOnce,
      );
      expect(other.parentMessages).toBeUndefined();

      // Until the laptop says what it did, the next wait hands the message out again.
      const again = yield* messages.duringWait(
        collectorScope([]),
        { threadId: task },
        answersAtOnce,
      );
      expect(again.parentMessages?.map((message) => message.messageId)).toEqual([messageId]);

      // The laptop's next wait tells how the parent took it; that answers the send.
      const settled = yield* messages.duringWait(
        collectorScope([
          {
            messageId,
            runId: RunId.make("run:laptop-parent"),
            status: "running",
            delivery: "steered",
          },
        ]),
        { threadId: task },
        answersAtOnce,
      );
      expect(settled.parentMessages).toBeUndefined();
      expect(yield* Fiber.join(sending)).toEqual(
        Option.some({
          threadId: parent,
          messageId,
          runId: RunId.make("run:laptop-parent"),
          status: "running",
          delivery: "steered",
        }),
      );
    }).pipe(Effect.provide(layer)),
);

it.effect("only the thread the task's record names is its parent", () =>
  Effect.gen(function* () {
    const messages = yield* ParentMessages.ParentMessages;
    yield* messages.duringWait(collectorScope([]), { threadId: task }, answersAtOnce);

    // Any other thread there, the same thread on another machine, or a caller that is not
    // the task goes the usual way, which keeps its fence.
    for (const [scope, environmentId, threadId] of [
      [taskScope(), laptopId, ThreadId.make("thread:laptop-other")],
      [taskScope(), EnvironmentId.make("environment-desk"), parent],
      [taskScope(ThreadId.make("thread:box-users-own")), laptopId, parent],
      [{ ...taskScope(), thread: undefined }, laptopId, parent],
    ] as const) {
      const sent = yield* messages.send(scope, environmentId, { ...toParent, threadId });
      expect(Option.isNone(sent), `${scope.thread?.threadId} → ${environmentId}/${threadId}`).toBe(
        true,
      );
    }

    // It is a message, never a restart or a fresh context of the parent.
    const restart = yield* messages
      .send(taskScope(), laptopId, { ...toParent, mode: "restart" })
      .pipe(Effect.flip);
    expect(restart.code).toBe("invalid_request");
  }).pipe(Effect.provide(layer)),
);

it.effect("a message the laptop refuses, never confirms, or stops collecting fails the send", () =>
  Effect.gen(function* () {
    const messages = yield* ParentMessages.ParentMessages;
    yield* messages.duringWait(collectorScope([]), { threadId: task }, answersAtOnce);

    const refused = yield* messages
      .send(taskScope(), laptopId, toParent)
      .pipe(Effect.flip, Effect.forkChild);
    const handed = yield* messages
      .duringWait(collectorScope([]), { threadId: task }, runningThread)
      .pipe(Effect.forkChild);
    const { messageId } = (yield* Fiber.join(handed)).parentMessages![0]!;
    yield* messages.duringWait(
      collectorScope([{ messageId, error: "The thread could not take a message now." }]),
      { threadId: task },
      answersAtOnce,
    );
    expect((yield* Fiber.join(refused)).message).toContain(
      "did not take the message: The thread could not take a message now.",
    );

    // Collected but never confirmed: the send gives up and the message is withdrawn.
    const unconfirmed = yield* messages
      .send(taskScope(), laptopId, { ...toParent, clientRequestId: "halfway" })
      .pipe(Effect.flip, Effect.forkChild);
    yield* messages.duringWait(collectorScope([]), { threadId: task }, runningThread);
    yield* TestClock.adjust(ParentMessages.DELIVERY_TIMEOUT);
    expect((yield* Fiber.join(unconfirmed)).message).toContain("did not confirm");
    const withdrawn = yield* messages.duringWait(
      collectorScope([]),
      { threadId: task },
      answersAtOnce,
    );
    expect(withdrawn.parentMessages).toBeUndefined();

    // A follower not heard from for a while no longer collects.
    yield* TestClock.adjust(Duration.minutes(2));
    const stale = yield* messages
      .send(taskScope(), laptopId, toParent)
      .pipe(Effect.flip, Effect.forkChild);
    yield* TestClock.adjust(Duration.seconds(10));
    expect((yield* Fiber.join(stale)).code).toBe("capability_denied");
  }).pipe(Effect.provide(layer)),
);

it.effect("a full-access task with nothing collecting keeps the way it had before", () =>
  Effect.gen(function* () {
    const messages = yield* ParentMessages.ParentMessages;
    const sent = yield* messages.send(taskScope(fullAccessTask), laptopId, toParent);
    expect(Option.isNone(sent)).toBe(true);
  }).pipe(Effect.provide(layer)),
);
