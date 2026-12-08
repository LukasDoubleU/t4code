import { describe, expect, it } from "vite-plus/test";
import { type CollisionDetection } from "@dnd-kit/core";
import type { SortingStrategy } from "@dnd-kit/sortable";
import {
  createSidebarCollisionDetection,
  createSidebarSortingStrategy,
  restrictBelowSidebarLabel,
} from "./Sidebar.drag";
import {
  resolveSidebarDropTarget,
  sidebarListItemId,
  sidebarMarkerId,
  type SidebarListItem,
  type SidebarListMarker,
  type SidebarSection,
} from "./Sidebar.logic";

const thread = (key: string, section: SidebarSection): SidebarListItem => ({
  kind: "thread",
  key,
  section,
});
const marker = (marker: SidebarListMarker): SidebarListItem => ({ kind: "marker", marker });
const pinnedHeader = marker("pinned-header");
const divider = marker("pinned-divider");
const settledHeader = marker("settled-header");
const stationary = { x: 0, y: 0, scaleX: 1, scaleY: 1 };

function layout(
  items: readonly SidebarListItem[],
  active: string,
  over: string,
  scale = 1,
  cardHeight = 82,
) {
  let top = 100;
  const rects = items.map((item) => {
    const boundary =
      item.kind === "marker" &&
      (item.marker === "pinned-header" || item.marker === "pinned-divider");
    const height =
      item.kind === "thread"
        ? (item.section === "active" || item.section === "working"
            ? cardHeight
            : item.section === "pinned" || item.section === "topic"
              ? 28
              : 36) * scale
        : boundary
          ? 24 * scale
          : (item.marker.endsWith("placeholder") ? 0 : 32) * scale;
    const rect = { top, height, bottom: top + height, left: 0, right: 260, width: 260 };
    top += height + (boundary || height === 0 ? 0 : 1);
    return rect;
  });
  const activeIndex = items.findIndex((item) => sidebarListItemId(item) === active);
  return {
    activeIndex,
    overIndex: items.findIndex((item) => sidebarListItemId(item) === over),
    activeNodeRect: rects[activeIndex]!,
    rects,
    index: 0,
  } satisfies Parameters<SortingStrategy>[0];
}

function preview(
  input: Parameters<typeof createSidebarSortingStrategy>[0],
  active: string,
  over: string,
  scale = 1,
) {
  const strategy = createSidebarSortingStrategy(input);
  const args = layout(input.items, active, over, scale);
  return new Map(
    input.items.map((item, index) => [sidebarListItemId(item), strategy({ ...args, index })]),
  );
}

