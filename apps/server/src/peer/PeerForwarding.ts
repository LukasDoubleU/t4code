import type { EnvironmentId, ThreadId } from "@t3tools/contracts/baseSchemas";
import { linkOriginIsFenced } from "@t3tools/contracts/orchestrationV2";
import {
  OrchestratorMcpFailure,
  OrchestratorMcpThreadInterruptInput,
  OrchestratorMcpThreadInterruptResult,
  OrchestratorMcpThreadListInput,
  type OrchestratorMcpThreadListRow,
  OrchestratorMcpThreadListResult,
  OrchestratorMcpThreadReadInput,
  type OrchestratorMcpParentMessageAck,
  OrchestratorMcpThreadReadResult,
  type OrchestratorMcpThreadSendInput,
  OrchestratorMcpThreadWaitInput,
  OrchestratorMcpThreadWaitResult,
  type OrchestratorMcpUnlistedEnvironment,
  type OrchestratorMcpEnvironmentLinksResult,
} from "@t3tools/contracts/orchestratorMcp";
import type { PeerLinkError, PeerLinkSummary } from "@t3tools/contracts/peerLink";
import { RuntimeMode } from "@t3tools/contracts/providerPolicy";
import * as Context from "effect/Context";
import * as Digest from "effect/crypto/Digest";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as Hex from "effect/encoding/Hex";
import * as Layer from "effect/Layer";
import * as Result from "effect/Result";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";
import type * as Tool from "effect/ai/Tool";

import * as ServerEnvironment from "../environment/ServerEnvironment.ts";
import { runtimeModeRank } from "../mcp/delegatedTaskModes.ts";
import { assertNotLinked, callerLinkOrigin } from "../mcp/linkOrigin.ts";
import * as McpInvocationContext from "../mcp/McpInvocationContext.ts";
import {
  DEFAULT_WAIT_TIMEOUT_MS,
  MAX_WAIT_TIMEOUT_MS,
  readCaller,
  receivedMessage,
  unavailable,
  validateThreadWaitTimeoutMs,
} from "../mcp/threadAccess.ts";
import * as ThreadManagement from "../orchestration-v2/ThreadManagementService.ts";
import * as ParentMessages from "./ParentMessages.ts";
import * as PeerLinks from "./PeerLinks.ts";
import * as PeerMcpClient from "./PeerMcpClient.ts";

type Scope = McpInvocationContext.McpInvocationScope;

/**
 * Runs T3 MCP tools in a linked environment for an agent here. The tool's own
 * declaration checks the agent here first; the linked environment then holds
 * the call to the link's access, narrowed to the agent's modes, which every
 * forwarded call carries.
 */
