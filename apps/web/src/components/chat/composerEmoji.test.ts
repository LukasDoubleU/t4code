import { describe, expect, it } from "vite-plus/test";

import { emojiForShortcode, searchEmoji, withEmojiUse, type EmojiEntry } from "./composerEmoji";

const index: EmojiEntry[] = [
  { emoji: "😄", names: ["smile"], tags: ["happy", "laugh"], description: "" },
  { emoji: "😆", names: ["laughing"], tags: ["haha"], description: "" },
  { emoji: "🤣", names: ["rofl"], tags: ["lol", "laughing"], description: "" },
];

describe("composer emoji", () => {
  it("ranks by picks on this device, then by match quality", () => {
    const emojis = (query: string, usage = {}) =>
      searchEmoji(index, query, usage).map((match) => match.entry.emoji);
    expect(emojis("laugh")).toEqual(["😆", "😄", "🤣"]);
    expect(emojis("laugh", { "🤣": 2 })).toEqual(["🤣", "😆", "😄"]);
  });

  it("resolves a closed shortcode only from an exact shortcode or alias", () => {
    expect(emojiForShortcode(index, "laugh", {})).toBe("😄");
    expect(emojiForShortcode(index, "lol", {})).toBe("🤣");
    expect(emojiForShortcode(index, "lau", {})).toBeNull();
    expect(emojiForShortcode(index, "laughing", { "🤣": 5 })).toBe("😆");
  });

  it("keeps the usage table bounded and the latest pick in it", () => {
    let usage = {};
    for (let i = 0; i < 100; i += 1) usage = withEmojiUse(usage, `e${i}`);
    expect(Object.keys(usage)).toHaveLength(64);
    expect(usage).toHaveProperty("e99", 1);
  });
});
