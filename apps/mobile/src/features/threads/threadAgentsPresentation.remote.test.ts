import { describe, expect, it } from "vite-plus/test";

import { subagentThreadTarget } from "@t3tools/client-runtime/state/thread-subagents";

import { resolveSubagentRowPresentation } from "./threadAgentsPresentation";

const base = {
  title: null,
  prompt: "Audit the timestamps",
  status: "running" as const,
  result: null,
  childThreadId: "thread-child" as never,
};

describe("resolveSubagentRowPresentation", () => {
  it("opens a task in a linked environment there, only when this app knows it", () => {
    const remote = {
      ...base,
      childThreadId: null,
      remoteChild: {
        environmentId: "environment-box" as never,
        threadId: "thread-on-box" as never,
        label: "Box",
      },
    };
    expect(resolveSubagentRowPresentation(remote).runsOn).toBe("Box");
    expect(resolveSubagentRowPresentation(remote, false).canOpenThread).toBe(false);
    expect(resolveSubagentRowPresentation(remote, true).canOpenThread).toBe(true);
    const here = "environment-here" as never;
    // Without its own connection, the task opens through the environment that links to it.
    expect(
      subagentThreadTarget(
        remote,
        here,
        () => undefined,
        () => true,
      ),
    ).toEqual({
      environmentId: "environment-box",
      threadId: "thread-on-box",
      linked: { viaEnvironmentId: here, label: "Box" },
    });
    expect(
      subagentThreadTarget(
        remote,
        here,
        (id) => (id === "environment-box" ? { connected: true } : undefined),
        () => false,
      ),
    ).toEqual({
      environmentId: "environment-box",
      threadId: "thread-on-box",
    });
    expect(
      subagentThreadTarget(
        base,
        here,
        () => undefined,
        () => false,
      ),
    ).toEqual({
      environmentId: here,
      threadId: "thread-child",
    });
  });
});
