import { useAtomValue } from "@effect/atom-react";
import {
  ASSISTANT_CITATION_MAX_TEXT_LENGTH,
  MessageId,
  TurnItemId,
  type AssistantCitation,
  type ScopedThreadRef,
} from "@t3tools/contracts";
import { useGT, useMessages } from "gt-react";
import { MessagesSquareIcon, QuoteIcon, Volume2Icon } from "lucide-react";
import {
  type MouseEvent,
  use,
  useEffect,
  useEffectEvent,
  useLayoutEffect,
  useRef,
  useState,
} from "react";
import { createPortal } from "react-dom";
import { resolveShortcutCommand, type ShortcutMatchContext } from "~/keybindings";
import {
  captureAssistantTextSelection,
  type AssistantCitationSourceAnchor,
} from "~/lib/assistantTextSelection";
import { isEditableFocused } from "~/lib/editableFocus";
import {
  isSelectionRectVisible,
  observeSelectionActions,
  resolveSelectionToolbarMaxWidth,
  resolveSelectionToolbarPosition,
  type SelectionPoint,
} from "~/lib/selectionActions";
import { useOwnerWindow } from "~/lib/ownerWindow";
import { primaryServerKeybindingsAtom } from "~/state/server";
import { Button } from "../ui/button";
import { Tooltip, TooltipPopup, TooltipTrigger } from "../ui/tooltip";
import { AssistantSelectionReactions } from "./AssistantPassageReactions";
import { selectionToolbarState } from "./AssistantPassageReactions.logic";
import { useReplyReactions } from "./AssistantReactions";
import { usePortalContainer } from "../ui/portal-container";
import { BackgroundThreadContext, HiddenThreadContext } from "./backgroundThread";

function captureCitation(
  viewport: HTMLElement,
  threadRef: ScopedThreadRef,
  selection: Selection | null,
) {
  const captured = captureAssistantTextSelection(viewport, selection);
  const messageId = captured?.source.dataset.assistantCitationSource;
  if (!captured || !messageId) return null;
  const citation: AssistantCitation = {
    version: 1,
    ...threadRef,
    messageId: MessageId.make(messageId),
    ...captured.selector,
  };
  const sourceAnchor: AssistantCitationSourceAnchor = {
    source: captured.source,
    range: captured.range,
    viewport,
  };
  // Set on a finished reply of the thread itself, the one kind a reaction can go on.
  const reactionItem = captured.source.dataset.assistantReactionItem;
  const reactionItemId = reactionItem ? TurnItemId.make(reactionItem) : null;
  return { citation, sourceAnchor, reactionItemId };
}

/** The assistant text selected in the timeline, if the Cite button could cite it. */
export function selectedAssistantCitation(threadRef: ScopedThreadRef) {
  const selection = window.getSelection();
  const node = selection?.anchorNode;
  const viewport = (node instanceof Element ? node : node?.parentElement)?.closest<HTMLElement>(
    "[data-assistant-citation-viewport]",
  );
  const selected = viewport ? captureCitation(viewport, threadRef, selection) : null;
  return selected && selected.citation.text.length <= ASSISTANT_CITATION_MAX_TEXT_LENGTH
    ? selected
    : null;
}

