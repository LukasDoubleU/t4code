import { CommandId, MessageId, type RunId, type ThreadId } from "@t3tools/contracts/baseSchemas";
import { IDLE_COMPACTION_TEXT, isUserPinnedThread } from "@t3tools/contracts/orchestrationV2";
import { type ScheduledTask, scheduledTaskThreadMode } from "@t3tools/contracts/scheduledTask";
import {
  resolveIdleCompaction,
  resolveProjectProviderInstanceEnabled,
} from "@t3tools/contracts/settings";
import * as DateTime from "effect/DateTime";
import * as Deferred from "effect/Deferred";
import * as Duration from "effect/Duration";
import * as Effect from "effect/Effect";
import * as FiberMap from "effect/FiberMap";
import * as Option from "effect/Option";
import * as Semaphore from "effect/Semaphore";
import * as Stream from "effect/Stream";

import * as ThreadMemory from "../memory/ThreadMemory.ts";
import * as ScheduledTaskService from "../scheduledTasks/ScheduledTaskService.ts";
import { forkParked } from "../serverActivation.ts";
import * as ServerSettings from "../serverSettings.ts";
import { BackgroundCompactions } from "./BackgroundCompactionService.ts";
import { idleCompactionWindow, MAKE_UP_MAX_IDLE_MS } from "./IdleCompaction.ts";
import * as Orchestrator from "./Orchestrator.ts";
import * as ProjectionStore from "./ProjectionStore.ts";
import * as ProviderSessionManager from "./ProviderSessionManager.ts";
import { isTerminalRunStatus } from "./ThreadManagementService.ts";

// Timers stall while the machine sleeps on most platforms, the wall clock does not: a long wait
// re-reads the clock this often, so a slot the sleep swallowed is noticed soon after waking.
const CLOCK_CHECK_MS = 60_000;
// A make-up compaction holds its turn in the queue until its run ends, or at most this long.
const MAKE_UP_HOLD_MS = 10 * 60_000;

function continuesThread(task: ScheduledTask, threadId: ThreadId): boolean {
  return task.enabled && task.threadId === threadId && scheduledTaskThreadMode(task) === "continue";
}

/** When this task next continues the thread's conversation, or null. */
function nextRunInThreadMs(task: ScheduledTask, threadId: ThreadId): number | null {
  if (!continuesThread(task, threadId) || task.nextRunAt === null) return null;
  const nextRunMs = Date.parse(task.nextRunAt);
  return Number.isFinite(nextRunMs) ? nextRunMs : null;
}

/**
 * Sends `/compact` as a visible turn in the window `idleCompactionWindow` names, or at once after
 * a scheduled run when the next task to continue the thread runs after the cache expires. A slot
 * missed while the machine slept or the server was stopped is made up later, one thread at a time.
 */
