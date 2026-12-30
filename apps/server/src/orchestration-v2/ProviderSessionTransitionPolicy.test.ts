import { assert, it } from "@effect/vitest";
import { ProviderDriverKind, ProviderInstanceId } from "@t3tools/contracts/providerInstance";

import { decideProviderSessionTransition } from "./ProviderSessionTransitionPolicy.ts";

const driver = ProviderDriverKind.make("codex");
const instanceId = ProviderInstanceId.make("codex");
const base = {
  driver,
  continuationIdentity: { driverKind: driver, continuationKey: "codex:account:one" },
  modelSelection: { instanceId, model: "gpt-5.1-codex" },
  runtimeMode: "full-access" as const,
  interactionMode: "default" as const,
  workspace: "/repo",
};

it("reuses compatible sessions and treats interaction mode as turn-scoped", () => {
  assert.deepEqual(
    decideProviderSessionTransition({
      current: base,
      target: { ...base, interactionMode: "plan", available: true },
    }),
    { type: "reuse" },
  );
});

it("resumes across Claude accounts, whose sessions carry over between homes", () => {
  const claude = ProviderDriverKind.make("claudeAgent");
  const account = (instance: string, home: string) => ({
    ...base,
    driver: claude,
    continuationIdentity: { driverKind: claude, continuationKey: `claude:home:${home}` },
    modelSelection: { instanceId: ProviderInstanceId.make(instance), model: "claude-opus-4-7" },
  });
  assert.deepEqual(
    decideProviderSessionTransition({
      current: account("claude", "/home/user/.claude"),
      target: { ...account("claude_two", "/home/user/.claude-two"), available: true },
    }),
    { type: "restart_and_resume" },
  );
});
