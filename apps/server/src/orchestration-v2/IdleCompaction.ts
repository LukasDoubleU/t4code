import type { ProviderThreadId } from "@t3tools/contracts/baseSchemas";
import {
  isListedThreadLineage,
  type OrchestrationV2PendingBackgroundTask,
  type OrchestrationV2ThreadProjection,
} from "@t3tools/contracts/orchestrationV2";
import type { IdleCompactionMode } from "@t3tools/contracts/settings";
import { COMPACTION_SUGGESTION_MIN_TOKENS } from "@t3tools/shared/claudeCompaction";
import { derivePendingBackgroundWork } from "@t3tools/shared/orchestrationV2PendingBackgroundWork";
import * as DateTime from "effect/DateTime";

import { contextNearLimit } from "../memory/ThreadMemory.ts";
import { runOutcome } from "./RestartBackgroundNote.ts";

// Claude Code's idleCompaction defaults to 200K and won't go below 100K. Below
// that a cold re-read is cheap, so compacting mostly loses context for little
// saving.
const MIN_CONTEXT_TOKENS = COMPACTION_SUGGESTION_MIN_TOKENS;
// Start this long before the cache expires: enough for the session to resume
// and send the compaction while the cache is still warm.
const LEAD_MS = 2 * 60_000;
// One more turn from here usually passes Claude's threshold, so that turn would compact anyway;
// compacting now moves the wait to while the user drafts. Above the memory reminder's 85%, so
// that reminder usually reaches the agent a turn earlier.
const NEAR_LIMIT_SHARE = 0.9;
// Lets a quick follow-up go out first and still finishes while the user drafts a longer one.
const NEAR_LIMIT_DELAY_MS = 60_000;
// A missed slot is made up only for a thread idle at most this long: an overnight sleep or a
// day's downtime, not every thread a server started after weeks would find.
export const MAKE_UP_MAX_IDLE_MS = 24 * 60 * 60_000;
const CLAUDE_SESSION_CRON_TASK_PREFIX = "claude-session-cron:";

// ScheduleWakeup and session crons live only in the Claude process without
// blocking process replacement. An owed subagent wake is a background_task too; owed command
// and monitor wakes keep their kind, so IdleCompactionService asks the live session.
function blocksIdleCompaction(
  task: Pick<OrchestrationV2PendingBackgroundTask, "taskId" | "kind">,
): boolean {
  return (
    task.kind === "background_task" ||
    (task.kind === "command" && task.taskId.startsWith(CLAUDE_SESSION_CRON_TASK_PREFIX))
  );
}

function latestTokenUsage(
  providerTurns: OrchestrationV2ThreadProjection["providerTurns"],
  providerThreadId: ProviderThreadId | null,
) {
  return providerTurns
    .filter((turn) => turn.providerThreadId === providerThreadId && turn.tokenUsage !== undefined)
    .map((turn) => turn.tokenUsage!)
    .toSorted((left, right) => Date.parse(right.updatedAt) - Date.parse(left.updatedAt))[0];
}

/**
 * A request served fully from cache creates no cache entry and reports no TTL, but it still
 * refreshes the cache. That expiry is unknown, so it is null.
 */
function promptCacheEndMs(usage: ReturnType<typeof latestTokenUsage>): number | null {
  const endMs = Date.parse(usage?.promptCacheExpiresAt ?? "");
  return Number.isFinite(endMs) ? endMs : null;
}

export function isPromptCacheWarm(
  providerTurns: OrchestrationV2ThreadProjection["providerTurns"],
  providerThreadId: ProviderThreadId | null,
  nowMs: number,
): boolean {
  const endMs = promptCacheEndMs(latestTokenUsage(providerTurns, providerThreadId));
  return endMs !== null && nowMs < endMs;
}

export type IdleCompactionRecords = Pick<
  OrchestrationV2ThreadProjection,
  | "thread"
  | "runs"
  | "messages"
  | "providerThreads"
  | "providerTurns"
  | "runtimeRequests"
  | "turnItems"
  | "contextTransfers"
>;

/**
 * When an idle Claude thread should compact, or null: soon after its turn near Claude's threshold
 * (unless "off"), else under "beforeCacheExpires" shortly before the prompt cache (1h on
 * subscriptions, 5m on API keys) expires. With `makeUp`, a slot the server missed is due now
 * ("missedSlot"): it pays an uncached read, as the next send would have.
 */
