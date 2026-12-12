import { describe, expect, it } from "vite-plus/test";

import { sanitizeThreadCatchUp, sanitizeThreadTitle } from "./textGenerationUtils.ts";

describe("sanitizeThreadCatchUp", () => {
  it("keeps three plain lines and reads an empty needsYou as nothing", () => {
    expect(
      sanitizeThreadCatchUp({
        needsYou: "  ",
        happened: ["- Fixed the build", "", "2. Opened #12", "* Ran the tests", "• Fourth"],
        next: "  Waits for review\n",
      }),
    ).toEqual({
      needsYou: null,
      happened: ["Fixed the build", "Opened #12", "Ran the tests"],
      next: "Waits for review",
    });
  });
});

describe("sanitizeThreadTitle", () => {
  it.each([{ raw: '"Fix login redirect"', expected: "Fix login redirect" }])(
    "unwraps only a quote pair around the whole title: $raw",
    ({ raw, expected }) => {
      expect(sanitizeThreadTitle(raw)).toBe(expected);
    },
  );

  it("does not split a flag at the truncation point", () => {
    const prefix = "a".repeat(115);
    expect(sanitizeThreadTitle(`${prefix}🇺🇸 and more words`)).toBe(`${prefix}...`);
  });
});
