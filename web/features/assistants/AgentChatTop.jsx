import React from "react";
import { usePageAction } from "../../app/page-action.js";
import Icon from "../../components/Icon.jsx";
import useMobileLayout from "../../lib/useMobileLayout.js";
import { usePane } from "../../lib/pane-context.js";
import { agentPinboardCopy } from "../../lib/i18n/messages/agent-pinboard.js";
import TalkButton from "../talk/TalkButton.jsx";
import AgentEventsButton from "./AgentEventsButton.jsx";
import AssistantHeader, { BrowserEntryLink } from "./AssistantHeader.jsx";
import ChatStrips from "./ChatStrips.jsx";
import ChatSwitchRow from "./ChatSwitchRow.jsx";
import SummariseConfirm from "./SummariseConfirm.jsx";
import WorkGoalButton from "./WorkGoalButton.jsx";
import ChatUsageButton from "./usage/ChatUsageButton.jsx";
import OwnerChatSelector from "./chats/OwnerChatSelector.jsx";
import useOwnerChats from "./chats/useOwnerChats.js";
import "./agent-chat-top.css";

/**
 * Everything above an owner's agent chat transcript: one header row (the chat's title
 * under the agent's name, which opens the Chats sheet, the work goal and the events as
 * icons, with the chat's token usage beside them) and, in split-view panes, one row
 * with the Chat | Pinboard switch and Chats (a team member's chat has no row: a header
 * pin icon toggles its pinboard). On phones the header keeps the agent's name, the
 * chat's title and Settings, and the row under it holds the switch and every action:
 * work goal, events, usage, Talk and Browser; the title opens the Chats sheet, so the
 * row has no Chats there (a member's chat stays as it is, its few icons fit). Wider, the
 * header carries Pinboard itself; the pinboard docks beside the chat. New chat, Summarize this chat and Archived chats live in the Chats sheet (and ⌘K). Then the
 * chat's strips.
 * `usage`: whether the chat shows its usage (the owner's own chats; ChatUsageButton).
 * `pinboard` is useChatPinboard's result; `talk` is `{ shown, talk, status }`;
 * `summarise` is summariseAction's result; `strips` ChatStrips' `entry`, `output`
 * and `stick`.
 */
export default function AgentChatTop({
  assistant,
  conversationId,
  navigate,
  openNavigation,
  navigationOpen,
  pane,
  attempt,
  member,
  compacting,
  history,
  onStopped,
  talk,
  available,
  summarise,
  longChat,
  strips,
  pinboard,
  usage = false,
  disconnected = false,
}) {
  const phone = useMobileLayout();
  const compact = phone || Boolean(pane);
  const owner = useOwnerChats(assistant, conversationId, navigate);
  // A team member has one chat; a user's own agent's chats are hers to start.
  const chatList = !assistant.teamMemberId;
  const newChat = chatList && assistant.userAccess?.mode !== "own";
  const shownSummarise = chatList ? summarise : null;
  // ⌘K takes these from the compact header too (search-entries.js); in a split view
  // only the focused pane offers them.
  const focused = usePane()?.focused !== false;
  usePageAction("chat-new", owner.create, focused && newChat && !assistant.archivedAt);
  usePageAction(
    "chat-summarise",
    () => shownSummarise?.run(),
    focused && Boolean(shownSummarise) && !shownSummarise.reason,
  );
  // ⌘K "Archived chats" opens the Chats sheet at its archived list.
  usePageAction(
    "chat-archived",
    () => {
      owner.chats.setShowArchived(true);
      owner.setOpen(true);
    },
    focused && chatList,
  );
  const pinLabel = agentPinboardCopy.tabWithCount(pinboard.fresh);
  const actions = (
    <>
      <WorkGoalButton
        goal={history.goal}
        conversationId={conversationId}
        onStopped={onStopped}
      />
      <AgentEventsButton
        assistantId={assistant.id}
        conversationId={conversationId}
        events={history.events}
        navigate={navigate}
      />
      <ChatUsageButton
        assistant={assistant}
        conversationId={conversationId}
        enabled={usage}
      />
      {/* A member's chat has no row under the header: its pinboard is an icon. */}
      {compact && !chatList && pinboard.enabled && (
        <button
          type="button"
          className="assistant-header-icon agent-chat-pin"
          aria-label={pinLabel}
          title={pinLabel}
          aria-pressed={pinboard.open}
          onClick={() => pinboard.setOpen(!pinboard.open)}
        >
          <Icon name="pin" size={18} />
          {pinboard.fresh > 0 && (
            <span className="agent-chat-events-count">{pinboard.fresh}</span>
          )}
        </button>
      )}
      {!compact && pinboard.enabled && (
        <button
          type="button"
          className="button secondary compact agent-chat-top-action"
          aria-expanded={pinboard.open}
          onClick={() => pinboard.setOpen(!pinboard.open)}
        >
          <Icon name="pin" size={14} />
          {pinLabel}
        </button>
      )}
      {talk.shown && (
        <TalkButton
          talk={talk.talk}
          reason={talk.status.reason || (!available && "unknown")}
          loading={!talk.status.status}
        />
      )}
    </>
  );
  // A team member's chat gets no row: it never had the chat selector row.
  // On a phone the row holds the actions, so the header keeps name and title readable.
  const rowActions = phone && chatList;
  const row = rowActions || (compact && chatList && (pinboard.enabled || newChat));
  return (
    <>
      <AssistantHeader
        assistant={assistant}
        variant="conversation"
        navigate={navigate}
        openNavigation={openNavigation}
        navigationOpen={navigationOpen}
        attempt={attempt}
        member={member}
        compacting={compacting}
        disconnected={disconnected}
        pane={pane}
        actions={rowActions ? null : actions}
        browserLink={!rowActions}
        statusExtra={
          chatList && (
            <OwnerChatSelector
              assistant={assistant}
              conversationId={conversationId}
              owner={owner}
              summarise={shownSummarise}
            />
          )
        }
      />
      {row && (
        <ChatSwitchRow
          assistant={assistant}
          tab={pinboard.open ? "pinboard" : "chat"}
          onTab={pinboard.enabled ? (tab) => pinboard.setOpen(tab === "pinboard") : null}
          fresh={pinboard.fresh}
          onChats={() => owner.setOpen(true)}
        >
          {rowActions ? (
            <>
              {actions}
              <BrowserEntryLink assistant={assistant} navigate={navigate} />
            </>
          ) : undefined}
        </ChatSwitchRow>
      )}
      <SummariseConfirm longChat={longChat} />
      <ChatStrips
        entry={strips.entry}
        output={strips.output}
        stick={strips.stick}
        conversationId={conversationId}
        // Devices are the owner's own agents' (server deviceAgent).
        agentId={assistant.userAccess ? null : assistant.id}
        member={member}
        navigate={navigate}
      />
    </>
  );
}
