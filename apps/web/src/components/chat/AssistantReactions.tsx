import { scopeThreadRef } from "@t3tools/client-runtime/environment";
import {
  isAtomCommandInterrupted,
  squashAtomCommandFailure,
  type AtomCommandResult,
} from "@t3tools/client-runtime/state/runtime";
import type { AssistantCitation, AssistantPassage } from "@t3tools/contracts/assistantCitations";
import { AuthOrchestrationOperateScope } from "@t3tools/contracts/auth";
import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import type {
  OrchestrationV2MessageReactionEmoji,
  OrchestrationV2ProjectedTurnItem,
  OrchestrationV2TurnItem,
} from "@t3tools/contracts/orchestrationV2";
import { msg, useGT, useMessages } from "gt-react";
import { PlayIcon, ReplyIcon, ThumbsUpIcon } from "lucide-react";
import { useState } from "react";

import { newMessageId } from "~/lib/utils";
import { appAtomRegistry } from "../../rpc/atomRegistry";
import { useServerConfigs } from "../../state/entities";
import { useEnvironmentScope } from "../../state/session";
import { environmentThreadDetails, threadEnvironment } from "../../state/threads";
import { useOrchestrationCommand } from "../../state/use-orchestration-command";
import { Button } from "../ui/button";
import { toastManager } from "../ui/toast";
import { Tooltip, TooltipPopup, TooltipTrigger } from "../ui/tooltip";
import { citationPassage, passageGoAheadText } from "./AssistantPassageReactions.logic";
import {
  goAheadReplyReference,
  goAheadText,
  reactableReply,
  thumbsUpAction,
  type ReactableReply,
} from "./AssistantReactions.logic";

const GO_AHEAD_LABEL = msg("👍 Go ahead: starts a turn");
const REPLY_LABEL = msg("Reply to this response");

function reportFailure(title: string, result: AtomCommandResult<unknown, unknown>) {
  if (result._tag !== "Failure" || isAtomCommandInterrupted(result)) return;
  const error = squashAtomCommandFailure(result);
  toastManager.add({
    type: "error",
    title,
    ...(error instanceof Error ? { description: error.message } : {}),
  });
}

/** Reactions on the replies of threads in `environmentId`, and "Go ahead". */
export function useReplyReactions(environmentId: EnvironmentId | null) {
  const gt = useGT();
  const serverConfigs = useServerConfigs();
  const capabilities =
    environmentId === null ? undefined : serverConfigs.get(environmentId)?.environment.capabilities;
  const supported = capabilities?.messageReactions === true;
  const canOperate = useEnvironmentScope(environmentId, AuthOrchestrationOperateScope);
  const setReaction = useOrchestrationCommand(threadEnvironment.setMessageReaction, {
    reportFailure: false,
  });
  const startTurn = useOrchestrationCommand(threadEnvironment.startTurn, {
    reportFailure: false,
  });

  const react = async (
    reply: ReactionTarget,
    emoji: OrchestrationV2MessageReactionEmoji,
    reacted: boolean,
    passage?: AssistantPassage,
  ) => {
    if (environmentId === null) return;
    const result = await setReaction({
      environmentId,
      input: {
        threadId: reply.threadId,
        itemId: reply.itemId,
        emoji,
        reacted,
        ...(passage === undefined ? {} : { passage }),
      },
    });
    reportFailure(
      reacted ? gt`Could not react ${{ emoji }}` : gt`Could not remove ${{ emoji }}`,
      result,
    );
  };

  // Sends through the queue like any message, so it starts a turn now or after the running one.
  const sendGoAhead = async (
    reply: ReactionTarget,
    passage: AssistantPassage | undefined,
    messageText: (turnItems: ReadonlyArray<OrchestrationV2TurnItem>) => string,
  ) => {
    if (environmentId === null) return;
    const thread = appAtomRegistry.get(
      environmentThreadDetails.threadAtom(scopeThreadRef(environmentId, reply.threadId)),
    )?.projection;
    if (thread === undefined) return;
    reportFailure(
      gt`Could not react 👍`,
      await setReaction({
        environmentId,
        input: {
          threadId: reply.threadId,
          itemId: reply.itemId,
          emoji: "👍",
          reacted: true,
          goAhead: true,
          ...(passage === undefined ? {} : { passage }),
        },
      }),
    );
    const text = messageText(thread.turnItems);
    reportFailure(
      gt`Could not send Go ahead`,
      await startTurn({
        environmentId,
        input: {
          threadId: reply.threadId,
          message: { messageId: newMessageId(), role: "user", text, attachments: [] },
          runtimeMode: thread.thread.runtimeMode,
          interactionMode: thread.thread.interactionMode,
          dispatchMode: "queue",
        },
      }),
    );
  };

  const goAhead = (reply: ReactableReply) =>
    sendGoAhead(reply, undefined, (turnItems) =>
      goAheadText(
        capabilities?.replyReferences === true && environmentId !== null
          ? goAheadReplyReference(turnItems, scopeThreadRef(environmentId, reply.threadId), reply)
          : null,
      ),
    );

  /** Go ahead with a passage: its citation with the approval, so the agent reads the quote. */
  const goAheadOnPassage = (reply: ReactionTarget, citation: AssistantCitation) =>
    sendGoAhead(reply, citationPassage(citation), () => passageGoAheadText(citation));

  return {
    available: supported && canOperate,
    canReply: capabilities?.replyReferences === true && canOperate,
    react,
    goAhead,
    goAheadOnPassage,
  };
}

