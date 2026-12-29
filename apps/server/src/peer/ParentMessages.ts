import { type EnvironmentId, MessageId, type ThreadId } from "@t3tools/contracts/baseSchemas";
import { linkOriginIsFenced } from "@t3tools/contracts/orchestrationV2";
import {
  OrchestratorMcpFailure,
  type OrchestratorMcpParentMessage,
  type OrchestratorMcpParentMessageAck,
  type OrchestratorMcpThreadSendInput,
  type OrchestratorMcpThreadSendResult,
  type OrchestratorMcpThreadWaitInput,
  type OrchestratorMcpThreadWaitResult,
} from "@t3tools/contracts/orchestratorMcp";
import * as Clock from "effect/Clock";
import * as Context from "effect/Context";
import * as Digest from "effect/crypto/Digest";
import * as SecureRandom from "effect/crypto/SecureRandom";
import * as Deferred from "effect/Deferred";
import * as Duration from "effect/Duration";
import * as Effect from "effect/Effect";
import * as Hex from "effect/encoding/Hex";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";

import * as ServerEnvironment from "../environment/ServerEnvironment.ts";
import type * as McpInvocationContext from "../mcp/McpInvocationContext.ts";
import { unavailable } from "../mcp/threadAccess.ts";
import * as ThreadManagement from "../orchestration-v2/ThreadManagementService.ts";

/** How long a send waits for the delegating environment to say what it did with the message. */
export const DELIVERY_TIMEOUT = Duration.seconds(60);
/**
 * A follower collects on every wait, and its waits are at most 45 s apart while it follows,
 * so one heard from within this long still collects.
 */
const COLLECTOR_GRACE_MS = 90_000;
/**
 * How long a send waits for a follower that is not collecting yet: the task's first turn
 * starts before its follower's first wait, and a dropped route takes a retry to come back.
 */
const COLLECTOR_WAIT = Duration.seconds(10);
/** The most messages one wait hands out; the rest go with the next. */
const MAX_PER_WAIT = 10;

type Scope = McpInvocationContext.McpInvocationScope;

/**
 * A linked task's message to the thread that delegated it. No link here reaches that thread, so
 * it waits here until the delegating side's follower collects it with its wait on the task, and
 * says how it went with the next. Only that link collects; the target is the task's own record.
 */
export class ParentMessages extends Context.Service<
  ParentMessages,
  {
    /**
     * `t3_thread_send` to the thread that delegated the calling task, delivered when the
     * delegating environment collects it. None when the target is any other thread.
     */
    readonly send: (
      scope: Scope,
      environmentId: EnvironmentId | undefined,
      input: OrchestratorMcpThreadSendInput,
    ) => Effect.Effect<Option.Option<OrchestratorMcpThreadSendResult>, OrchestratorMcpFailure>;
    /**
     * `t3_thread_wait` on a task thread. A wait the link that delegated it makes to collect
     * ends early with what the task sent its parent; any other wait is left as it is.
     */
    readonly duringWait: <E>(
      scope: Scope,
      input: OrchestratorMcpThreadWaitInput,
      wait: (
        input: OrchestratorMcpThreadWaitInput,
      ) => Effect.Effect<OrchestratorMcpThreadWaitResult, E>,
    ) => Effect.Effect<OrchestratorMcpThreadWaitResult, E | OrchestratorMcpFailure>;
  }
>()("t3/peer/ParentMessages") {}

const noWay = new OrchestratorMcpFailure({
  code: "capability_denied",
  message:
    "There is no way to reach the thread that delegated this task right now: its machine is not collecting messages from this task (it may be offline, run an older version, or no longer follow this task). Put the content in your reply instead.",
});

const unconfirmed = new OrchestratorMcpFailure({
  code: "orchestration_error",
  message:
    "The machine that delegated this task did not confirm the message in time, so it may or may not have arrived. Put what matters in your reply instead of sending it again.",
});

const notAMessage = new OrchestratorMcpFailure({
  code: "invalid_request",
  message:
    "A message to the thread that delegated this task goes as an ordinary message, which starts or steers its turn: omit mode, freshContext and outputSchema.",
});