export const make = Effect.gen(function* () {
  const orchestrator = yield* Orchestrator.OrchestratorV2;
  const projections = yield* ProjectionStore.ProjectionStoreV2;
  const settings = yield* ServerSettings.ServerSettingsService;
  // Each make-up resumes a large session and re-reads it uncached, so they run one at a time.
  const makeUps = yield* Semaphore.make(1);
  const makeUpRuns = new Map<MessageId, Deferred.Deferred<void>>();
  const scheduledTasks = yield* ScheduledTaskService.ScheduledTaskService;
  const backgroundCompactions = yield* BackgroundCompactions;
  const providerSessions = yield* ProviderSessionManager.ProviderSessionManagerV2;

  /** When the task behind this message next continues the thread, or null to not compact for it. */
  const scheduledContinuation = Effect.fn("IdleCompactionService.scheduledContinuation")(function* (
    threadId: ThreadId,
    userMessageId: MessageId,
  ) {
    const message = (yield* projections.getMessagesById(threadId, [userMessageId])).get(
      userMessageId,
    );
    if (message?.scheduledTaskId === undefined) return null;
    const task = yield* scheduledTasks.findSettled(message.scheduledTaskId);
    // A one-time task can already be gone when its turn completes.
    if (task === null) return { nextRunMs: null };
    if (!continuesThread(task, threadId)) return null;
    const nextRunMs = nextRunInThreadMs(task, threadId);
    // Only a one-time task is finished without a next run; a webhook can fire again at any time.
    return nextRunMs === null && task.schedule.type !== "once" ? null : { nextRunMs };
  });

  const compactWhenDue = Effect.fn("IdleCompactionService.compactWhenDue")(
    function* (threadId: ThreadId, completedRunId: RunId, afterRestart = false) {
      let runId = completedRunId;
      // Set once the server may have missed the slot: after a restart, or after waiting for it.
      let makeUp = afterRestart;
      let queued = false;
      // Loops after the wait or a retarget: the thread may have moved on.
      while (true) {
        const current = yield* settings.getSettings;
        const thread = yield* projections.getThread(threadId);
        const claudeInstance = Object.hasOwn(current.providerInstances, thread.providerInstanceId)
          ? current.providerInstances[thread.providerInstanceId]?.driver === "claudeAgent"
          : thread.providerInstanceId === "claudeAgent";
        if (
          !claudeInstance ||
          resolveIdleCompaction(current, thread.providerInstanceId) === "off" ||
          !resolveProjectProviderInstanceEnabled(
            current,
            thread.projectId,
            thread.providerInstanceId,
          )
        )
          return;
        const activeProviderThreadIds =
          thread.activeProviderThreadId === null ? [] : [thread.activeProviderThreadId];
        const records = yield* projections.getThreadRecords(
          threadId,
          [
            "runs",
            "messages",
            "providerThreads",
            "providerTurns",
            "runtimeRequests",
            "turnItems",
            "contextTransfers",
          ],
          {
            messageRunIds: [runId],
            turnItemTypes: ["command_execution", "dynamic_tool", "subagent"],
            turnItemStatuses: ["pending", "running", "waiting"],
            // The latest run, active runs that hold background work, and rolled-back runs whose
            // items it ignores.
            runStatuses: ["preparing", "starting", "running", "rolled_back"],
            includeLatestRun: true,
            // Without an active provider thread there is no session to compact.
            providerThreadIds: activeProviderThreadIds,
            providerTurnThreadIds: activeProviderThreadIds,
            latestProviderTurnUsageOnly: true,
            runtimeRequestStatuses: ["pending"],
            contextTransferStatuses: ["pending"],
          },
        );
        if (
          !resolveProjectProviderInstanceEnabled(
            current,
            records.thread.projectId,
            records.thread.providerInstanceId,
          )
        )
          return;
        const latestRun = records.runs
          .filter((run) => run.status !== "cancelled" || run.startedAt !== null)
          .reduce<(typeof records.runs)[number] | undefined>(
            (latest, run) => (latest === undefined || run.ordinal > latest.ordinal ? run : latest),
            undefined,
          );
        // A late update for an earlier run replaced the latest run's timer, so take it over.
        if (latestRun?.status === "completed" && latestRun.id !== runId) {
          if (queued) return;
          runId = latestRun.id;
          continue;
        }
        const nowMs = DateTime.toEpochMillis(yield* DateTime.now);
        const mode = resolveIdleCompaction(current, records.thread.providerInstanceId);
        // A restart makes up cache slots only; the near-limit compaction keeps to its own timer.
        let window = idleCompactionWindow(records, nowMs, mode, {
          compactNearLimit: !afterRestart,
          makeUp,
        });
        const providerThreadId = records.thread.activeProviderThreadId;
        // The memory reminder rides on the next turn, which would be this `/compact`. Leave that
        // turn to the user, so the agent saves its memory before Claude compacts.
        if (
          window?.reason === "nearLimit" &&
          providerThreadId !== null &&
          current.pinnedThreadsKeepMemory &&
          isUserPinnedThread(records.thread) &&
          ThreadMemory.memoryNudgeDue(
            (yield* projections.getThreadRecords(threadId, ["providerTurns"], {
              providerTurnThreadIds: [providerThreadId],
            })).providerTurns,
            providerThreadId,
          )
        ) {
          window = idleCompactionWindow(records, nowMs, mode, { compactNearLimit: false, makeUp });
        }
        // The next scheduled run would miss the cache, so compact while it is warm, unless
        // this run's own native background work is still running.
        const scheduled =
          latestRun?.id === runId && !latestRun.freshContext
            ? yield* scheduledContinuation(threadId, latestRun.userMessageId)
            : null;
        const cacheSlot =
          scheduled === null
            ? null
            : idleCompactionWindow(records, nowMs, "beforeCacheExpires", {
                compactNearLimit: false,
              });
        let compactNow = false;
        if (
          cacheSlot?.runId === runId &&
          cacheSlot.reason === "beforeCacheExpires" &&
          !cacheSlot.hasNativeBackgroundWork &&
          (scheduled?.nextRunMs == null || scheduled.nextRunMs > cacheSlot.cacheExpiresMs)
        ) {
          // Another task may still reuse the warm cache, or be the only one left to continue.
          const { tasks } = yield* scheduledTasks.list();
          const nextRuns = tasks.flatMap((task) => nextRunInThreadMs(task, threadId) ?? []);
          compactNow =
            nextRuns.length > 0 && nextRuns.every((runMs) => runMs > cacheSlot.cacheExpiresMs);
        }
        if (!compactNow && window?.runId !== runId) return;
        if (!compactNow && window !== null && nowMs < window.startMs) {
          let wallMs = nowMs;
          while (wallMs < window.startMs) {
            yield* Effect.sleep(Duration.millis(Math.min(window.startMs - wallMs, CLOCK_CHECK_MS)));
            wallMs = DateTime.toEpochMillis(yield* DateTime.now);
          }
          makeUp = true;
          continue;
        }
        // Dispatch treats the run as busy until its turn-end capture commits, and that commit
        // reports the run again, with its checkpoint, before the capture effect settles.
        if (
          !latestRun?.checkpointId &&
          (yield* orchestrator.hasUnsettledCheckpointCapture(threadId))
        )
          return;
        // A copy still being prepared answers this /compact once ready; a second compaction now
        // would discard it. If it is dropped instead, the next pass sends a plain /compact.
        // The wait ends with the warm cache, so a copy that never settles doesn't hold the slot.
        if (providerThreadId !== null) {
          const expiresMs = (compactNow ? cacheSlot : window)?.cacheExpiresMs ?? Number.NaN;
          const waited = yield* backgroundCompactions
            .settled(providerThreadId)
            .pipe(
              Effect.timeoutOption(
                Duration.millis(expiresMs > nowMs ? expiresMs - nowMs : MAKE_UP_HOLD_MS),
              ),
            );
          if (Option.isNone(waited) || waited.value) continue;
        }
        // Queued make-ups check again once it is their turn: the user may have sent meanwhile.
        if (!compactNow && window?.reason === "missedSlot" && !queued) {
          yield* makeUps.takeScoped(1);
          queued = true;
          continue;
        }
        // An owed wake is about to start its own run; a /compact now would get ahead of it.
        if ((compactNow ? cacheSlot : window)?.hasNativeBackgroundWork) {
          const providerThread = records.providerThreads.find(
            (candidate) => candidate.id === records.thread.activeProviderThreadId,
          );
          const session =
            providerThread?.providerSessionId == null
              ? Option.none()
              : yield* providerSessions.get(providerThread.providerSessionId);
          if (
            providerThread !== undefined &&
            Option.isSome(session) &&
            session.value.owesBackgroundWake !== undefined &&
            (yield* session.value.owesBackgroundWake(providerThread))
          )
            return;
        }
        const messageId = MessageId.make(`idle-compact:${threadId}:${runId}`);
        const dispatch = orchestrator.dispatch({
          type: "message.dispatch",
          // One compaction per completed run, even across duplicate events.
          commandId: CommandId.make(`server:idle-compact:${threadId}:${runId}`),
          messageId,
          threadId,
          text: IDLE_COMPACTION_TEXT,
          attachments: [],
          createdBy: "agent",
          creationSource: "server",
          // Marks every compaction the server sends on its own; a new tag would fail older clients.
          idleCompaction: "beforeCacheExpires",
          dispatchMode: { type: "start_immediately" },
        });
        if (!queued) {
          yield* dispatch;
          return;
        }
        const ended = yield* Deferred.make<void>();
        makeUpRuns.set(messageId, ended);
        yield* dispatch.pipe(
          Effect.andThen(
            Deferred.await(ended).pipe(Effect.timeoutOption(Duration.millis(MAKE_UP_HOLD_MS))),
          ),
          Effect.ensuring(Effect.sync(() => makeUpRuns.delete(messageId))),
        );
        return;
      }
    },
    (effect, threadId) =>
      effect.pipe(
        Effect.scoped,
        Effect.catch((cause) => Effect.logWarning("idle compaction skipped", { threadId, cause })),
      ),
  );

  const start = Effect.fn("IdleCompactionService.start")(function* () {
    // Keyed by thread: a newer completed run replaces the waiting timer.
    const timers = yield* FiberMap.make<ThreadId>();
    yield* forkParked(
      Effect.gen(function* () {
        yield* Effect.forkScoped(
          Stream.runForEach(orchestrator.streamReactorEvents("lifecycle"), (event) => {
            if (event.type !== "run.updated" || !isTerminalRunStatus(event.payload.status))
              return Effect.void;
            const makeUpRun = makeUpRuns.get(event.payload.userMessageId);
            return Effect.andThen(
              makeUpRun === undefined ? Effect.void : Deferred.succeed(makeUpRun, undefined),
              event.payload.status === "completed"
                ? FiberMap.run(
                    timers,
                    event.threadId,
                    compactWhenDue(event.threadId, event.payload.id),
                  )
                : Effect.void,
            );
          }),
        );
        // Timers live in memory: re-arm those a stop dropped, and make up slots it missed.
        const since = DateTime.subtractDuration(
          yield* DateTime.now,
          Duration.millis(MAKE_UP_MAX_IDLE_MS),
        );
        for (const candidate of yield* projections.getIdleCompactionCandidates(since)) {
          yield* FiberMap.run(
            timers,
            candidate.threadId,
            compactWhenDue(candidate.threadId, candidate.runId, true),
            { onlyIfMissing: true },
          );
        }
      }).pipe(
        Effect.catch((cause) =>
          Effect.logWarning("idle compaction start-up scan failed", { cause }),
        ),
      ),
    );
  });
  return { start };
});