type ReactionTarget = Pick<ReactableReply, "threadId" | "itemId">;

/** 👍, Go ahead and Reply with the reply's footer actions, revealed on hover like them. */
export function AssistantReactionActions(props: {
  readonly environmentId: EnvironmentId;
  readonly projectedItem: OrchestrationV2ProjectedTurnItem | undefined;
  readonly reactions: ReadonlyArray<OrchestrationV2MessageReactionEmoji> | undefined;
  /** Puts a reference to this reply in the composer; absent where there is no composer. */
  readonly onReply?: (() => void) | undefined;
}) {
  const m = useMessages();
  const { available, canReply, react, goAhead } = useReplyReactions(props.environmentId);
  const [busy, setBusy] = useState(false);
  const reply = reactableReply(props.projectedItem);
  if (!available || reply === null) return null;
  const thumbsUp = thumbsUpAction(props.reactions, m);
  const run = (action: () => Promise<void>) => {
    setBusy(true);
    void action().finally(() => setBusy(false));
  };

  return (
    <>
      <Tooltip>
        <TooltipTrigger
          render={
            <Button
              type="button"
              size="xs"
              variant="ghost"
              disabled={busy}
              aria-pressed={thumbsUp.reacted}
              aria-label={thumbsUp.label}
              onClick={() => run(() => react(reply, "👍", !thumbsUp.reacted))}
            />
          }
        >
          <ThumbsUpIcon className="size-3" />
        </TooltipTrigger>
        <TooltipPopup side="top">{thumbsUp.label}</TooltipPopup>
      </Tooltip>
      <Tooltip>
        <TooltipTrigger
          render={
            <Button
              type="button"
              size="xs"
              variant="ghost"
              disabled={busy}
              aria-label={m(GO_AHEAD_LABEL)}
              onClick={() => run(() => goAhead(reply))}
            />
          }
        >
          <PlayIcon className="size-3 fill-current text-success" />
        </TooltipTrigger>
        <TooltipPopup side="top">{m(GO_AHEAD_LABEL)}</TooltipPopup>
      </Tooltip>
      {canReply && props.onReply ? (
        <Tooltip>
          <TooltipTrigger
            render={
              <Button
                type="button"
                size="xs"
                variant="ghost"
                aria-label={m(REPLY_LABEL)}
                onClick={props.onReply}
              />
            }
          >
            <ReplyIcon className="size-3" />
          </TooltipTrigger>
          <TooltipPopup side="top">{m(REPLY_LABEL)}</TooltipPopup>
        </Tooltip>
      ) : null}
    </>
  );
}

/** The reply's reactions as chips, visible without hover. Clicking one removes it. */
export function AssistantReactionChips(props: {
  readonly environmentId: EnvironmentId;
  readonly projectedItem: OrchestrationV2ProjectedTurnItem | undefined;
  readonly reactions: ReadonlyArray<OrchestrationV2MessageReactionEmoji> | undefined;
}) {
  if (props.reactions === undefined || props.reactions.length === 0) return null;
  return <ReactionChips {...props} reactions={props.reactions} />;
}

function ReactionChips(props: {
  readonly environmentId: EnvironmentId;
  readonly projectedItem: OrchestrationV2ProjectedTurnItem | undefined;
  readonly reactions: ReadonlyArray<OrchestrationV2MessageReactionEmoji>;
}) {
  const gt = useGT();
  const { available, react } = useReplyReactions(props.environmentId);
  const reply = reactableReply(props.projectedItem);
  const removable = available && reply !== null;

  return props.reactions.map((emoji) => (
    <Tooltip key={emoji}>
      <TooltipTrigger
        render={
          <Button
            type="button"
            size="micro"
            variant="outline"
            disabled={!removable}
            aria-label={gt`Remove ${{ emoji }}`}
            onClick={() => {
              if (reply !== null) void react(reply, emoji, false);
            }}
          />
        }
      >
        {emoji}
      </TooltipTrigger>
      <TooltipPopup side="top">
        {removable ? gt`Remove ${{ emoji }}` : gt`You reacted ${{ emoji }}`}
      </TooltipPopup>
    </Tooltip>
  ));
}
