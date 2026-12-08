export interface EmojiEntry {
  readonly emoji: string;
  /** GitHub shortcodes, such as `+1` and `thumbsup`. */
  readonly names: ReadonlyArray<string>;
  readonly tags: ReadonlyArray<string>;
  readonly description: string;
}

export type EmojiUsage = Readonly<Record<string, number>>;

export interface EmojiMatch {
  readonly entry: EmojiEntry;
  /** The shortcode or alias the query matched. */
  readonly alias: string;
  /** The matched shortcode, or the emoji's first one when only an alias matched. */
  readonly shortcode: string;
}

let emojiIndexPromise: Promise<ReadonlyArray<EmojiEntry>> | null = null;
let emojiIndex: ReadonlyArray<EmojiEntry> | null = null;

/** The emoji data, loaded on first use so it stays out of the initial bundle. */
export function loadEmojiIndex(): Promise<ReadonlyArray<EmojiEntry>> {
  emojiIndexPromise ??= import("gemoji").then(
    ({ gemoji }) => (emojiIndex = gemoji),
    (error: unknown) => {
      emojiIndexPromise = null;
      throw error;
    },
  );
  return emojiIndexPromise;
}

export function loadedEmojiIndex(): ReadonlyArray<EmojiEntry> | null {
  return emojiIndex;
}

// Exact shortcode, shortcode prefix, exact alias, alias prefix, then a later word of either.
function matchQuality(entry: EmojiEntry, query: string): { quality: number; alias: string } | null {
  let best: { quality: number; alias: string } | null = null;
  const consider = (quality: number, alias: string) => {
    if (best === null || quality < best.quality) best = { quality, alias };
  };
  for (const name of entry.names) {
    if (name === query) return { quality: 0, alias: name };
    if (name.startsWith(query)) consider(1, name);
    else if (name.includes(`_${query}`)) consider(4, name);
  }
  for (const tag of entry.tags) {
    if (tag === query) consider(2, tag);
    else if (tag.startsWith(query)) consider(3, tag);
  }
  return best;
}

/** Matches ranked by how often this device picked them, then by match quality. */
export function searchEmoji(
  index: ReadonlyArray<EmojiEntry>,
  rawQuery: string,
  usage: EmojiUsage,
  limit = 40,
): EmojiMatch[] {
  const query = rawQuery.toLowerCase();
  if (query.length === 0) return [];
  const scored: Array<{
    entry: EmojiEntry;
    alias: string;
    quality: number;
    uses: number;
    order: number;
  }> = [];
  index.forEach((entry, order) => {
    const match = matchQuality(entry, query);
    if (match === null) return;
    scored.push({ entry, ...match, uses: usage[entry.emoji] ?? 0, order });
  });
  scored.sort((a, b) => b.uses - a.uses || a.quality - b.quality || a.order - b.order);
  return scored.slice(0, limit).map(({ entry, alias }) => ({
    entry,
    alias,
    shortcode: entry.names.includes(alias) ? alias : (entry.names[0] ?? alias),
  }));
}

/** The emoji a closed `:shortcode:` names: its exact shortcode, else the most used exact alias. */
export function emojiForShortcode(
  index: ReadonlyArray<EmojiEntry>,
  shortcode: string,
  usage: EmojiUsage,
): string | null {
  const query = shortcode.toLowerCase();
  const named = index.find((entry) => entry.names.includes(query));
  if (named) return named.emoji;
  const top = searchEmoji(index, query, usage).find(({ alias }) => alias === query);
  return top?.entry.emoji ?? null;
}

const EMOJI_USAGE_STORAGE_KEY = "t3code:emoji-usage:v1";
const EMOJI_USAGE_LIMIT = 64;

export function readEmojiUsage(): EmojiUsage {
  try {
    const parsed: unknown = JSON.parse(
      window.localStorage.getItem(EMOJI_USAGE_STORAGE_KEY) ?? "{}",
    );
    if (typeof parsed !== "object" || parsed === null || Array.isArray(parsed)) return {};
    return Object.fromEntries(
      Object.entries(parsed).filter(
        (entry): entry is [string, number] => typeof entry[1] === "number",
      ),
    );
  } catch {
    return {};
  }
}

/** Counts a pick; the least used emojis drop out once the table is full. */
export function withEmojiUse(usage: EmojiUsage, emoji: string): EmojiUsage {
  const counts = { ...usage, [emoji]: (usage[emoji] ?? 0) + 1 };
  const kept = Object.entries(counts)
    .toSorted((a, b) => b[1] - a[1] || (a[0] === emoji ? -1 : b[0] === emoji ? 1 : 0))
    .slice(0, EMOJI_USAGE_LIMIT);
  return Object.fromEntries(kept);
}

export function recordEmojiUse(emoji: string): void {
  try {
    window.localStorage.setItem(
      EMOJI_USAGE_STORAGE_KEY,
      JSON.stringify(withEmojiUse(readEmojiUsage(), emoji)),
    );
  } catch {
    // Ranking is a convenience; a blocked or full storage only loses it.
  }
}