describe("sidebar collision detection", () => {
  function collisionArgs(blockedAboveSource = false) {
    const rows = [thread("source", "active"), thread("blocked", "active")];
    const items = [
      pinnedHeader,
      divider,
      ...(blockedAboveSource ? rows.toReversed() : rows),
      settledHeader,
      marker("settled-placeholder"),
    ];
    const { rects, activeIndex, overIndex } = layout(items, "source", "blocked");
    const collisionRect = rects[overIndex]!;
    return {
      active: {
        id: "source",
        data: { current: {} },
        rect: { current: { initial: rects[activeIndex]!, translated: collisionRect } },
      },
      collisionRect,
      droppableRects: new Map(items.map((item, index) => [sidebarListItemId(item), rects[index]!])),
      droppableContainers: items.map((item, index) => ({
        id: sidebarListItemId(item),
        key: sidebarListItemId(item),
        disabled: false,
        data: { current: {} },
        node: { current: null },
        rect: { current: rects[index]! },
      })),
      pointerCoordinates: null,
    } satisfies Parameters<CollisionDetection>[0];
  }

  it.each([
    { sourceSection: "active", pins: 0 },
    { sourceSection: "active", pins: 1 },
    { sourceSection: "pinned", pins: 1 },
    { sourceSection: "settled", pins: 1 },
  ] as const)(
    "switches on crossing the divider row from $sourceSection with $pins pins",
    ({ sourceSection, pins }) => {
      const items = [
        pinnedHeader,
        ...(pins ? [thread("p", "pinned")] : []),
        ...(sourceSection === "pinned" ? [thread("source", "pinned")] : []),
        divider,
        thread("a", "active"),
        ...(sourceSection === "active" ? [thread("source", "active")] : []),
        settledHeader,
        ...(sourceSection === "settled" ? [thread("source", "settled")] : []),
      ];
      const { rects, activeIndex } = layout(items, "source", "a");
      const sourceRect = rects[activeIndex]!;
      let boundaryTop = 300;
      const boundaryNode = {
        querySelector: () => ({
          getBoundingClientRect: () => ({
            top: boundaryTop,
            bottom: boundaryTop + 16,
            left: 0,
            right: 260,
          }),
        }),
      } as unknown as HTMLElement;
      const detector = createSidebarCollisionDetection(() => true, {
        items,
        activationY: sourceSection === "pinned" ? 200 : 600,
      });
      const at = (center: number) => {
        const collisionRect = {
          ...sourceRect,
          top: center - sourceRect.height / 2,
          bottom: center + sourceRect.height / 2,
        };
        const args = {
          ...collisionArgs(),
          active: {
            id: "source",
            data: { current: {} },
            rect: { current: { initial: sourceRect, translated: collisionRect } },
          },
          collisionRect,
          pointerCoordinates: { x: 130, y: center },
          droppableRects: new Map(
            items.map((item, index) => [sidebarListItemId(item), rects[index]!]),
          ),
          droppableContainers: items.map((item, index) => ({
            id: sidebarListItemId(item),
            key: sidebarListItemId(item),
            disabled: false,
            data: { current: {} },
            node: {
              current:
                item === divider
                  ? boundaryNode
                  : item === settledHeader
                    ? ({ getBoundingClientRect: () => ({ top: 600 }) } as unknown as HTMLElement)
                    : null,
            },
            rect: { current: rects[index]! },
          })),
        };
        const over = detector(args)[0];
        return over ? resolveSidebarDropTarget(items, "source", String(over.id))?.section : null;
      };
      expect(at(330)).toBe("active");
      expect(at(317)).toBe("active");
      expect(at(316)).toBe("pinned");
      boundaryTop = 400;
      expect(at(316)).toBe("pinned");
      expect(at(399)).toBe("pinned");
      expect(at(400)).toBe("active");
      boundaryTop = 300;
      expect(at(400)).toBe("active");
      expect(at(317)).toBe("active");
      // Autoscroll carries the divider past a stationary pointer.
      for (const rect of rects) rect.top += 10;
      boundaryTop += 10;
      expect(at(317)).toBe("pinned");
    },
  );
});

