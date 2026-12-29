import {
  resolveTimelineMinimapPreview,
  type TimelineMinimapItem,
  type TimelineMinimapMark,
} from "./timelineMinimapItems";
import {
  useImperativeHandle,
  useRef,
  useState,
  type ComponentProps,
  type MouseEvent,
  type Ref,
  type SyntheticEvent,
} from "react";
import { createPortal } from "react-dom";
import { T, useGT } from "gt-react";
import { ChevronDownIcon, ChevronUpIcon } from "lucide-react";
import { Button } from "../ui/button";
import {
  resolveTimelineMinimapHeightStyle,
  resolveTimelineMinimapIndexFromPointer,
  resolveTimelineMinimapMarkCapacity,
  resolveTimelineMinimapNavigationInteractive,
  resolveTimelineMinimapTopPercent,
  TIMELINE_MINIMAP_MIN_ITEMS,
} from "./MessagesTimeline.logic";
import { Tooltip, TooltipPopup, TooltipTrigger } from "../ui/tooltip";
import { cn } from "~/lib/utils";
import { observeResize } from "~/lib/observeResize";

// A release outside the window can skip `mouseup`, so the next button-free
// `mousemove` also counts.
function onMouseButtonsReleased(target: HTMLElement, onRelease: () => void): () => void {
  const view = target.ownerDocument.defaultView ?? window;
  const check = (event: globalThis.MouseEvent) => {
    if (event.buttons !== 0) return;
    stop();
    onRelease();
  };
  const stop = () => {
    view.removeEventListener("mouseup", check);
    view.removeEventListener("mousemove", check);
  };
  view.addEventListener("mouseup", check);
  view.addEventListener("mousemove", check);
  return stop;
}

type MinimapControl = "rail" | "previous" | "next";