export function AssistantSelectionToolbar({
  viewport,
  isWorking,
  threadRef,
  onCite,
  getShortcutContext,
  onAskInSideChat,
  readFromHere,
}: {
  viewport: HTMLElement | null;
  isWorking: boolean;
  threadRef: ScopedThreadRef;
  onCite?: (citation: AssistantCitation, sourceAnchor: AssistantCitationSourceAnchor) => boolean;
  getShortcutContext?: ((target?: EventTarget | null) => ShortcutMatchContext) | undefined;
  /** Starts a side chat whose unsent draft cites the selection; false keeps the selection. */
  onAskInSideChat?: (citation: AssistantCitation) => boolean;
  /** Reads a reply aloud from the start of the selection. */
  readFromHere?: {
    readonly canRead: (messageId: MessageId) => boolean;
    readonly read: (messageId: MessageId, node: Node, offset: number) => void;
  };
}) {
  const [selection, setSelection] = useState<{
    citation: AssistantCitation;
    placement: Pick<
      Parameters<typeof resolveSelectionToolbarPosition>[0],
      "bounds" | "selection" | "anchorLeft" | "release"
    >;
    sourceAnchor: AssistantCitationSourceAnchor;
    reactionItemId: TurnItemId | null;
  } | null>(null);
  const toolbarRef = useRef<HTMLDivElement>(null);
  const reactions = useReplyReactions(threadRef.environmentId);
  const citeButtonRef = useRef<HTMLButtonElement>(null);
  const actionsRef = useRef<ReturnType<typeof observeSelectionActions> | null>(null);
  const backgroundThread = use(BackgroundThreadContext);
  const hiddenThread = use(HiddenThreadContext);
  const keybindings = useAtomValue(primaryServerKeybindingsAtom);
  const gt = useGT();
  const view = useOwnerWindow();
  const portalContainer = usePortalContainer();
  const handleKeyDown = useEffectEvent((event: KeyboardEvent) => {
    const toolbar = toolbarRef.current;
    if (!toolbar || event.isComposing || event.defaultPrevented) return;
    const citeButton = citeButtonRef.current;
    if (citeButton && !citeButton.disabled) {
      const context = getShortcutContext?.(event.target) ?? {
        editableFocus: isEditableFocused(event.target),
      };
      if (
        resolveShortcutCommand(event, keybindings, { context }) === "chat.citeSelection" &&
        // Screen readers can select reply text while focus stays in the composer.
        (!context.editableFocus ||
          (viewport !== null && captureAssistantTextSelection(viewport, view.getSelection())))
      ) {
        event.preventDefault();
        event.stopPropagation();
        citeButton.click();
        return;
      }
    }
    if (
      backgroundThread ||
      toolbar.contains(event.target as Node) ||
      event.key !== "Tab" ||
      event.shiftKey ||
      event.altKey ||
      event.ctrlKey ||
      event.metaKey
    ) {
      return;
    }
    const action = toolbar.querySelector<HTMLButtonElement>("button:enabled");
    if (!action) return;
    event.preventDefault();
    event.stopPropagation();
    action.focus({ preventScroll: true });
  });
  const m = useMessages();

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- measures the toolbar DOM node and places it beside the selection before paint; its size follows the actions shown
  useLayoutEffect(() => {
    const toolbar = toolbarRef.current;
    if (!toolbar || !selection) return;
    const viewport = { width: view.innerWidth, height: view.innerHeight };
    // Set before measuring: a narrow timeline wraps the actions, which changes the height, and
    // an earlier position near the right edge would wrap them sooner.
    toolbar.style.left = "0px";
    toolbar.style.maxWidth = `${resolveSelectionToolbarMaxWidth({ bounds: selection.placement.bounds, viewport })}px`;
    const position = resolveSelectionToolbarPosition({
      ...selection.placement,
      release: onCite ? (selection.placement.release ?? null) : null,
      size: { width: toolbar.offsetWidth, height: toolbar.offsetHeight },
      viewport,
    });
    toolbar.style.left = `${position.x}px`;
    toolbar.style.top = `${position.y}px`;
  });

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- the working row can move the selection without a scroll or selectionchange
  useEffect(() => {
    if (!isWorking && toolbarRef.current) actionsRef.current?.selectionChanged();
  }, [isWorking]);

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- subscribes to document selectionchange and keydown to track text selections in the viewport
  useEffect(() => {
    if (!viewport) return;
    const clear = () => setSelection(null);
    const update = (release: SelectionPoint | null) => {
      const captured = captureCitation(viewport, threadRef, view.getSelection());
      if (!captured) {
        clear();
        return;
      }
      const { citation, sourceAnchor, reactionItemId } = captured;
      const { range } = sourceAnchor;
      const rect = range.getBoundingClientRect();
      const viewportRect = viewport.getBoundingClientRect();
      if (!isSelectionRectVisible(rect, [viewportRect])) {
        clear();
        return;
      }
      // A selection can cross blocks with different clipping ancestors.
      const common = range.commonAncestorContainer;
      const walker = view.document.createTreeWalker(common, NodeFilter.SHOW_TEXT);
      let node = common.nodeType === Node.TEXT_NODE ? common : walker.nextNode();
      let visible = false;
      for (; node && !visible; node = walker.nextNode()) {
        if (!range.intersectsNode(node)) continue;
        if (node.parentElement && getComputedStyle(node.parentElement).userSelect === "none")
          continue;
        const fragment = view.document.createRange();
        fragment.selectNodeContents(node);
        if (node === range.startContainer) {
          fragment.setStart(node, range.startOffset);
        }
        if (node === range.endContainer) {
          fragment.setEnd(node, range.endOffset);
        }
        if (!fragment.toString().trim()) continue;
        const lines = Array.from(fragment.getClientRects());
        if (!lines.some((line) => isSelectionRectVisible(line, [viewportRect]))) continue;
        const clips: Pick<DOMRect, "left" | "right" | "top" | "bottom">[] = [viewportRect];
        for (
          let element = node.parentElement;
          element && element !== viewport;
          element = element.parentElement
        ) {
          const style = getComputedStyle(element);
          const clipX = style.overflowX !== "visible";
          const clipY = style.overflowY !== "visible";
          if (!clipX && !clipY) continue;
          const bounds = element.getBoundingClientRect();
          const left = bounds.left + element.clientLeft;
          const top = bounds.top + element.clientTop;
          clips.push({
            left: clipX ? left : -Infinity,
            right: clipX ? left + element.clientWidth : Infinity,
            top: clipY ? top : -Infinity,
            bottom: clipY ? top + element.clientHeight : Infinity,
          });
        }
        visible = lines.some((line) => isSelectionRectVisible(line, clips));
      }
      if (!visible) {
        clear();
        return;
      }
      setSelection({
        sourceAnchor,
        citation,
        reactionItemId,
        placement: {
          bounds: viewportRect,
          selection: rect,
          // The message's own edge, so selections without a release point share one column.
          anchorLeft: sourceAnchor.source.getBoundingClientRect().left,
          release,
        },
      });
    };
    const actions = observeSelectionActions({
      element: viewport,
      getActionElement: () => toolbarRef.current,
      restoreAfterScroll: true,
      immediateMultiClick: true,
      onSelection: update,
      onDismiss: clear,
    });
    actionsRef.current = actions;
    // Cite belongs to whichever visible timeline owns the selection; Tab stays foreground-only.
    if (!hiddenThread) view.document.addEventListener("keydown", handleKeyDown, true);
    view.document.addEventListener("selectionchange", actions.selectionChanged);
    return () => {
      view.document.removeEventListener("keydown", handleKeyDown, true);
      view.document.removeEventListener("selectionchange", actions.selectionChanged);
      actions.dispose();
      actionsRef.current = null;
    };
  }, [hiddenThread, threadRef, view, viewport]);

  if (!selection) return null;
  const { tooLong, reactionItemId } = selectionToolbarState(
    {
      text: selection.citation.text,
      reactionItemId: selection.reactionItemId,
      reactionsAvailable: reactions.available,
    },
    m,
  );
  const dismiss = () => {
    actionsRef.current?.cancel();
    setSelection(null);
  };
  const release = () => {
    view.getSelection()?.removeAllRanges();
    dismiss();
  };
  const cite = (event: MouseEvent<HTMLButtonElement>) => {
    let { sourceAnchor } = selection;
    // Keyboard activation reports detail 0. Keep the editor clear of a tapping finger.
    if (
      event.detail > 0 &&
      !("pointerType" in event.nativeEvent && event.nativeEvent.pointerType === "touch")
    ) {
      const source = sourceAnchor.source.getBoundingClientRect();
      sourceAnchor = {
        ...sourceAnchor,
        clickedAt: { x: event.clientX - source.left, y: event.clientY - source.top },
      };
    }
    if (tooLong || !onCite?.(selection.citation, sourceAnchor)) return false;
    release();
    return true;
  };
  const askInSideChat = () => {
    if (tooLong || !onAskInSideChat?.(selection.citation)) return;
    view.getSelection()?.removeAllRanges();
    dismiss();
  };
  const { messageId } = selection.citation;
  const readable = readFromHere?.canRead(messageId) === true;
  const read = () => {
    const { range } = selection.sourceAnchor;
    readFromHere?.read(messageId, range.startContainer, range.startOffset);
    view.getSelection()?.removeAllRanges();
    dismiss();
  };
  if (!onCite && !onAskInSideChat && !readable && reactionItemId === null) return null;
  return createPortal(
    <div
      ref={toolbarRef}
      role="toolbar"
      aria-label={gt`Selection actions`}
      className="fixed z-50 flex flex-wrap gap-0.5 rounded-lg border border-border bg-popover p-1 text-popover-foreground shadow-lg"
      onPointerDown={(event) => event.preventDefault()}
      onKeyDown={(event) => {
        event.stopPropagation();
        if (event.key === "Escape" && !event.nativeEvent.isComposing) {
          event.preventDefault();
          dismiss();
        }
      }}
    >
      {onCite ? (
        <Button
          ref={citeButtonRef}
          type="button"
          size="sm"
          variant="ghost"
          disabled={tooLong}
          data-assistant-cite-action={hiddenThread ? undefined : tooLong ? "disabled" : "enabled"}
          aria-label={tooLong ? gt`Selection is too long to cite` : gt`Cite selection in composer`}
          onClick={cite}
        >
          <QuoteIcon aria-hidden="true" />
          {tooLong
            ? gt`Shorten selection`
            : gt({ context: "verb, button that quotes the selected text" })`Cite`}
        </Button>
      ) : null}
      {onAskInSideChat ? (
        <Tooltip>
          <TooltipTrigger
            render={
              <Button
                type="button"
                size="icon-sm"
                variant="ghost"
                disabled={tooLong}
                aria-label={gt`Ask in side chat`}
                onClick={askInSideChat}
              />
            }
          >
            <MessagesSquareIcon aria-hidden="true" />
          </TooltipTrigger>
          <TooltipPopup side="top">{gt`Ask in side chat`}</TooltipPopup>
        </Tooltip>
      ) : null}
      {readable ? (
        <Button type="button" size="sm" variant="ghost" onClick={read}>
          <Volume2Icon aria-hidden="true" />
          {gt`Read from here`}
        </Button>
      ) : null}
      {reactionItemId === null ? null : (
        <AssistantSelectionReactions
          reactions={reactions}
          reply={{ threadId: threadRef.threadId, itemId: reactionItemId }}
          citation={selection.citation}
          disabled={tooLong}
          onDone={release}
        />
      )}
    </div>,
    portalContainer ?? document.body,
  );
}