describe("sidebar drag projection", () => {
  it.each([["a2", "a1"]])(
    "restores every row and marker when dragging %s out after hovering %s",
    (active, over) => {
      const items = [
        pinnedHeader,
        thread("p", "pinned"),
        divider,
        marker("active-placeholder"),
        thread("a1", "active"),
        thread("a2", "active"),
        marker("snoozed-header"),
        thread("z", "snoozed"),
        settledHeader,
        marker("settled-placeholder"),
        thread("s", "settled"),
      ];
      const input = {
        items,
        settledOrder: ["z", "s"],
        settledExpanded: true,
        snoozedThreadCount: 1,
      };
      const reordered = preview(input, active, over);
      expect([...reordered.values()].some((transform) => transform?.y !== 0)).toBe(true);

      const restored = preview({ ...input, enabled: false }, active, over);
      for (const transform of restored.values()) expect(transform).toEqual(stationary);

      expect(preview({ ...input, enabled: true }, active, over)).toEqual(reordered);
    },
  );

  const pinned = [
    pinnedHeader,
    thread("p1", "pinned"),
    thread("p2", "pinned"),
    divider,
    thread("a1", "active"),
    settledHeader,
    thread("s1", "settled"),
  ];

  it("moves an expert's topics with it, and hides them when it leaves the Experts", () => {
    const items = [
      pinnedHeader,
      thread("p1", "pinned"),
      thread("t1", "topic"),
      thread("p2", "pinned"),
      divider,
      thread("a1", "active"),
      settledHeader,
    ];
    const input = { items, settledOrder: [], settledExpanded: true };
    const below = preview(input, "p1", "p2");
    expect(below.get("p2")).toEqual({ ...stationary, y: -58 });
    expect(below.get("t1")).toEqual({ ...stationary, y: 29 });
    expect(preview(input, "p1", "a1").get("t1")).toEqual({ ...stationary, scaleY: 0 });
  });

  it("moves a sub-thread with its row into another section", () => {
    const items = [
      pinnedHeader,
      thread("p1", "pinned"),
      divider,
      thread("a1", "active"),
      thread("c1", "subthread"),
      thread("a2", "active"),
      settledHeader,
    ];
    const moved = preview({ items, settledOrder: [], settledExpanded: true }, "a1", "p1");
    // a1 takes p1's place as a 28px expert row, and c1 stays right under it, above p1.
    expect(moved.get("c1")).toEqual({ ...stationary, y: 124 + 28 + 1 - 260 });
    expect(moved.get("p1")).toEqual({ ...stationary, y: 153 + 36 + 1 - 124 });
  });

  it("keeps the pinned header above the gap when a lower pin moves to the top", () => {
    const result = preview(
      { items: pinned, settledOrder: [], settledExpanded: true },
      "p2",
      sidebarMarkerId("pinned-header"),
    );
    expect(result.get(sidebarMarkerId("pinned-header"))).toEqual(stationary);
    expect(result.get("p1")).toEqual({ ...stationary, y: 29 });
    expect(result.get(sidebarMarkerId("pinned-divider"))).toEqual(stationary);
    expect(result.get("a1")).toEqual(stationary);
  });

  // The 28px expert row leaves its slot and lands as an 82px card, so what follows it moves 54.
  it.each([
    [sidebarMarkerId("pinned-divider"), 54, 54],
    ["a1", -29, 54],
    ["a2", -29, -29],
  ] as const)(
    "opens the active pointer slot over %s without adding an empty pinned row",
    (over, a1Offset, a2Offset) => {
      const items = [
        pinnedHeader,
        thread("p", "pinned"),
        divider,
        thread("a1", "active"),
        thread("a2", "active"),
        settledHeader,
        thread("s", "settled"),
      ];
      const result = preview({ items, settledOrder: [], settledExpanded: true }, "p", over);
      expect(result.get(sidebarMarkerId("pinned-header"))).toEqual(stationary);
      expect(result.get(sidebarMarkerId("pinned-divider"))?.y).toBe(-29);
      expect(result.get("a1")?.y).toBe(a1Offset);
      expect(result.get("a2")?.y).toBe(a2Offset);
      expect(result.get(sidebarMarkerId("settled-header"))?.y).toBe(54);
    },
  );

  // No card is measured here, so the arriving card takes the default 70; the placeholder took no space.
  it.each([
    ["p", -29, 42],
    ["s", 0, 71],
  ] as const)(
    "replaces the empty Active target when %s enters",
    (active, dividerOffset, settledOffset) => {
      const items = [
        pinnedHeader,
        thread("p", "pinned"),
        divider,
        marker("active-placeholder"),
        settledHeader,
        thread("s", "settled"),
      ];
      const result = preview(
        { items, settledOrder: [], settledExpanded: true },
        active,
        sidebarMarkerId("active-placeholder"),
      );
      expect(result.get(sidebarMarkerId("active-placeholder"))?.scaleY).toBe(0);
      expect(result.get(sidebarMarkerId("pinned-divider"))?.y).toBe(dividerOffset);
      expect(result.get(sidebarMarkerId("settled-header"))?.y).toBe(settledOffset);
    },
  );

  it("uses the canonical settled rank and the destination's slim height", () => {
    const items = [
      pinnedHeader,
      thread("p", "pinned"),
      divider,
      thread("a", "active"),
      settledHeader,
      thread("s1", "settled"),
      thread("s2", "settled"),
    ];
    const result = preview(
      { items, settledOrder: ["s1", "a", "s2"], settledExpanded: true },
      "a",
      "s2",
    );
    expect(result.get(sidebarMarkerId("settled-header"))?.y).toBe(-46);
    expect(result.get("s1")?.y).toBe(-46);
    expect(result.get("s2")?.y).toBe(-9);
  });

  it.each([["a1", 83]] as const)(
    "reserves a full card at the pointer slot over %s when a slim row enters Active",
    (over, firstOffset) => {
      const items = [
        pinnedHeader,
        thread("p", "pinned"),
        divider,
        thread("a1", "active"),
        thread("a2", "active"),
        settledHeader,
        thread("s", "settled"),
      ];
      const result = preview({ items, settledOrder: [], settledExpanded: true }, "s", over);
      expect(result.get("a1")?.y).toBe(firstOffset);
      expect(result.get("a2")?.y).toBe(83);
      expect(result.get(sidebarMarkerId("settled-header"))?.y).toBe(83);
    },
  );

  describe("Background shelf", () => {
    const backgroundHeader = sidebarMarkerId("background-header");
    const open = [
      pinnedHeader,
      divider,
      thread("a1", "active"),
      thread("a2", "active"),
      marker("background-header"),
      thread("b1", "background"),
      thread("b2", "background"),
      settledHeader,
      marker("settled-placeholder"),
    ];

    it("previews an active row dropped into it at its place in the sort", () => {
      const result = preview(
        {
          items: open,
          settledOrder: [],
          settledExpanded: false,
          backgroundOrder: ["b1", "a1", "b2"],
          backgroundExpanded: true,
          backgroundThreadCount: 2,
        },
        "a1",
        "b2",
      );
      expect(result.get(backgroundHeader)?.y).toBe(-83);
      expect(result.get("b1")?.y).toBe(-83);
      // The dropped row takes a slim slot between b1 and b2.
      expect(result.get("b2")?.y).toBe(-46);
    });

    it("hides the arriving row while collapsed, as the Settled shelf does", () => {
      const collapsed = open.filter(
        (item) => item.kind !== "thread" || item.section !== "background",
      );
      const input = {
        items: collapsed,
        settledOrder: [],
        settledExpanded: false,
        backgroundOrder: ["a1"],
        backgroundThreadCount: 2,
      };
      expect(
        preview({ ...input, backgroundExpanded: false }, "a1", backgroundHeader).get(
          sidebarMarkerId("settled-header"),
        )?.y,
      ).toBe(-83);
      expect(
        preview({ ...input, backgroundExpanded: true }, "a1", backgroundHeader).get(
          sidebarMarkerId("settled-header"),
        )?.y,
      ).toBe(-46);
    });

    it("removes its header when the last row leaves, and keeps it for hidden rows", () => {
      const items = [
        pinnedHeader,
        divider,
        thread("a", "active"),
        marker("background-header"),
        thread("b", "background"),
        settledHeader,
        marker("settled-placeholder"),
      ];
      const input = { items, settledOrder: [], settledExpanded: false, backgroundExpanded: false };
      expect(
        preview({ ...input, backgroundThreadCount: 1 }, "b", "a").get(backgroundHeader)?.scaleY,
      ).toBe(0);
      expect(
        preview({ ...input, backgroundThreadCount: 3 }, "b", "a").get(backgroundHeader)?.scaleY,
      ).toBe(1);
    });
  });

  describe("a collapsed Experts section", () => {
    const items = [
      pinnedHeader,
      divider,
      thread("a1", "active"),
      thread("a2", "active"),
      settledHeader,
      marker("settled-placeholder"),
    ];
    const input = { items, settledOrder: [], settledExpanded: false, pinnedExpanded: false };

    it("hides a row dropped onto its header, as the collapsed shelves do", () => {
      const result = preview(input, "a2", sidebarMarkerId("pinned-header"));
      expect(result.get(sidebarMarkerId("pinned-divider"))?.y).toBe(0);
      expect(result.get("a1")).toEqual(stationary);
    });

    it("keeps the open thread visible when it arrives", () => {
      const result = preview(
        { ...input, routeThreadKey: "a2" },
        "a2",
        sidebarMarkerId("pinned-header"),
      );
      expect(result.get(sidebarMarkerId("pinned-divider"))?.y).toBe(29);
    });

    it("takes the header's measured height and gap instead of a boundary's", () => {
      const strategy = createSidebarSortingStrategy(input);
      const args = layout(items, "a2", "a1");
      // With pins the header is a 32px row followed by the list's gap, not a 24px boundary.
      const rects = args.rects.map((rect, index) =>
        index === 0
          ? { ...rect, height: 32, bottom: rect.top + 32 }
          : { ...rect, top: rect.top + 9, bottom: rect.bottom + 9 },
      );
      expect(strategy({ ...args, rects, index: 1 })?.y).toBe(0);
      expect(strategy({ ...args, rects, index: 2 })?.y).toBe(83);
    });
  });

  it("previews a time-ordered inbox drop at its time slot, above the Working shelf", () => {
    const items = [
      pinnedHeader,
      thread("p", "pinned"),
      divider,
      thread("a1", "active"),
      thread("a2", "active"),
      marker("working-header"),
      thread("w", "working"),
      settledHeader,
      marker("settled-placeholder"),
    ];
    const input = { items, settledOrder: [], settledExpanded: false };
    // The expert leaves 29 and lands as an 83 card slot.
    expect(preview(input, "p", "a1").get("a2")?.y).toBe(54);
    const byTime = preview({ ...input, activeOrder: ["a1", "a2", "p"] }, "p", "a1");
    expect(byTime.get("a2")?.y).toBe(-29);
    expect(byTime.get(sidebarMarkerId("working-header"))).toEqual({ ...stationary, y: 54 });
    expect(byTime.get("w")).toEqual({ ...stationary, y: 54 });
  });

  it("updates the projection when the target or measured geometry changes", () => {
    const strategy = createSidebarSortingStrategy({
      items: pinned,
      settledOrder: [],
      settledExpanded: true,
    });
    const args = layout(pinned, "p1", "p1");
    expect(strategy({ ...args, index: 2 })?.y).toBe(0);
    expect(strategy({ ...args, index: 2, overIndex: 4 })?.y).toBe(-29);
    const smaller = layout(pinned, "p1", "a1", 0.75);
    expect(strategy({ ...smaller, index: 2 })?.y).toBe(-22);
  });
});

describe("lifted card clearance", () => {
  const rect = (top: number, height: number) => ({
    top,
    bottom: top + height,
    height,
    left: 0,
    right: 260,
    width: 260,
  });
  const apply = (cardTop: number, cardHeight: number, y: number, listTop = 136, offset = 32) =>
    restrictBelowSidebarLabel(
      {
        transform: { ...stationary, y },
        containerNodeRect: rect(listTop, 500),
        draggingNodeRect: rect(cardTop, cardHeight),
        activatorEvent: null,
        active: null,
        activeNodeRect: null,
        over: null,
        overlayNodeRect: null,
        scrollableAncestors: [],
        scrollableAncestorRects: [],
        windowRect: null,
      },
      offset,
    );

  // regression: #10453 the label clamp must not swallow drags that are already below it
  it("preserves pointer movement below the label", () => {
    expect(apply(511, 36, -200).y).toBe(-200);
  });
});