interface Pending {
  readonly message: OrchestratorMcpParentMessage;
  readonly acked: Deferred.Deferred<OrchestratorMcpParentMessageAck>;
}

interface Mailbox {
  readonly pending: Map<MessageId, Pending>;
  /** Collecting waits running now. */
  collecting: number;
  /** Sends waiting for a collector. */
  waiting: number;
  lastCollectedAt: number;
  /** Completed, and replaced, whenever a message arrives. */
  arrived: Deferred.Deferred<void>;
  /** Completed, and replaced, whenever a collecting wait starts. */
  collected: Deferred.Deferred<void>;
}

const make = Effect.gen(function* () {
  const threads = yield* ThreadManagement.ThreadManagementService;
  const environment = yield* ServerEnvironment.ServerEnvironment;
  const crypto = yield* Digest.Digest;
  const random = yield* SecureRandom.SecureRandom;
  // In memory: a message waits here only while its send waits, which a restart ends anyway.
  const mailboxes = new Map<ThreadId, Mailbox>();

  const mailbox = (threadId: ThreadId, now: number) => {
    for (const [id, box] of mailboxes) {
      if (
        box.collecting === 0 &&
        box.waiting === 0 &&
        box.pending.size === 0 &&
        now - box.lastCollectedAt > COLLECTOR_GRACE_MS
      ) {
        mailboxes.delete(id);
      }
    }
    const existing = mailboxes.get(threadId);
    if (existing !== undefined) return existing;
    const created: Mailbox = {
      pending: new Map(),
      collecting: 0,
      waiting: 0,
      lastCollectedAt: Number.NEGATIVE_INFINITY,
      arrived: Deferred.makeUnsafe<void>(),
      collected: Deferred.makeUnsafe<void>(),
    };
    mailboxes.set(threadId, created);
    return created;
  };

  const collecting = (box: Mailbox, now: number) =>
    box.collecting > 0 || now - box.lastCollectedAt <= COLLECTOR_GRACE_MS;

  /** A retry with the same clientRequestId is the same message, which the other side delivers once. */
  const messageIdFor = (scope: Scope, clientRequestId: string | undefined) =>
    clientRequestId === undefined
      ? random.uuidV4().pipe(Effect.map((id) => MessageId.make(`parent-message:${id}`)))
      : crypto
          .digest(
            Digest.sha256,
            new TextEncoder().encode(`${scope.requestNamespace}\n${clientRequestId}`),
          )
          .pipe(
            Effect.map((digest) => MessageId.make(`parent-message:${Hex.encode(digest)}`)),
            Effect.orDie,
          );

  const send: ParentMessages["Service"]["send"] = Effect.fn("ParentMessages.send")(
    function* (scope, environmentId, input) {
      if (scope.thread === undefined) return Option.none();
      const task = yield* threads
        .getThreadShell(scope.thread.threadId)
        .pipe(Effect.mapError(unavailable));
      const parent = task?.delegatedFrom;
      // Only a link records a parent, and only with its own stamp; the target comes from that record.
      if (
        task == null ||
        parent == null ||
        task.linkOrigin === undefined ||
        parent.threadId !== input.threadId ||
        (environmentId !== undefined && environmentId !== parent.environmentId)
      ) {
        return Option.none();
      }
      if (
        input.freshContext === true ||
        input.outputSchema !== undefined ||
        (input.mode !== undefined && input.mode !== "auto")
      )
        return yield* notAMessage;
      const box = mailbox(task.id, yield* Clock.currentTimeMillis);
      if (!collecting(box, yield* Clock.currentTimeMillis)) {
        // Unfenced work keeps whatever way it had before, such as this environment's own link.
        if (!linkOriginIsFenced(task.linkOrigin)) return Option.none();
        box.waiting += 1;
        const collector = yield* Deferred.await(box.collected).pipe(
          Effect.timeoutOption(COLLECTOR_WAIT),
          Effect.ensuring(
            Effect.sync(() => {
              box.waiting -= 1;
            }),
          ),
        );
        if (Option.isNone(collector)) return yield* noWay;
      }
      const messageId = yield* messageIdFor(scope, input.clientRequestId);
      let entry = box.pending.get(messageId);
      if (entry === undefined) {
        const here = yield* environment.getDescriptor;
        entry = {
          message: {
            messageId,
            message: input.message,
            sentFrom: {
              environmentId: here.environmentId,
              threadId: task.id,
              title: task.title,
              label: here.label,
            },
          },
          acked: Deferred.makeUnsafe<OrchestratorMcpParentMessageAck>(),
        };
        box.pending.set(messageId, entry);
        const arrived = box.arrived;
        box.arrived = Deferred.makeUnsafe<void>();
        Deferred.doneUnsafe(arrived, Effect.void);
      }
      const pending = entry;
      const withdraw = Effect.sync(() => {
        if (box.pending.get(messageId) === pending) box.pending.delete(messageId);
      });
      const ack = yield* Deferred.await(pending.acked).pipe(
        Effect.timeoutOption(DELIVERY_TIMEOUT),
        Effect.onInterrupt(() => withdraw),
      );
      if (Option.isNone(ack)) {
        yield* withdraw;
        return yield* unconfirmed;
      }
      if ("error" in ack.value) {
        return yield* new OrchestratorMcpFailure({
          code: "orchestration_error",
          message: `The thread that delegated this task did not take the message: ${ack.value.error}`,
        });
      }
      return Option.some({
        threadId: parent.threadId,
        messageId,
        runId: ack.value.runId,
        status: ack.value.status,
        delivery: ack.value.delivery,
      } satisfies OrchestratorMcpThreadSendResult);
    },
  );

  const duringWait: ParentMessages["Service"]["duringWait"] = Effect.fn(
    "ParentMessages.duringWait",
  )(function* <E>(
    scope: Scope,
    input: OrchestratorMcpThreadWaitInput,
    wait: (
      input: OrchestratorMcpThreadWaitInput,
    ) => Effect.Effect<OrchestratorMcpThreadWaitResult, E>,
  ) {
    const client = scope.client;
    if (client?.linked !== true || client.parentMessageAcks === undefined)
      return yield* wait(input);
    const task = yield* threads
      .getThreadShell(input.threadId)
      .pipe(Effect.orElseSucceed(() => null));
    // Only the link that delegated the task collects what it sends its parent.
    if (task?.delegatedFrom == null || task.linkOrigin?.sessionId !== client.sessionId)
      return yield* wait(input);
    const box = mailbox(task.id, yield* Clock.currentTimeMillis);
    for (const ack of client.parentMessageAcks) {
      const pending = box.pending.get(ack.messageId);
      if (pending === undefined) continue;
      box.pending.delete(ack.messageId);
      Deferred.doneUnsafe(pending.acked, Effect.succeed(ack));
    }
    const now = wait({ ...input, timeoutMs: 1 });
    const result = yield* Effect.acquireUseRelease(
      Effect.sync(() => {
        box.collecting += 1;
        const collected = box.collected;
        box.collected = Deferred.makeUnsafe<void>();
        Deferred.doneUnsafe(collected, Effect.void);
      }),
      () =>
        box.pending.size > 0
          ? now
          : Effect.raceFirst(wait(input), Deferred.await(box.arrived).pipe(Effect.andThen(now))),
      () =>
        Clock.currentTimeMillis.pipe(
          Effect.map((at) => {
            box.collecting -= 1;
            box.lastCollectedAt = at;
          }),
        ),
    );
    const messages = [...box.pending.values()]
      .slice(0, MAX_PER_WAIT)
      .map((pending) => pending.message);
    return messages.length === 0 ? result : { ...result, parentMessages: messages };
  });

  return ParentMessages.of({ send, duringWait });
});

export const layer = Layer.effect(ParentMessages, make);

/** `send`, where this environment has the service; elsewhere no target is a parent. */
export const sendToParent = (
  scope: Scope,
  environmentId: EnvironmentId | undefined,
  input: OrchestratorMcpThreadSendInput,
) =>
  Effect.serviceOption(ParentMessages).pipe(
    Effect.flatMap((service) =>
      Option.isNone(service)
        ? Effect.succeed(Option.none<OrchestratorMcpThreadSendResult>())
        : service.value.send(scope, environmentId, input),
    ),
  );