export class PeerForwarding extends Context.Service<
  PeerForwarding,
  {
    /**
     * Runs `tool` in the linked environment `environmentId` with `params`. A
     * `t3_thread_wait` goes in pieces short enough to survive any route.
     */
    readonly call: <T extends Tool.Any>(
      scope: Scope,
      tool: T,
      environmentId: EnvironmentId,
      params: Tool.Parameters<T>,
    ) => Effect.Effect<Tool.Success<T>, OrchestratorMcpFailure>;
    /** `t3_thread_read` there. */
    readonly readThread: (
      scope: Scope,
      environmentId: EnvironmentId,
      input: OrchestratorMcpThreadReadInput,
    ) => Effect.Effect<OrchestratorMcpThreadReadResult, OrchestratorMcpFailure>;
    /** `t3_thread_interrupt` there. */
    readonly interruptThread: (
      scope: Scope,
      environmentId: EnvironmentId,
      input: OrchestratorMcpThreadInterruptInput,
    ) => Effect.Effect<OrchestratorMcpThreadInterruptResult, OrchestratorMcpFailure>;
    /**
     * `t3_thread_wait` there, bounded like a local wait.
     * Unlike `call`, a message for the caller's thread does not end it.
     * With `parentMessageAcks`, a follower collects what the task there sent its parent here,
     * and reports what it did with the ones it collected before.
     */
    readonly waitForThread: (
      scope: Scope,
      environmentId: EnvironmentId,
      input: OrchestratorMcpThreadWaitInput,
      questionCursor?: string,
      parentMessageAcks?: ReadonlyArray<OrchestratorMcpParentMessageAck>,
    ) => Effect.Effect<OrchestratorMcpThreadWaitResult, OrchestratorMcpFailure>;
    /** The environments this one links to, as an agent sees them. */
    readonly links: (
      scope: Scope,
    ) => Effect.Effect<OrchestratorMcpEnvironmentLinksResult, OrchestratorMcpFailure>;
    /**
     * `t3_thread_list` of every project's pinned threads in each linked
     * environment, and the ones that could not list theirs.
     */
    readonly pinnedThreads: (
      scope: Scope,
      input: OrchestratorMcpThreadListInput,
    ) => Effect.Effect<
      {
        readonly threads: ReadonlyArray<OrchestratorMcpThreadListRow>;
        readonly total: number;
        readonly unlisted: ReadonlyArray<OrchestratorMcpUnlistedEnvironment>;
      },
      OrchestratorMcpFailure
    >;
    /**
     * The one linked environment that has a thread this environment does not,
     * or nothing when none that answered has it. Several having it is an error.
     */
    readonly locateThread: (
      scope: Scope,
      threadId: ThreadId,
    ) => Effect.Effect<EnvironmentId | undefined, OrchestratorMcpFailure>;
  }
>()("t3/peer/PeerForwarding") {}

/** What an agent hears when it names another machine while a managed policy turns links off. */
export const linkedEnvironmentsOff = new OrchestratorMcpFailure({
  code: "capability_denied",
  message:
    "Linked environments is turned off on this machine by its organization's policy, so no tool can act on another machine. Leave out environmentId to work here.",
});

const isRuntimeMode = Schema.is(RuntimeMode);

const linkStorageFailure = (error: PeerLinkError) =>
  new OrchestratorMcpFailure({ code: "orchestration_error", message: error.message });

/** The linked environment a call names, or nothing when it names this one. */
export const remoteTarget = (scope: Scope, environmentId: EnvironmentId | undefined) =>
  environmentId === scope.environmentId ? undefined : environmentId;

// Older peers reject beforePosition during parameter validation.
const BEFORE_POSITION_REFUSAL =
  /^Invalid parameters for tool 't3_thread_read': Unknown arguments? (?:"[^"]+", )*"beforePosition"(?:, "[^"]+")*\. Accepted arguments: /;
const refusesBeforePosition = (failure: { readonly code: string; readonly message: string }) =>
  failure.code === "invalid_request" && BEFORE_POSITION_REFUSAL.test(failure.message);

/** A newest-page read, retried as the peer always served it when the peer refuses the cursor. */
const readNewestOrRetry = Effect.fn("PeerForwarding.readNewestOrRetry")(function* <A>(
  read: (args: unknown) => Effect.Effect<A, OrchestratorMcpFailure>,
  newest: unknown,
  params: unknown,
) {
  return yield* read(newest).pipe(Effect.catchIf(refusesBeforePosition, () => read(params)));
});

