import { assert, it } from "@effect/vitest";

import { t3CodeOrchestrationSections } from "./orchestrationInstructions.ts";

it("keeps every section whole within Codex's per-entry limit", () => {
  for (const nativeSubagents of [true, false]) {
    for (const section of t3CodeOrchestrationSections(nativeSubagents)) {
      assert.isBelow(new TextEncoder().encode(section).length, 4000);
    }
  }
});
