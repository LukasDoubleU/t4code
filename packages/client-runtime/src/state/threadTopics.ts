import type { ScopedThreadRef } from "@t3tools/contracts/environment";
import type { OrchestrationV2ThreadShell } from "@t3tools/contracts/orchestrationV2";

import { threadKey } from "./entities.ts";

/** What a thread says about the thread it came from. */
export type ThreadTopicLinks = Pick<
  OrchestrationV2ThreadShell,
  "launchedBy" | "delegatedFrom" | "continuedIn" | "lineage"
>;

// The thread whose work this one is: the thread it continues in after a fresh start, the
// parent of a subagent or delegated task, or the thread whose agent launched it.
function upstreamOf(environmentId: ScopedThreadRef["environmentId"], thread: ThreadTopicLinks) {
  if (thread.continuedIn !== undefined) return { environmentId, threadId: thread.continuedIn };
  const { parentThreadId, relationshipToParent } = thread.lineage;
  if (relationshipToParent === "subagent" && parentThreadId !== null) {
    return { environmentId, threadId: parentThreadId };
  }
  return thread.delegatedFrom ?? thread.launchedBy ?? null;
}

/**
 * The nearest expert up a launched or delegated thread's launchers, through subagents, tasks, other
 * topics and fresh starts, so topics stay flat. No expert at a loop, an unknown thread, or a thread
 * on another environment that is not itself an expert.
 */
export function resolveThreadTopicOf(input: {
  readonly ref: ScopedThreadRef;
  readonly thread: Pick<ThreadTopicLinks, "launchedBy" | "delegatedFrom">;
  readonly lookup: (ref: ScopedThreadRef) => ThreadTopicLinks | undefined;
  readonly isExpert: (ref: ScopedThreadRef) => boolean;
}): ScopedThreadRef | null {
  const { lookup, isExpert } = input;
  const seen = new Set([threadKey(input.ref)]);
  let current: ScopedThreadRef | null =
    input.thread.launchedBy ?? input.thread.delegatedFrom ?? null;
  while (current !== null) {
    const key = threadKey(current);
    if (seen.has(key)) return null;
    if (isExpert(current)) return current;
    if (current.environmentId !== input.ref.environmentId) return null;
    seen.add(key);
    const thread = lookup(current);
    if (thread === undefined) return null;
    current = upstreamOf(current.environmentId, thread);
  }
  return null;
}