const make = Effect.gen(function* () {
  const peers = yield* PeerMcpClient.PeerMcpClient;
  const links = yield* PeerLinks.PeerLinks;
  const crypto = yield* Digest.Digest;
  const threads = yield* ThreadManagement.ThreadManagementService;
  const environment = yield* ServerEnvironment.ServerEnvironment;

  /**
   * The caller's own limits and thread, which travel with every forwarded call: the peer sees only the
   * link's credential, so a caller that may not control threads here is refused here. Work a
   * link started never uses this environment's links, since the peer would see this
   * environment's session instead of that link, and its fence could not hold.
   */
  const forwardingCaller = (scope: Scope) =>
    readCaller().pipe(
      Effect.tap((caller) => assertNotLinked(caller, "use this environment's links")),
      Effect.provideService(McpInvocationContext.McpInvocationContext, scope),
      Effect.provideService(ThreadManagement.ThreadManagementService, threads),
    );

  /**
   * Every caller here reaches the peer as the one link session, so a retry
   * key is scoped to its caller before it leaves: two agents here reusing a
   * key never collide there, and one agent retrying gets its first result.
   */
  const scopedRequestId = (namespace: string, clientRequestId: string) =>
    crypto.digest(Digest.sha256, new TextEncoder().encode(`${namespace}\n${clientRequestId}`)).pipe(
      Effect.map((digest) => `fwd:${Hex.encode(digest)}`),
      Effect.orDie,
    );

  /**
   * The linked environment refuses a mode above the link's access too, but as
   * "broader than parent mode", which misleads when the parent here is broader.
   * A read-only link refuses the launch there with its own capability error,
   * and an expired one is left to say it expired.
   */
  const assertWithinLinkAccess = Effect.fn("PeerForwarding.assertWithinLinkAccess")(function* (
    environmentId: EnvironmentId,
    requested: unknown,
  ) {
    if (!isRuntimeMode(requested)) return;
    const link = yield* links.get(environmentId).pipe(Effect.mapError(linkStorageFailure));
    if (Option.isNone(link)) return;
    if (DateTime.isLessThanOrEqualTo(link.value.expiresAt, yield* DateTime.now)) return;
    const { label, access } = link.value;
    if (access === "read-only" || runtimeModeRank(requested) <= runtimeModeRank(access)) return;
    return yield* new OrchestratorMcpFailure({
      code: "runtime_mode_escalation_denied",
      message: `Linked environment "${label}" was linked with ${access} access, so work there cannot run in ${requested}. Omit runtimeMode to run it at a mode up to ${access}, or link it again with broader access.`,
    });
  });

  /** Tool and contract schemas are plain data: they encode and decode without services. */
  const forward = Effect.fn("PeerForwarding.forward")(function* <A>(
    scope: Scope,
    toolName: string,
    parameters: Schema.Top,
    success: Schema.Top,
    environmentId: EnvironmentId,
    params: unknown,
    questionCursor?: string,
    parentMessageAcks?: ReadonlyArray<OrchestratorMcpParentMessageAck>,
  ) {
    const { caller, limits } = yield* forwardingCaller(scope);
    const encoded = (yield* Schema.encodeUnknownEffect(parameters as Schema.Encoder<unknown>)(
      params,
    ).pipe(Effect.mapError(unavailable))) as Record<string, unknown>;
    const { environmentId: _target, ...args } = encoded;
    yield* assertWithinLinkAccess(environmentId, args.runtimeMode);
    // A pending upload lives here, so it cannot go with the call.
    if (Array.isArray(args.attachments) && args.attachments.length > 0) {
      return yield* new OrchestratorMcpFailure({
        code: "invalid_request",
        message: "A launch in a linked environment cannot carry attachments yet.",
      });
    }
    if (typeof args.clientRequestId === "string") {
      args.clientRequestId = yield* scopedRequestId(scope.requestNamespace, args.clientRequestId);
    }
    // So a message sent there names the thread that sent it, even to a client that cannot reach here.
    const sender =
      caller === undefined
        ? undefined
        : {
            environmentId: scope.environmentId,
            threadId: caller.id,
            title: caller.title,
          };
    return yield* peers.call({
      environmentId,
      tool: toolName,
      questionCursor,
      arguments: args,
      limits,
      ...(sender === undefined ? {} : { sender }),
      ...(parentMessageAcks === undefined ? {} : { parentMessageAcks }),
      success: success as Schema.Decoder<A>,
    });
  });

  const readThread: PeerForwarding["Service"]["readThread"] = (scope, environmentId, input) =>
    forward<OrchestratorMcpThreadReadResult>(
      scope,
      "t3_thread_read",
      OrchestratorMcpThreadReadInput,
      OrchestratorMcpThreadReadResult,
      environmentId,
      input,
    );

  const interruptThread: PeerForwarding["Service"]["interruptThread"] = (
    scope,
    environmentId,
    input,
  ) =>
    forward<OrchestratorMcpThreadInterruptResult>(
      scope,
      "t3_thread_interrupt",
      OrchestratorMcpThreadInterruptInput,
      OrchestratorMcpThreadInterruptResult,
      environmentId,
      input,
    );

  const waitForThread: PeerForwarding["Service"]["waitForThread"] = (
    scope,
    environmentId,
    input,
    questionCursor,
    parentMessageAcks,
  ) =>
    forward<OrchestratorMcpThreadWaitResult>(
      scope,
      "t3_thread_wait",
      OrchestratorMcpThreadWaitInput,
      OrchestratorMcpThreadWaitResult,
      environmentId,
      {
        ...input,
        timeoutMs: Math.min(
          MAX_WAIT_TIMEOUT_MS,
          Math.max(1, input.timeoutMs ?? DEFAULT_WAIT_TIMEOUT_MS),
        ),
      },
      questionCursor,
      parentMessageAcks,
    );

  /**
   * An agent's own `t3_thread_wait` blocks its turn here, so a message for its
   * thread ends the wait here, whatever the run there does. The run there is
   * read once more for its state then.
   */
  const waitAsCaller = Effect.fn("PeerForwarding.waitAsCaller")(function* (
    scope: Scope,
    environmentId: EnvironmentId,
    input: OrchestratorMcpThreadWaitInput,
  ) {
    const settles = waitForThread(scope, environmentId, input);
    if (scope.thread === undefined) return yield* settles;
    const woken = threads.awaitIncomingMessage(scope.thread.threadId).pipe(
      Effect.mapError(unavailable),
      Effect.flatMap((incoming) =>
        Effect.all(
          [
            waitForThread(scope, environmentId, { ...input, timeoutMs: 1 }),
            receivedMessage(threads, incoming),
          ],
          { concurrency: 2 },
        ),
      ),
      Effect.map(([result, messageReceived]) => ({ ...result, timedOut: false, messageReceived })),
    );
    return yield* Effect.raceFirst(settles, woken);
  });

  /**
   * A message sent there, or a thread launched there, names the thread here that sent it, which
   * a client there may never have seen. What the agent passed is replaced: only this side knows
   * its caller.
   */
  const withSender = Effect.fn("PeerForwarding.withSender")(function* (
    scope: Scope,
    { sentFrom: _claimed, ...input }: { readonly sentFrom?: unknown },
  ) {
    const sender =
      scope.thread === undefined
        ? null
        : yield* threads.getThreadShell(scope.thread.threadId).pipe(Effect.mapError(unavailable));
    if (sender === null) return input;
    const here = yield* environment.getDescriptor;
    return {
      ...input,
      sentFrom: {
        environmentId: scope.environmentId,
        threadId: sender.id,
        title: sender.title,
        label: here.label,
      },
    };
  });

  // While a policy turns links off, agents start nothing over them. Tasks already running there
  // keep following through readThread, waitForThread and interruptThread, so they still finish.
  const requireEnabled =
    links.disabled === undefined ? Effect.void : Effect.fail(linkedEnvironmentsOff);

  // Older peers page some cursorless reads forward; ask for the newest page, as a read here gets.
  const newestPage = (toolName: string, params: unknown) => {
    if (toolName !== "t3_thread_read") return undefined;
    const input = params as OrchestratorMcpThreadReadInput;
    return input.afterPosition === undefined && input.beforePosition === undefined
      ? { ...input, beforePosition: Number.MAX_SAFE_INTEGER }
      : undefined;
  };

  const call: PeerForwarding["Service"]["call"] = (scope, tool, environmentId, params) => {
    const forwardTool = (
      args: unknown,
    ): Effect.Effect<Tool.Success<typeof tool>, OrchestratorMcpFailure> =>
      forward(scope, tool.name, tool.parametersSchema, tool.successSchema, environmentId, args);
    const newest = newestPage(tool.name, params);
    const forwarded: Effect.Effect<
      Tool.Success<typeof tool>,
      OrchestratorMcpFailure
    > = tool.name === "t3_thread_wait"
      ? (validateThreadWaitTimeoutMs((params as OrchestratorMcpThreadWaitInput).timeoutMs).pipe(
          Effect.flatMap((timeoutMs) =>
            waitAsCaller(scope, environmentId, {
              ...(params as OrchestratorMcpThreadWaitInput),
              timeoutMs,
            }),
          ),
        ) as Effect.Effect<Tool.Success<typeof tool>, OrchestratorMcpFailure>)
      : tool.name === "t3_thread_send"
        ? // A task a link delegated here reaches the thread that delegated it without any link here.
          ParentMessages.sendToParent(
            scope,
            environmentId,
            params as OrchestratorMcpThreadSendInput,
          ).pipe(
            Effect.flatMap((sent) =>
              Option.isSome(sent)
                ? Effect.succeed(sent.value as Tool.Success<typeof tool>)
                : withSender(scope, params as { readonly sentFrom?: unknown }).pipe(
                    Effect.flatMap((input) => forwardTool(input)),
                  ),
            ),
          )
        : tool.name === "t3_thread_launch"
          ? withSender(scope, params as { readonly sentFrom?: unknown }).pipe(
              Effect.flatMap((sent) => forwardTool(sent)),
            )
          : newest === undefined
            ? forwardTool(params)
            : readNewestOrRetry(forwardTool, newest, params);
    return Effect.andThen(requireEnabled, forwarded);
  };

  /**
   * The next step for an agent whose machine is not linked: without it, an
   * empty list reads as a dead end and agents go looking elsewhere.
   */
  const NOT_LISTED =
    "Not listed: not linked yet. Call t3_environment_link with a hint from the user's words.";

  const listLinks: PeerForwarding["Service"]["links"] = Effect.fn("PeerForwarding.listLinks")(
    function* (scope) {
      yield* forwardingCaller(scope);
      yield* requireEnabled;
      const listed = yield* links.list.pipe(Effect.mapError(linkStorageFailure));
      return {
        environmentId: scope.environmentId,
        links: listed.map((link) => ({
          environmentId: link.environmentId,
          label: link.label,
          status: link.status,
          access: link.access,
          expiresAt: DateTime.formatIso(link.expiresAt),
          lastError: link.lastError,
        })),
        notListed: NOT_LISTED,
      };
    },
  );

  /**
   * A call that came through a link never asks this environment's links in
   * turn, whatever the link's access: two environments linked to each other
   * would ask each other forever. Work a link started here may ask them only
   * when that link has full access; a fenced link keeps its work inside.
   */
  const asksLinks = (scope: Scope) =>
    readCaller().pipe(
      Effect.map((caller) => {
        if (caller.scope.client?.linked === true) return false;
        const origin = callerLinkOrigin(caller);
        return origin === undefined || !linkOriginIsFenced(origin);
      }),
      Effect.provideService(McpInvocationContext.McpInvocationContext, scope),
      Effect.provideService(ThreadManagement.ThreadManagementService, threads),
    );

  const unanswered = (link: PeerLinkSummary): OrchestratorMcpUnlistedEnvironment => ({
    environmentId: link.environmentId,
    label: link.label,
    error:
      link.status === "expired"
        ? `The link to ${link.label} expired. Link it again with a new pairing code from ${link.label}.`
        : `${link.label} did not answer.`,
  });

  /** The links that answer now, and why each other one is left out. */
  const answeringLinks = links.list.pipe(
    Effect.mapError(
      (error) =>
        new OrchestratorMcpFailure({ code: "orchestration_error", message: error.message }),
    ),
    Effect.map((listed) => ({
      answering: listed.filter((link) => link.status === "reachable"),
      silent: listed.filter((link) => link.status !== "reachable").map(unanswered),
    })),
  );

  const pinnedThreads: PeerForwarding["Service"]["pinnedThreads"] = Effect.fn(
    "PeerForwarding.pinnedThreads",
  )(function* (scope, input) {
    if (!(yield* asksLinks(scope))) return { threads: [], total: 0, unlisted: [] };
    const { answering, silent } = yield* answeringLinks;
    const { cursor: _cursor, ...rest } = input;
    // A linked environment on an older build still lists children that copied
    // their parent's pin, unless it is told to leave children out.
    const listing = { ...rest, includeSubagents: false };
    const listed = yield* Effect.forEach(
      answering,
      (link) =>
        forward<OrchestratorMcpThreadListResult>(
          scope,
          "t3_thread_list",
          OrchestratorMcpThreadListInput,
          OrchestratorMcpThreadListResult,
          link.environmentId,
          listing,
        ).pipe(
          Effect.result,
          Effect.map((result) => ({ link, result })),
        ),
      { concurrency: "unbounded" },
    );
    return {
      threads: listed.flatMap(({ link, result }) =>
        Result.isSuccess(result)
          ? result.success.threads.map((thread) => ({
              ...thread,
              environmentId: link.environmentId,
              environmentLabel: link.label,
            }))
          : [],
      ),
      total: listed.reduce(
        (sum, { result }) => sum + (Result.isSuccess(result) ? result.success.total : 0),
        0,
      ),
      unlisted: [
        ...silent,
        ...listed.flatMap(({ link, result }) =>
          Result.isFailure(result)
            ? [
                {
                  environmentId: link.environmentId,
                  label: link.label,
                  error: result.failure.message,
                },
              ]
            : [],
        ),
      ],
    };
  });

  const locateThread: PeerForwarding["Service"]["locateThread"] = Effect.fn(
    "PeerForwarding.locateThread",
  )(function* (scope, threadId) {
    // A caller that may not ask the links hears that the thread is not here.
    if (!(yield* asksLinks(scope).pipe(Effect.orElseSucceed(() => false)))) return undefined;
    const { answering, silent } = yield* answeringLinks;
    // The smallest read there: only whether the thread exists matters.
    const probed = yield* Effect.forEach(
      answering,
      (link) =>
        readThread(scope, link.environmentId, {
          threadId,
          limit: 1,
          runLimit: 1,
          maxCharsPerItem: 1,
        }).pipe(
          Effect.result,
          Effect.map((result) => ({ link, result })),
        ),
      { concurrency: "unbounded" },
    );
    const holders = probed.flatMap(({ link, result }) => (Result.isSuccess(result) ? [link] : []));
    const [holder, ...others] = holders;
    if (holder !== undefined && others.length === 0) return holder.environmentId;
    if (holder !== undefined) {
      return yield* new OrchestratorMcpFailure({
        code: "invalid_request",
        message: `Thread ${threadId} is in several linked environments: ${holders
          .map((link) => `${link.label} (${link.environmentId})`)
          .join(", ")}. Pass environmentId to pick one.`,
      });
    }
    const unchecked = [
      ...silent,
      ...probed.flatMap(({ link, result }) =>
        Result.isFailure(result) && result.failure.code !== "thread_not_found"
          ? [{ error: `${link.label}: ${result.failure.message}` }]
          : [],
      ),
    ];
    if (unchecked.length === 0) return undefined;
    return yield* new OrchestratorMcpFailure({
      code: "thread_not_found",
      message: `Thread ${threadId} is neither here nor in a linked environment that answered. ${unchecked
        .map((environment) => environment.error)
        .join(" ")}`,
    });
  });

  return PeerForwarding.of({
    call,
    readThread,
    interruptThread,
    waitForThread,
    links: listLinks,
    pinnedThreads,
    locateThread,
  });
});

export const layer = Layer.effect(PeerForwarding, make);