export function TimelineMinimap({
  ref,
  scrollNode,
  hasPersistentGutter,
  hitStrip: { left: hitStripLeft, width: hitStripWidth },
  items,
  marks,
  stripMap,
  onMarkCapacityChange,
  onSelect,
}: {
  scrollNode: HTMLElement;
  hasPersistentGutter: boolean;
  hitStrip: { left: number; width: number };
  ref: Ref<{
    /** Index into `items`, so previous and next still step one turn inside a group. */
    setCurrentIndex(index: number | null): void;
    setAtEnd(atEnd: boolean): void;
    step(direction: "previous" | "next"): boolean;
  }>;
  items: ReadonlyArray<TimelineMinimapItem>;
  marks: ReadonlyArray<TimelineMinimapMark>;
  stripMap: Map<string, HTMLSpanElement>;
  onMarkCapacityChange: (capacity: number | null) => void;
  onSelect: (item: TimelineMinimapItem) => void;
}) {
  const gt = useGT();
  const [activeIndex, setActiveIndex] = useState<number | null>(null);
  // Owned here, not by the timeline, so scroll and streaming re-render only the minimap.
  const [currentIndex, setCurrentIndex] = useState<number | null>(null);
  const [atEnd, setAtEnd] = useState(false);
  const railRef = (node: HTMLDivElement | null) => {
    if (!node) return;
    return observeResize(node, (entries) => {
      const height = entries.at(-1)?.contentRect.height;
      if (height !== undefined) onMarkCapacityChange(resolveTimelineMinimapMarkCapacity(height));
    });
  };

  const pressedOnStripRef = useRef(false);
  const [passThrough, setPassThrough] = useState(false);
  // The painted layer is not a descendant of the hit targets, so CSS :hover and :focus can't reach it.
  const [hoveredControl, setHoveredControl] = useState<MinimapControl | null>(null);
  const [focus, setFocus] = useState<{ control: MinimapControl; visible: boolean } | null>(null);
  const trackControl = (control: MinimapControl) => {
    const updateFocus = (event: SyntheticEvent<HTMLElement>) =>
      setFocus({
        control,
        visible: event.currentTarget.matches(":focus-visible, :has(:focus-visible)"),
      });
    return {
      onMouseEnter: () => setHoveredControl(control),
      onMouseLeave: () => setHoveredControl(null),
      onFocus: updateFocus,
      // A key press makes a mouse-focused control :focus-visible without another focus event.
      onKeyDown: updateFocus,
      onBlur: () => setFocus(null),
    };
  };

  const resolvedActiveIndex =
    activeIndex !== null && activeIndex < marks.length ? activeIndex : null;
  const activeMark = resolvedActiveIndex === null ? null : (marks[resolvedActiveIndex] ?? null);
  const activePreview = resolveTimelineMinimapPreview(activeMark);
  const navigationInteractive =
    resolveTimelineMinimapNavigationInteractive(hitStripWidth) && !passThrough;
  const activeTopPercent =
    resolvedActiveIndex === null
      ? 0
      : resolveTimelineMinimapTopPercent(resolvedActiveIndex, marks.length);
  const resolvedCurrentIndex =
    currentIndex !== null && currentIndex >= 0 && currentIndex < items.length ? currentIndex : null;
  const previousItem =
    resolvedCurrentIndex === null ? null : (items[resolvedCurrentIndex - 1] ?? null);
  const nextItem =
    resolvedCurrentIndex === null || atEnd ? null : (items[resolvedCurrentIndex + 1] ?? null);
  // A focused button that becomes disabled loses focus without a blur event.
  if (
    (focus?.control === "previous" && previousItem === null) ||
    (focus?.control === "next" && nextItem === null)
  ) {
    setFocus(null);
  }
  useImperativeHandle(ref, () => ({
    setCurrentIndex,
    setAtEnd,
    step: (direction) => {
      const item = direction === "previous" ? previousItem : nextItem;
      if (item) onSelect(item);
      return item !== null;
    },
  }));

  const currentMarkIndex =
    resolvedCurrentIndex === null
      ? null
      : marks.findLastIndex((mark) => mark.firstItemIndex <= resolvedCurrentIndex);

  const resolveActiveIndexFromPointer = (event: MouseEvent<HTMLElement>) => {
    const rect = event.currentTarget.getBoundingClientRect();
    return resolveTimelineMinimapIndexFromPointer({
      itemCount: marks.length,
      railTop: rect.top,
      railHeight: rect.height,
      pointerY: event.clientY,
    });
  };

  const updateActiveIndexFromPointer = (event: MouseEvent<HTMLElement>) => {
    const nextIndex = resolveActiveIndexFromPointer(event);
    setActiveIndex(nextIndex);
  };

  const moveActiveIndex = (delta: number) => {
    setActiveIndex((current) => {
      const base = current ?? currentMarkIndex ?? 0;
      return Math.max(0, Math.min(marks.length - 1, base + delta));
    });
  };

  if (items.length < TIMELINE_MINIMAP_MIN_ITEMS) {
    return null;
  }

  const railControl = trackControl("rail");
  const hitArea = (
    <div
      className={cn(
        "pointer-events-none absolute bottom-0 h-[calc(100cqh+var(--chat-header-height,0px))] w-18",
        // Align to the viewport edge even when the scroller's lane insets differ.
        "left-[calc(50%-50cqw+(var(--chat-lane-inset-end,0px)-var(--chat-lane-inset-start,0px))/2)]",
        !hasPersistentGutter && "hidden [@media(pointer:fine)]:block",
      )}
      data-testid="timeline-minimap"
      data-persistent-gutter={hasPersistentGutter ? "true" : "false"}
    >
      <div className="relative h-full w-full select-none">
        <div
          className={cn(
            "absolute top-1/2 -translate-y-1/2",
            hitStripWidth > 0 && !passThrough ? "pointer-events-auto" : "pointer-events-none",
          )}
          onMouseDown={(event) => {
            if (pressedOnStripRef.current) return;
            pressedOnStripRef.current = true;
            onMouseButtonsReleased(event.currentTarget, () => {
              pressedOnStripRef.current = false;
            });
          }}
          onMouseMove={(event) => {
            if (event.buttons === 0 || pressedOnStripRef.current || passThrough) return;
            setPassThrough(true);
            onMouseButtonsReleased(event.currentTarget, () => setPassThrough(false));
          }}
          style={{
            height: resolveTimelineMinimapHeightStyle(items.length),
            left: hitStripLeft,
            width: hitStripWidth,
          }}
          ref={railRef}
        >
          <TimelineMinimapNavigationButton
            direction="previous"
            disabled={previousItem === null}
            controlProps={trackControl("previous")}
            interactive={navigationInteractive}
            onClick={() => {
              if (previousItem) onSelect(previousItem);
            }}
          />
          <button
            aria-label={
              activePreview?.kind === "group"
                ? gt`Jump to ${{ count: activePreview.turnCount }} turns from: ${{ text: activePreview.firstUserText ?? gt`User message` }}`
                : gt`Jump to message: ${{ text: activePreview?.userText ?? gt`User message` }}`
            }
            className="absolute inset-y-0 left-0 w-full cursor-pointer bg-transparent before:absolute before:inset-x-0 before:-inset-y-1 before:content-[''] focus-visible:outline-none"
            onBlur={() => {
              railControl.onBlur();
              setActiveIndex(null);
            }}
            onClick={(event) => {
              const withoutPointer = event.detail === 0;
              const nextIndex = withoutPointer
                ? (resolvedActiveIndex ?? currentMarkIndex ?? 0)
                : resolveActiveIndexFromPointer(event);
              const selectedItem = nextIndex === null ? null : (marks[nextIndex]?.items[0] ?? null);
              if (selectedItem) {
                onSelect(selectedItem);
              }
              if (!withoutPointer) event.currentTarget.blur();
            }}
            onFocus={(event) => {
              railControl.onFocus(event);
              setActiveIndex((current) => current ?? currentMarkIndex ?? 0);
            }}
            // Capture so Escape dismisses the preview before embedded side-chat bubble listeners.
            onKeyDownCapture={(event) => {
              if (event.key !== "Escape" || activeMark === null || event.defaultPrevented) return;
              if (event.altKey || event.ctrlKey || event.metaKey || event.shiftKey) return;
              event.preventDefault();
              event.stopPropagation();
              setActiveIndex(null);
            }}
            onKeyDown={(event) => {
              if (event.key === "ArrowDown") {
                event.preventDefault();
                moveActiveIndex(1);
              } else if (event.key === "ArrowUp") {
                event.preventDefault();
                moveActiveIndex(-1);
              } else if (event.key === "Home") {
                event.preventDefault();
                setActiveIndex(0);
              } else if (event.key === "End") {
                event.preventDefault();
                setActiveIndex(marks.length - 1);
              }
            }}
            onMouseEnter={railControl.onMouseEnter}
            onMouseLeave={() => {
              railControl.onMouseLeave();
              setActiveIndex(null);
            }}
            onMouseMove={(event) => {
              if (event.buttons !== 0 && !pressedOnStripRef.current) return;
              updateActiveIndexFromPointer(event);
            }}
            onMouseDown={(event) => event.preventDefault()}
            type="button"
          />
          <TimelineMinimapNavigationButton
            direction="next"
            disabled={nextItem === null}
            controlProps={trackControl("next")}
            interactive={navigationInteractive}
            onClick={() => {
              if (nextItem) onSelect(nextItem);
            }}
          />
        </div>
      </div>
    </div>
  );
  return (
    <>
      {createPortal(
        <div
          data-timeline-minimap-portal
          className="pointer-events-none visible sticky bottom-0 z-40 h-0"
        >
          {hitArea}
        </div>,
        scrollNode,
      )}
      {/* Everything visible is painted outside the scroller, or macOS scroll bounce drags it with the messages. */}
      <div
        className={cn(
          "pointer-events-none absolute bottom-0 left-0 top-[calc(-1*var(--chat-header-height,0px))] z-40 select-none",
          !hasPersistentGutter &&
            "hidden transition-opacity duration-150 [@media(pointer:fine)]:block",
          !hasPersistentGutter && hoveredControl === null && focus === null && "opacity-0",
        )}
      >
        <div
          className="absolute top-1/2 -translate-y-1/2"
          style={{
            height: resolveTimelineMinimapHeightStyle(items.length),
            left: hitStripLeft,
          }}
        >
          {focus?.control === "rail" && focus.visible ? (
            <span
              className="absolute inset-y-0 left-0 ring-2 ring-inset ring-ring/70"
              style={{ width: hitStripWidth }}
            />
          ) : null}
          {(["previous", "next"] as const).map((direction) => (
            <TimelineMinimapNavigationIcon
              key={direction}
              direction={direction}
              disabled={(direction === "previous" ? previousItem : nextItem) === null}
              hovered={hoveredControl === direction}
              focused={focus?.control === direction}
              focusVisible={focus?.control === direction && focus.visible}
            />
          ))}
          {marks.map((mark, index) => {
            const top = `${resolveTimelineMinimapTopPercent(index, marks.length)}%`;
            const activeDistance =
              resolvedActiveIndex === null ? null : Math.abs(index - resolvedActiveIndex);
            return (
              // Compositor-friendly on purpose: in-view state and the hover
              // fisheye animate constantly (every scroll tick and streaming
              // update flips a band of strips), so the strip animates only
              // transform and opacity.
              <span
                aria-hidden="true"
                className={cn(
                  "pointer-events-none absolute left-0 w-6 origin-left -translate-y-1/2 rounded-full transition-transform duration-150 after:absolute after:inset-0 after:rounded-full after:bg-foreground/55 after:opacity-0 after:transition-opacity after:duration-150 data-[in-view=true]:after:opacity-100",
                  mark.items.length > 1 ? "h-1" : "h-0.5",
                  activeDistance === 0 ? "bg-muted-foreground/60" : "bg-muted-foreground/25",
                  activeDistance === 0
                    ? "scale-x-100"
                    : activeDistance === 1
                      ? "scale-x-[0.667]"
                      : activeDistance === 2
                        ? "scale-x-[0.417]"
                        : "scale-x-[0.333]",
                )}
                data-in-view="false"
                data-minimap-strip
                key={mark.id}
                ref={(node) => {
                  if (!node) return;
                  stripMap.set(mark.id, node);
                  return () => {
                    if (stripMap.get(mark.id) === node) stripMap.delete(mark.id);
                  };
                }}
                style={{ top }}
              />
            );
          })}
          {activePreview ? (
            // Display-only: it overlaps the message column, and the strip keeps tracking beneath it.
            <span
              className="absolute left-8 w-80 -translate-y-1/2"
              style={{ top: `${activeTopPercent}%` }}
            >
              <span className="dropdown-glass block rounded-xl p-3 text-left text-popover-foreground shadow-xl shadow-black/25">
                {activePreview.kind === "group" ? (
                  <>
                    <span className="block text-muted-foreground text-xs leading-4">
                      {gt`${{ count: activePreview.turnCount }} turns`}
                    </span>
                    <span
                      dir="auto"
                      className="mt-1 block max-w-full truncate text-sm font-medium leading-5"
                    >
                      {activePreview.firstUserText ?? <T>User message</T>}
                    </span>
                    <span
                      dir="auto"
                      className="block max-w-full truncate text-muted-foreground text-sm leading-5"
                    >
                      {gt`to ${{ text: activePreview.lastUserText ?? gt`User message` }}`}
                    </span>
                  </>
                ) : (
                  <span
                    dir="auto"
                    className="block max-w-full truncate text-sm font-medium leading-5"
                  >
                    {activePreview.userText ?? <T>User message</T>}
                  </span>
                )}
                {activePreview.kind === "turn" && activePreview.assistantText ? (
                  <span
                    dir="auto"
                    className="mt-1 line-clamp-3 max-h-[3.75rem] text-muted-foreground text-sm leading-5"
                  >
                    {activePreview.assistantText}
                  </span>
                ) : null}
              </span>
            </span>
          ) : null}
        </div>
      </div>
    </>
  );
}

