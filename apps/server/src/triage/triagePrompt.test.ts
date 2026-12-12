// oxlint-disable effecttsgo/node-builtin-import -- reads the repository playbook synchronously to compare it with the bundled copy
import * as NodeFS from "node:fs";
import * as NodePath from "node:path";

import { assert, it } from "@effect/vitest";

import { TRIAGE_PLAYBOOK, triageRefusal } from "./triagePrompt.ts";

it("refuses triage on fork builds and points to the fork's issues", () => {
  for (const version of ["0.1.7-t4.1", "0.1.7-test.2"]) {
    assert.include(triageRefusal(version), "https://github.com/LukasDoubleU/t4code/issues");
  }
  for (const version of ["0.1.6", "0.1.7-nightly.20261031.1"]) {
    assert.isNull(triageRefusal(version));
  }
});

it("stays byte-identical to .github/triage/PLAYBOOK.md", () => {
  // Older releases fetch the repository playbook.
  const canonicalPath = NodePath.join(
    import.meta.dirname,
    "../../../../.github/triage/PLAYBOOK.md",
  );
  assert.equal(TRIAGE_PLAYBOOK, NodeFS.readFileSync(canonicalPath, "utf8"));
});
