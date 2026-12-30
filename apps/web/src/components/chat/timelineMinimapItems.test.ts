import { describe, expect, it } from "vite-plus/test";
import { EnvironmentId, MessageId, ThreadId } from "@t3tools/contracts/baseSchemas";
import { serializeAssistantCitation } from "@t3tools/shared/assistantCitations";
import {
  formatComposerContextReference,
  toComposerContextId,
} from "@t3tools/shared/composerContextReferences";

import {
  isTimelineMinimapRangeVisible,
  resolveTimelineMinimapMarkCapacity,
} from "./MessagesTimeline.logic";
import {
  groupTimelineMinimapItems,
  markdownPlainText,
  resolveTimelineMinimapPreview,
  type TimelineMinimapItem,
  type TimelineMinimapMark,
} from "./timelineMinimapItems";

function makeItems(authoredAt: ReadonlyArray<number>, count: number): TimelineMinimapItem[] {
  const authored = new Set(authoredAt);
  return Array.from({ length: count }, (_, index) => ({
    id: `turn-${index}`,
    rowIndex: index * 3,
    userAuthored: authored.has(index),
    userText: `message ${index}`,
    assistantText: null,
  }));
}

function flattenIds(marks: ReadonlyArray<TimelineMinimapMark>) {
  return marks.flatMap((mark) => mark.items.map((item) => item.id));
}

/** The preview of a mark with one turn, as the turn's own texts. */
function turnPreview(mark: Parameters<typeof resolveTimelineMinimapPreview>[0]) {
  const preview = resolveTimelineMinimapPreview(mark);
  return preview?.kind === "turn" ? preview : null;
}

describe("groupTimelineMinimapItems", () => {
  it("keeps one mark per turn while the rail has room", () => {
    const items = makeItems([0, 2], 12);
    const capacity = resolveTimelineMinimapMarkCapacity((items.length - 1) * 8);

    for (const marks of [
      groupTimelineMinimapItems(items, capacity),
      groupTimelineMinimapItems(items, null),
    ]) {
      expect(marks.map((mark) => mark.id)).toEqual(items.map((item) => item.id));
      expect(marks.every((mark) => mark.items.length === 1)).toBe(true);
    }
  });

  it("groups a long thread to fit the rail and keeps every turn in order", () => {
    const items = makeItems([0, 40, 41, 150, 299], 300);
    const capacity = resolveTimelineMinimapMarkCapacity(600);

    const marks = groupTimelineMinimapItems(items, capacity);

    expect(capacity).toBe(76);
    expect(marks.length).toBeLessThanOrEqual(76);
    expect(marks.length).toBeGreaterThan(60);
    expect(flattenIds(marks)).toEqual(items.map((item) => item.id));
    expect(marks.map((mark) => mark.firstItemIndex)).toEqual(
      marks.map((mark) => items.indexOf(mark.items[0]!)),
    );
  });

  it("keeps the user's own messages as single marks", () => {
    const authoredAt = [0, 40, 41, 150, 299];
    const items = makeItems(authoredAt, 300);

    const marks = groupTimelineMinimapItems(items, 76);

    for (const index of authoredAt) {
      const mark = marks.find((candidate) => candidate.items.includes(items[index]!));
      expect(mark?.items).toEqual([items[index]]);
    }
    expect(
      marks.filter((mark) => mark.items.length > 1).every((mark) => mark.items.length <= 5),
    ).toBe(true);
  });

  it("groups the user's own messages too when they alone overflow the rail", () => {
    const items = makeItems(
      Array.from({ length: 200 }, (_, index) => index),
      200,
    );

    const marks = groupTimelineMinimapItems(items, 50);

    expect(marks).toHaveLength(50);
    expect(marks.every((mark) => mark.items.length === 4)).toBe(true);
    expect(flattenIds(marks)).toEqual(items.map((item) => item.id));
  });
});