export function idleCompactionWindow(
  {
    thread,
    runs,
    messages,
    providerThreads,
    providerTurns,
    runtimeRequests,
    turnItems,
    contextTransfers,
  }: IdleCompactionRecords,
  nowMs: number,
  mode: IdleCompactionMode,
  {
    compactNearLimit = true,
    makeUp = false,
  }: {
    /** False while something must reach the agent before a compaction near the limit. */
    readonly compactNearLimit?: boolean;
    /** The server may have missed the slot: it was asleep or stopped when the slot came. */
    readonly makeUp?: boolean;
  } = {},
): {
  readonly runId: (typeof runs)[number]["id"];
  readonly startMs: number;
  readonly reason: "nearLimit" | "beforeCacheExpires" | "missedSlot";
  /** When the prompt cache expires, for a cache slot; NaN for "nearLimit". */
  readonly cacheExpiresMs: number;
  readonly hasNativeBackgroundWork: boolean;
} | null {
  if (mode === "off") return null;
  if (thread.deletedAt !== null || thread.archivedAt !== null) return null;
  if (thread.settledAt !== null || thread.settledOverride === "settled") return null;
  if (thread.snoozedUntil != null && DateTime.toEpochMillis(thread.snoozedUntil) > nowMs)
    return null;
  if (!isListedThreadLineage(thread.lineage)) return null;
  // A removed or steered queued message leaves a cancelled run that never started.
  const latestRun = runs
    .filter((run) => run.status !== "cancelled" || run.startedAt !== null)
    .reduce<(typeof runs)[number] | null>(
      (latest, run) => (latest === null || run.ordinal > latest.ordinal ? run : latest),
      null,
    );
  // A completed run that lost awaited background work waits for its restart-continuation note.
  if (latestRun === null || runOutcome(latestRun) !== "completed" || latestRun.completedAt === null)
    return null;
  const message = messages.find((candidate) => candidate.id === latestRun.userMessageId);
  // Never compact a compaction, so one idle spell compacts at most once.
  if (message === undefined || message.text.trim().toLowerCase() === "/compact") return null;
  // Delegated children report later as their own message, so they never count as native work.
  const pendingNativeBackgroundWork = derivePendingBackgroundWork({
    latestRun,
    runs,
    providerThreads,
    turnItems: turnItems.filter((item) => item.type !== "subagent" || item.origin !== "app_owned"),
    activeProviderThreadId: thread.activeProviderThreadId,
  });
  if (
    runtimeRequests.some((request) => request.status === "pending") ||
    // A pending merge-back belongs to the user's next message.
    contextTransfers.some(
      (transfer) =>
        transfer.type === "merge_back" &&
        transfer.targetThreadId === thread.id &&
        transfer.status === "pending",
    ) ||
    pendingNativeBackgroundWork.some(blocksIdleCompaction)
  )
    return null;
  const providerThread = providerThreads.find(
    (candidate) => candidate.id === thread.activeProviderThreadId,
  );
  // The thread's current selection receives the /compact, so it must still be this Claude session.
  if (
    providerThread?.driver !== "claudeAgent" ||
    providerThread.id !== latestRun.providerThreadId ||
    providerThread.providerInstanceId !== thread.providerInstanceId ||
    latestRun.providerInstanceId !== thread.providerInstanceId ||
    // The prompt cache is per model, so compacting on a newly selected model reads cold.
    latestRun.modelSelection.model !== thread.modelSelection.model
  )
    return null;
  const hasNativeBackgroundWork = pendingNativeBackgroundWork.length > 0;
  const usage = latestTokenUsage(providerTurns, providerThread.id);
  if (usage === undefined) return null;
  // No minimum size: this close to its threshold, the next turn compacts whatever the size.
  if (compactNearLimit && contextNearLimit(usage, NEAR_LIMIT_SHARE)) {
    return {
      runId: latestRun.id,
      startMs: DateTime.toEpochMillis(latestRun.completedAt) + NEAR_LIMIT_DELAY_MS,
      reason: "nearLimit",
      cacheExpiresMs: Number.NaN,
      hasNativeBackgroundWork,
    };
  }
  if (mode !== "beforeCacheExpires" || usage.usedTokens < MIN_CONTEXT_TOKENS) return null;
  const endMs = promptCacheEndMs(usage);
  if (endMs === null) return null;
  if (nowMs < endMs)
    return {
      runId: latestRun.id,
      startMs: endMs - LEAD_MS,
      reason: "beforeCacheExpires",
      cacheExpiresMs: endMs,
      hasNativeBackgroundWork,
    };
  if (!makeUp || nowMs - DateTime.toEpochMillis(latestRun.completedAt) > MAKE_UP_MAX_IDLE_MS)
    return null;
  return {
    runId: latestRun.id,
    startMs: endMs - LEAD_MS,
    reason: "missedSlot",
    cacheExpiresMs: endMs,
    hasNativeBackgroundWork,
  };
}