const NAVIGATION_PLACEMENT = {
  previous: "absolute left-1 z-10 inline-flex -translate-x-1/2 bottom-[calc(100%+6px)]",
  next: "absolute left-1 z-10 inline-flex -translate-x-1/2 top-[calc(100%+6px)]",
};

/** The invisible hit target; `TimelineMinimapNavigationIcon` paints it. */
function TimelineMinimapNavigationButton({
  direction,
  disabled,
  interactive,
  controlProps,
  onClick,
}: {
  direction: "previous" | "next";
  disabled: boolean;
  interactive: boolean;
  controlProps: ComponentProps<"span">;
  onClick: () => void;
}) {
  const gt = useGT();
  const previous = direction === "previous";
  const label = previous ? gt`Previous turn` : gt`Next turn`;

  return (
    <Tooltip>
      <TooltipTrigger
        render={
          <span
            {...controlProps}
            className={cn(
              NAVIGATION_PLACEMENT[direction],
              "opacity-0",
              interactive ? "pointer-events-auto" : "pointer-events-none",
            )}
          />
        }
      >
        <Button
          aria-label={label}
          disabled={disabled}
          onClick={onClick}
          size="icon-micro"
          type="button"
          variant="ghost-muted"
        />
      </TooltipTrigger>
      <TooltipPopup side={previous ? "top" : "bottom"}>{label}</TooltipPopup>
    </Tooltip>
  );
}

function TimelineMinimapNavigationIcon({
  direction,
  disabled,
  hovered,
  focused,
  focusVisible,
}: {
  direction: "previous" | "next";
  disabled: boolean;
  hovered: boolean;
  focused: boolean;
  focusVisible: boolean;
}) {
  const Icon = direction === "previous" ? ChevronUpIcon : ChevronDownIcon;
  return (
    <span
      aria-hidden="true"
      className={cn(
        NAVIGATION_PLACEMENT[direction],
        "rounded-sm transition-opacity duration-150",
        focusVisible && "ring-2 ring-inset ring-ring",
        hovered || focused ? "opacity-100" : "opacity-0",
      )}
      data-minimap-navigation-icon={direction}
    >
      <Button
        aria-disabled={disabled}
        data-pressed={hovered && !disabled ? "" : undefined}
        render={<span />}
        size="icon-micro"
        variant="ghost-muted"
      >
        <Icon className="size-4 text-foreground/90" />
      </Button>
    </span>
  );
}