describe("timeline minimap groups", () => {
  it("previews a group as its turn count and first and last message", () => {
    const items = makeItems([], 300);
    const group = groupTimelineMinimapItems(items, 76).find((mark) => mark.items.length > 1);

    expect(resolveTimelineMinimapPreview(group ?? null)).toEqual({
      kind: "group",
      turnCount: group?.items.length,
      firstUserText: group?.items[0]?.userText,
      lastUserText: group?.items.at(-1)?.userText,
    });
  });

  it("counts a group in view while any row of its range is visible", () => {
    expect(isTimelineMinimapRangeVisible(10, 30, 18, 22)).toBe(true);
    expect(isTimelineMinimapRangeVisible(10, 30, 28, 40)).toBe(true);
    expect(isTimelineMinimapRangeVisible(10, 30, 31, 40)).toBe(false);
    expect(isTimelineMinimapRangeVisible(10, 30, null, null)).toBe(false);
  });
});

describe("resolveTimelineMinimapPreview", () => {
  it("previews a quote, a context chip and a file link in the user's message as their text", () => {
    const quote = serializeAssistantCitation({
      version: 1,
      environmentId: EnvironmentId.make("env-1"),
      threadId: ThreadId.make("thread-1"),
      messageId: MessageId.make("assistant-1"),
      text: "Array[int](0) misses on a cold start.",
      start: 0,
      end: 37,
      prefix: "",
      suffix: "",
      comment: "why *twice*?",
    });
    const file = formatComposerContextReference({
      kind: "file",
      contextId: toComposerContextId("init"),
      label: "__init__.py",
    });
    const preview = resolveTimelineMinimapPreview({
      id: "turn-1",
      firstItemIndex: 0,
      items: [
        {
          id: "turn-1",
          rowIndex: 0,
          userText: `${quote}\nWhere do ${file} and [math.ts](src/math.ts) cover this **now**?`,
          assistantText: null,
          userAuthored: true,
        },
      ],
    });
    expect(preview?.kind === "turn" ? preview.userText : null).toBe(
      "Array[int](0) misses on a cold start. Comment: why *twice*? Where do __init__.py and math.ts cover this now?",
    );
  });
  it("keeps single tildes as the user message bubble shows them", () => {
    const preview = resolveTimelineMinimapPreview({
      id: "turn-1",
      firstItemIndex: 0,
      items: [
        {
          id: "turn-1",
          rowIndex: 0,
          userText: "Deploy takes 2~3 days, review 4~5 days",
          assistantText: null,
          userAuthored: true,
        },
      ],
    });
    expect(preview?.kind === "turn" ? preview.userText : null).toBe(
      "Deploy takes 2~3 days, review 4~5 days",
    );
  });
  it("leaves out a GitHub alert marker the message shows as the callout's label", () => {
    const preview = turnPreview({
      id: "turn-1",
      firstItemIndex: 0,
      items: [
        {
          id: "turn-1",
          rowIndex: 0,
          userText: "> [!NOTE]  \n> Run the tests first.",
          assistantText: "Done.\n\n> [!warning]\n> The cache is cold.\n\n> [!TIP] Keep this.",
          userAuthored: true,
        },
      ],
    });
    expect(preview?.userText).toBe("Run the tests first.");
    expect(preview?.assistantText).toBe("Done. The cache is cold. [!TIP] Keep this.");
    expect(markdownPlainText("> \\[!NOTE\\]\n> Literal.")).toBe("[!NOTE] Literal.");
  });
  it("runs the text inside inline HTML together, as the reply shows it", () => {
    const preview = turnPreview({
      id: "turn-1",
      firstItemIndex: 0,
      items: [
        {
          id: "turn-1",
          rowIndex: 0,
          userText: null,
          assistantText: "Press <kbd><kbd>Ctrl</kbd>+<kbd>C</kbd></kbd>, then <b>`vp test`.</b>",
          userAuthored: true,
        },
      ],
    });
    expect(preview?.assistantText).toBe("Press Ctrl+C, then vp test.");
  });
  it("previews Codex citations, follow-ups and templates as the chip and label they show", () => {
    const preview = turnPreview({
      id: "turn-1",
      firstItemIndex: 0,
      items: [
        {
          id: "turn-1",
          rowIndex: 0,
          userText:
            'Is <div class="x"> in :codex-file-citation{path="/repo/src/app.ts" line_range_start="12"} or `:codex-file-citation{path="/a.ts"}`?',
          assistantText:
            'See :codex-file-citation{path="/repo/src/app.ts" line_range_start="12"} and :codex-followup[**run** `vp test`]{prompt="Run the tests"}.\n\n::artifact-template{skill_name="artifact-template-hello-world" skill_directory="/skills/hello" display_name="Hello World" artifact_kind="document"}',
          userAuthored: true,
        },
      ],
    });
    expect(preview?.userText).toBe(
      'Is <div class="x"> in app.ts or :codex-file-citation{path="/a.ts"}?',
    );
    expect(preview?.assistantText).toBe(
      "See app.ts and run vp test. Hello World (Document template)",
    );
  });

  it("runs the text inside u, mark and small together, as the reply shows it", () => {
    const preview = turnPreview({
      id: "turn-1",
      firstItemIndex: 0,
      items: [
        {
          id: "turn-1",
          rowIndex: 0,
          userText: null,
          assistantText: "<mark>**Note**: run</mark> <u>`vp test`.</u> <small>See *docs*.</small>",
          userAuthored: true,
        },
      ],
    });
    expect(preview?.assistantText).toBe("Note: run vp test. See docs.");
  });

  it("runs the text inside a details summary together, as the reply shows it", () => {
    const preview = turnPreview({
      id: "turn-1",
      firstItemIndex: 0,
      items: [
        {
          id: "turn-1",
          rowIndex: 0,
          userText: null,
          assistantText:
            "<details>\n<summary>Test output (<code>vp test</code>)</summary>\n\nAll 12 tests passed.\n\n</details>",
          userAuthored: true,
        },
      ],
    });
    expect(preview?.assistantText).toBe("Test output (vp test) All 12 tests passed.");
  });

  it("runs the text inside a definition list's terms and details together", () => {
    const preview = turnPreview({
      id: "turn-1",
      firstItemIndex: 0,
      items: [
        {
          id: "turn-1",
          rowIndex: 0,
          userText: null,
          assistantText:
            "<dl>\n<dt><code>--force</code>:</dt>\n<dd>Skips the <b>check</b>.</dd>\n</dl>",
          userAuthored: true,
        },
      ],
    });
    expect(preview?.assistantText).toBe("--force: Skips the check.");
  });

  it("keeps raised and lowered numbers apart from the digits before them", () => {
    const preview = turnPreview({
      id: "turn-1",
      firstItemIndex: 0,
      items: [
        {
          id: "turn-1",
          rowIndex: 0,
          userText: null,
          userAuthored: true,
          assistantText: "Capacity is 10<sup>6</sup> rows of H<sub>2</sub>O, decay 10<sup>-3</sup>",
        },
      ],
    });
    expect(preview?.assistantText).toBe("Capacity is 10⁶ rows of H₂O, decay 10⁻³");
  });

  it("keeps paragraphs inside a definition's details apart", () => {
    const preview = turnPreview({
      id: "turn-1",
      firstItemIndex: 0,
      items: [
        {
          id: "turn-1",
          rowIndex: 0,
          userText: null,
          assistantText: "<dl><dt>Term</dt><dd><p>One.</p><p>Two.</p></dd></dl>",
          userAuthored: true,
        },
      ],
    });
    expect(preview?.assistantText).toBe("Term One. Two.");
  });

  it("keeps task list markers, as copied text does", () => {
    const preview = turnPreview({
      id: "turn-1",
      firstItemIndex: 0,
      items: [
        {
          id: "turn-1",
          userAuthored: true,
          rowIndex: 0,
          userText: "- [x] Ship it\n- [ ] Tell people",
          assistantText: "- [x] Tests\n\n- [ ] Docs",
        },
      ],
    });
    expect(preview?.userText).toBe("[x] Ship it [ ] Tell people");
    expect(preview?.assistantText).toBe("[x] Tests [ ] Docs");
  });

  it("keeps adjacent badge labels apart, linked or not", () => {
    const preview = turnPreview({
      id: "turn-1",
      firstItemIndex: 0,
      items: [
        {
          id: "turn-1",
          userAuthored: true,
          rowIndex: 0,
          userText: null,
          assistantText:
            "[![build](https://x/b.svg)](https://x/ci)[![coverage](https://x/c.svg)](https://x/cov)![](https://x/e.svg)![license](https://x/l.svg)",
        },
      ],
    });
    expect(preview?.assistantText).toBe("build coverage license");
  });
});
