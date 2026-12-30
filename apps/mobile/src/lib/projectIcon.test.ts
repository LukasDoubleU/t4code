import type { ProjectIconOverride } from "@t3tools/contracts/project";
import { describe, expect, it } from "vite-plus/test";

import { emojiIconInput, resolveProjectChipIcon, threadIconSource } from "./projectIcon";

const project = (title: string, projectIcon?: ProjectIconOverride) => ({
  title,
  workspaceRoot: `/work/${title}`,
  projectIcon,
});

describe("resolveProjectChipIcon", () => {
  const favicon = () => "https://env.example/favicon.png";

  it("prefers a custom icon over the favicon", () => {
    expect(
      resolveProjectChipIcon(
        project("t3code", { kind: "monogram", text: "Q7", color: "violet" }),
        null,
        favicon,
      ),
    ).toEqual({ kind: "monogram", text: "Q7", color: "violet" });
    expect(
      resolveProjectChipIcon(project("t3code", { kind: "emoji", emoji: "🚀" }), null, favicon),
    ).toEqual({ kind: "emoji", emoji: "🚀" });
    expect(
      resolveProjectChipIcon(
        project("lucide proj", { kind: "lucide", name: "rocket", color: "emerald" }),
        null,
        favicon,
      ),
    ).toEqual({ kind: "monogram", text: "LP", color: "emerald" });
  });
});

describe("threadIconSource", () => {
  const docs = { title: "Docs", projectIcon: { kind: "emoji", emoji: "x" } as const };

  it("shows the project's icon until the thread has one of its own", () => {
    expect(threadIconSource(docs, { title: "Release", icon: null })).toEqual({
      projectIcon: docs.projectIcon,
      projectTitle: "Docs",
    });
    const own = { kind: "lucide", name: "flask-conical", color: "teal" } as const;
    expect(threadIconSource(docs, { title: "Release", icon: own })).toEqual({
      projectIcon: own,
      projectTitle: "Release",
    });
  });
});

describe("emojiIconInput", () => {
  it("takes an emoji and refuses text", () => {
    expect(emojiIconInput("  \u{1F9EA} ")).toBe("\u{1F9EA}");
    expect(emojiIconInput("\u{1F468}‍\u{1F469}‍\u{1F467}")).toBe("\u{1F468}‍\u{1F469}‍\u{1F467}");
    expect(emojiIconInput("")).toBeNull();
    expect(emojiIconInput("Docs")).toBeNull();
  });
});
