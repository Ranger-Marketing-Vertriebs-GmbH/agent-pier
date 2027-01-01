import { foldResultEvents, teamNotes, withTeamNotes } from "./team-notes.js";
import useTranscriptScroll from "./useTranscriptScroll.js";
import {
  emptyHistoryView,
  shownHistory,
  withLive,
  withOlder,
} from "./agent-history-view.js";
import useAgentConversationStream from "./useAgentConversationStream.js";
import AgentChatTop from "./AgentChatTop.jsx";
import AssistantChatActions from "./AssistantChatActions.jsx";
import QuestionCard from "./QuestionCard.jsx";
import useAssistantActions from "./useAssistantActions.js";
import { activityFor } from "./assistant-status.js";
import React, { useCallback, useMemo, useRef, useState } from "react";
import AssistantComposer from "./AssistantComposer.jsx";
import useAgentAttachments from "./useAgentAttachments.js";
import useFileDrop from "../../components/useFileDrop.js";
import { assistantAttachmentsCopy } from "../../lib/i18n/messages/assistant-attachments.js";
import AssistantMessage from "./AssistantMessage.jsx";
import TranscriptItem, { noteEvents } from "./TranscriptItem.jsx";
import { internalTurnText } from "./internal-turn-text.js";
import { groupActivity } from "./activity-groups.js";
import { plainText } from "./plain-text.js";
import useTouchInput from "../chat/useTouchInput.js";
import useSessionViewport from "../sessions/useSessionViewport.js";
import ErrorMessage from "../../components/ErrorMessage.jsx";
import { assistantCopy as copy } from "../../lib/i18n/messages/assistants.js";
import { assistantApi } from "./assistant-api.js";
import useAssistants from "./useAssistants.js";
import { leadMembers } from "./useMemberMention.js";
import { streamInHistory } from "./stream-reply.js";
import { takeBack } from "./queued-message.js";
import { sendRoute } from "./send-route.js";
import useSendingMessage, { SendingMessage } from "./useSendingMessage.jsx";
import useAwaitingConfirmation from "./unconfirmed-turn.js";
import AgentRunState from "./AgentRunState.jsx";
import { resumesWorkFor } from "./runtime-capabilities.js";
import useLongChat from "./useLongChat.js";
import useModelHint, { openOwnerChat } from "./useModelHint.js";
import summariseAction from "./chats/summarise-action.js";
import { memoryStepTurn, stepsOf, useRetry } from "./run-steps.js";
import {
  ArchivedChatBanner,
  ConversationFault,
  ReadOnlyComposer,
} from "./chats/ChatStates.jsx";
import { sameTurn } from "./same-turn.js";
import TalkBar from "../talk/TalkBar.jsx";
import useChatTalk from "./useChatTalk.js";
import useChatPinboard from "./pinboard/useChatPinboard.js";
import { useTakeoverLink } from "./browser/TakeoverLink.jsx";
import ChatPinboardBody, { PinboardTab } from "./pinboard/ChatPinboard.jsx";
import { CardActions, cardActions, closedCards } from "./cards/card-actions.js";
export default function AssistantChat({
  assistant,
  conversationId,
  focusTeamId,
  navigate,
  openNavigation,
  navigationOpen,
  pane = null,
  initialPinboard = null,
}) {
  const {
    drafts,
    connected,
    offline: serviceOffline,
    histories,
    runtime,
    assistants = [],
    members = [],
    teams = [],
    conversations = [],
    activity = {},
    refresh: reloadList,
  } = useAssistants();
  const record = conversations.find((c) => c.id === conversationId);
  // An archived chat is read-only until restored (AGENTPIER-181).
  const archived = Boolean(record?.archivedAt);
  // A user's chat, and every chat of her own agent, is hers: the owner reads it under
  // her opt-in and never writes into it (owner-content-guard.js).
  const userChat =
    typeof record?.userId === "string" || assistant.userAccess?.mode === "own";
  const readOnly = archived || userChat;
  const [teamAllowed, setTeamAllowed] = useState(() =>
    drafts.teamAllowed(conversationId),
  );
  const [text, setText] = useState(() => drafts.get(conversationId));
  // The live window, the rows it pushed out and the older pages (agent-history-view.js).
  // A chat opened again starts from its last window, which stays while offline and
  // lets the feed resume with a diff.
  const [view, setView] = useState(() => {
    const cached = histories?.get(conversationId);
    return cached ? withLive(emptyHistoryView, cached) : emptyHistoryView;
  });
  const history = useMemo(() => shownHistory(view), [view]);
  // The history read failed for want of a connection.
  const [unreachable, setUnreachable] = useState(false);
  const offline = serviceOffline || unreachable;
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  const [files, setFiles] = useState(0);
  const typed = useRef(text);
  typed.current = text;
  const sendingOptions = { conversationId, drafts, setText, setTeamAllowed };
  const { sending, sendAhead } = useSendingMessage(sendingOptions);
  // The submission being queued: one at a time, and a retry of the same content
  // keeps its appendId, so the server adds the text only once.
  const appending = useRef({ busy: false, last: null });
  const touchInput = useTouchInput();
  const attachments = useAgentAttachments(conversationId);
  // The whole panel takes dropped files; the composer stays droppable while the agent
  // works. An archived agent and a read-only chat take none: their composer, which
  // shows the upload and its error, is not there.
  const drop = useFileDrop({
    enabled: !assistant.archivedAt && !readOnly,
    onFiles: attachments.add,
  });
  // The newest reply that was already there on load is history, not news.
  const baseline = useRef(undefined);
  // Keeps the composer above the on-screen keyboard, as the session chat does.
  useSessionViewport(!pane);
  // The feed pushes every change of this chat; actions only await their request.
  const feed = useAgentConversationStream(conversationId, {
    initial: histories?.get(conversationId),
    onLive: (live) => {
      if (baseline.current === undefined)
        baseline.current =
          live.messages.findLast((m) => m.role === "assistant")?.id ?? null;
      setView((current) => withLive(current, live));
      histories?.set(conversationId, live);
    },
    onReachable: (reachable) => setUnreachable(!reachable),
  });
  // The streamed reply so far, with its run: { runId, text } or null.
  const { stream: delta, refresh } = feed;
  const removeShared = useCallback(
    async (file) => {
      await assistantApi.deleteSharedFile(conversationId, file.id);
      await refresh();
    },
    [conversationId, refresh],
  );
  const member = members.find((m) => m.assistantId === assistant.id);
  const memberBusy =
    member && !["completed", "failed", "cancelled"].includes(member.phase);
  const latest = history.requests?.at(-1);
  const active =
    latest?.attempt &&
    !latest.attempt.reviewedAt &&
    !["completed", "failed", "cancelled"].includes(latest.attempt.state);
  // A lost send acknowledgement waits calmly while the run may still show progress.
  const awaiting = useAwaitingConfirmation(
    latest?.attempt,
    `${history.messages.length}:${delta?.text?.length ?? 0}`,
  );
  const uncertain =
    !awaiting && ["uncertain", "interrupted"].includes(latest?.attempt?.state);
  const shownAttempt = awaiting
    ? { ...latest.attempt, state: "unconfirmed" }
    : latest?.attempt;
  // The run summarises its long history before it answers (compactions.js), or the
  // owner had it summarised (useLongChat.js; "memory" while its memory step runs first).
  const ownStep = memoryStepTurn(latest);
  const compacting = ((!uncertain || ownStep) && history.compacting) || false;
  // Every agent's own requests wait in its chat: a permanent member may have a shell.
  // The feed carries them while its socket is connected; else the hook reads them.
  const liveActions = view.live?.actions;
  const pushedActions =
    feed.connection === "connected" && Array.isArray(liveActions) ? liveActions : null;
  const ownActions = useAssistantActions(assistant.id, pushedActions);
  // Send stays pressable while there is something to send (send-route.js): what cannot
  // go out at once is queued on the server, and a delivery still under way says so.
  const canSend = Boolean(
    (text.trim() || files) && !assistant.archivedAt && !readOnly && !offline,
  );
  // A lead's members, for @mentions in its composer and as chips in its messages.
  const mentionMembers = useMemo(
    () => leadMembers(assistant, { assistants, members, conversations }),
    [assistant, assistants, members, conversations],
  );
  const mentions = useMemo(
    () => (mentionMembers.length ? { members: mentionMembers, navigate } : null),
    [mentionMembers, navigate],
  );
  const takeover = useTakeoverLink(assistant, navigate);
  // Mail cards whose outcome the transcript already notes (MailRunNote).
  const notedMail = useMemo(
    () =>
      new Set(
        history.messages.filter((m) => m.event === "mail-run").map((m) => m.actionId),
      ),
    [history.messages],
  );
  const notes = useMemo(
    () => (member ? [] : teamNotes(teams, { assistantId: assistant.id, conversationId })),
    [member, teams, assistant.id, conversationId],
  );
  const transcript = groupActivity(
    foldResultEvents(
      withTeamNotes(history.messages, notes, { complete: !history.nextBefore }),
    ),
  );
  // A team link marks the team's latest shown note.
  const focusedNote =
    focusTeamId && transcript.findLast((i) => i.note?.team.id === focusTeamId)?.note.id;
  const lastReply = history.messages.findLast((m) => m.role === "assistant");
  const announcement =
    lastReply && baseline.current !== undefined && lastReply.id !== baseline.current
      ? plainText(lastReply.text)
      : "";
  const { output, stick, prepended } = useTranscriptScroll({
    conversationId,
    focusTeamId,
    live: view.live,
    messages: history.messages,
    requests: history.requests,
    delta,
    busy,
    notes,
  });
  // One delivery of a message.
  async function deliver(submitted, ids) {
    stick.current = true;
    setBusy(true);
    setError("");
    try {
      const result = await assistantApi.send(
        conversationId,
        ids.length ? { ...submitted, attachments: ids } : submitted,
      );
      // `/new` started a chat (chat-commands.js): it opens once the list knows it.
      const created = result?.created;
      await (created ? reloadList?.() : refresh());
      const view = "agents";
      if (created)
        navigate?.({ view, assistantId: assistant.id, conversationId: created });
      return true;
    } catch (e) {
      setError(e.message);
      return false;
    } finally {
      setBusy(false);
    }
  }
  // The message queued while the agent works, kept by the server for every tab.
  const queued = history.queued || null;
  const available =
    !memberBusy &&
    !assistant.archivedAt &&
    !readOnly &&
    !offline &&
    runtime.availability === "ready";
  // While the agent works, or a queued message still waits, Enter and "Send when
  // done" queue the message, after the waiting one: only Stop stops a turn.
  async function queue(ids) {
    if (assistant.archivedAt || offline || (!text.trim() && !ids.length)) return false;
    const append = appending.current;
    if (append.busy) return (setError(copy.sendUnderway), false);
    setError("");
    const submitted = text;
    const content = JSON.stringify([text, teamAllowed, ids]);
    if (append.last?.content !== content)
      append.last = { content, id: crypto.randomUUID() };
    append.busy = true;
    try {
      await assistantApi.queue(conversationId, {
        text,
        ...(teamAllowed ? { teamAllowed: true } : {}),
        ...(ids.length ? { attachments: ids } : {}),
        appendId: append.last.id,
      });
      append.last = null;
      if (drafts.get(conversationId) === submitted) {
        drafts.clear(conversationId);
        setText("");
        setTeamAllowed(false);
      }
      await refresh();
      return true;
    } catch (e) {
      setError(e.message);
      return false;
    } finally {
      append.busy = false;
    }
  }
  async function send(event, ids = []) {
    event.preventDefault();
    const route = sendRoute({
      content: Boolean(text.trim() || ids.length),
      ...{ busy, active, queued, compacting, offline },
      direct: !memberBusy && runtime.availability === "ready",
    });
    if (route === "queue") return queue(ids);
    if (route === "sending") setError(copy.sendUnderway);
    if (route !== "send" || !canSend) return false;
    return sendAhead(deliver, ids);
  }
  // Edit: the server hands the message back, unless its delivery has begun.
  async function takeBackQueued() {
    setError("");
    try {
      const back = await assistantApi.takeBackQueued(conversationId);
      const value = takeBack(back.text, typed.current);
      setText(value);
      drafts.set(conversationId, value);
      if (back.teamAllowed) {
        setTeamAllowed(true);
        drafts.allowTeam(conversationId, true);
      }
      attachments.restore(back.attachments || []);
    } catch (e) {
      setError(e.message);
    }
    await refresh();
  }
  async function earlier() {
    try {
      const page = await assistantApi.history(conversationId, history.nextBefore);
      const element = output.current;
      if (element) prepended.current = element.scrollHeight - element.scrollTop;
      setView((current) => withOlder(current, page));
    } catch (e) {
      setError(e.message);
    }
  }
  async function stop() {
    try {
      await assistantApi.cancel(latest.attempt.id);
      await refresh();
      return true;
    } catch (e) {
      setError(e.message);
      return false;
    }
  }
  async function recover() {
    setBusy(true);
    try {
      await assistantApi.recover(latest.attempt.id);
      await refresh();
    } catch (e) {
      setError(e.message);
    } finally {
      setBusy(false);
    }
  }
  const retry = useRetry({ active, stop, deliver, setBusy });
  const longChat = useLongChat(assistantApi, conversationId, {
    refresh,
    onError: setError,
  });
  const modelHint = useModelHint(assistantApi, conversationId, assistant.id, {
    refresh,
    onError: setError,
    open: openOwnerChat(navigate, assistant.id, reloadList),
  });
  const summarise = summariseAction({
    shown: !readOnly && !assistant.archivedAt,
    longChat,
    available,
    working: Boolean(active || queued || busy || memberBusy),
    compacting: Boolean(compacting),
    empty: !history.messages.length && !latest,
  });
  const pinboard = useChatPinboard(assistant, initialPinboard, { pane, output, stick });
  // Agent cards: his own chat's work, an archived one's only show (card-actions.js).
  const cards = userChat
    ? null
    : archived
      ? closedCards
      : cardActions(assistantApi, conversationId, {
          canSend: available && !active && !queued && !busy && !compacting,
          deliver: (text) => deliver({ clientRequestId: crypto.randomUUID(), text }, []),
        });
  const talk = useChatTalk({
    conversationId,
    shown: !readOnly && !member && !assistant.archivedAt,
    available,
    turn: {
      active: Boolean(active),
      replyId: lastReply?.id ?? null,
      attemptId: latest?.attempt?.id ?? null,
      attemptState: latest?.attempt?.state ?? null,
    },
    deliver: (spoken) =>
      deliver({ clientRequestId: crypto.randomUUID(), text: spoken }, []),
  });
  return (
    <section
      className={`assistant-detail assistant-chat${pane ? " in-pane" : ""}${pinboard.fullScreen ? " pinboard-reading" : ""}`}
    >
      <AgentChatTop
        assistant={assistant}
        conversationId={conversationId}
        navigate={navigate}
        openNavigation={openNavigation}
        navigationOpen={navigationOpen}
        pane={pane}
        attempt={active ? shownAttempt : null}
        member={member}
        compacting={compacting}
        disconnected={!connected || offline}
        history={history}
        onStopped={refresh}
        talk={talk}
        available={available}
        summarise={summarise}
        longChat={longChat}
        strips={{ entry: activityFor(activity, assistant.id), output, stick }}
        pinboard={pinboard}
        usage={!userChat}
      />
      <ChatPinboardBody assistant={assistant} pinboard={pinboard} navigate={navigate}>
        <div
          className="assistant-chat-panel"
          {...drop}
          data-drop-hint={assistantAttachmentsCopy.drop}
        >
          <ErrorMessage error={error || feed.error} />
          {(!connected || offline) && (
            <p role="status" className="assistant-notice">
              {copy.disconnected}
            </p>
          )}
          {archived && !userChat && (
            <ArchivedChatBanner
              onRestore={async () => {
                await assistantApi.restoreChat(conversationId);
                await reloadList();
              }}
            />
          )}
          <ConversationFault diagnostic={record?.diagnostic} canRestart={!userChat} />
          {history.stale && (
            <p role="status" className="assistant-notice">
              {copy.stale}
            </p>
          )}
          <div className="assistant-transcript" ref={output} hidden={pinboard.tab}>
            <CardActions.Provider value={cards}>
              <div role="log" aria-live="off" aria-label={copy.conversation}>
                {history.nextBefore && (
                  <button className="button secondary" onClick={earlier}>
                    {copy.earlier}
                  </button>
                )}
                {!history.messages.length && !latest && !sending && (
                  <div className="assistant-empty">
                    <h2>{copy.emptyChat}</h2>
                  </div>
                )}
                {transcript.map((item) => (
                  <TranscriptItem
                    key={item.key ?? item.note?.id ?? item.message.id}
                    item={item}
                    assistant={assistant}
                    navigate={navigate}
                    focusedNote={focusedNote}
                    mentions={mentions}
                    removeShared={offline ? null : removeShared}
                    takeover={takeover}
                  />
                ))}
                {active &&
                  latest.internal &&
                  // An internal turn's event line is the newest message but quiet notes.
                  history.messages.findLast((m) => !noteEvents.has(m.event))?.event !==
                    latest.internal && (
                    <p className="assistant-note assistant-event">
                      {internalTurnText(
                        copy,
                        latest.internal,
                        latest.internalOutcome,
                        latest.internalGroup,
                      )}
                    </p>
                  )}
                {active &&
                  !latest.internal &&
                  !history.messages.some((m) => sameTurn(m, latest)) && (
                    <AssistantMessage
                      role="user"
                      name={copy.you}
                      text={latest.text}
                      attachments={latest.attachments}
                      source={latest.source}
                      sender={latest.sender}
                      timestamp={Date.parse(latest.createdAt) || 0}
                      forwarded={latest.forwarded === true}
                      mentions={mentions}
                    />
                  )}
                <SendingMessage sending={sending} history={history} mentions={mentions} />
                {delta?.text && !streamInHistory(delta, history) && (
                  <AssistantMessage
                    role="assistant"
                    name={assistant.name}
                    text={delta.text}
                    streaming={Boolean(active)}
                    takeover={takeover}
                  />
                )}
                <AgentRunState
                  attempt={latest?.attempt}
                  shownAttempt={shownAttempt}
                  active={Boolean(active)}
                  uncertain={uncertain}
                  compacting={compacting}
                  compactOutcome={history.compactOutcome}
                  memoryNotSaved={history.memoryNotSaved}
                  steps={stepsOf(feed.steps, latest?.attempt)}
                  longChat={history.longChat}
                  longChatActions={available ? longChat : null}
                  modelHint={history.modelHint}
                  modelHintActions={available ? modelHint : null}
                  busy={busy}
                  onStop={readOnly ? null : stop}
                  onRetry={available && !queued && !ownStep ? retry : null}
                  awaiting={awaiting}
                  explainUncertain
                  onRecover={recover}
                  resumesWork={resumesWorkFor(assistant, runtime)}
                />
              </div>
            </CardActions.Provider>
            <AssistantChatActions
              assistant={assistant}
              member={member}
              conversationId={conversationId}
              latest={latest}
              available={available && !history.queued}
              busy={busy}
              onSend={(message) =>
                deliver({ clientRequestId: crypto.randomUUID(), text: message }, [])
              }
              navigate={navigate}
              pushedActions={pushedActions}
              ownActions={ownActions}
              notedMail={notedMail}
            />
            {(view.live?.questions || []).map((question) => (
              <QuestionCard
                key={question.id}
                conversationId={conversationId}
                question={question}
              />
            ))}
          </div>
          <PinboardTab assistant={assistant} pinboard={pinboard} navigate={navigate} />
          <div
            className="assistant-announcer"
            role="status"
            aria-live="polite"
            aria-atomic="true"
          >
            {announcement}
          </div>
          <TalkBar talk={talk.talk} />
          {readOnly ? (
            <ReadOnlyComposer userChat={userChat} />
          ) : (
            <AssistantComposer
              assistant={assistant}
              conversationId={conversationId}
              drafts={drafts}
              attachments={attachments}
              text={text}
              setText={setText}
              teamAllowed={teamAllowed}
              setTeamAllowed={setTeamAllowed}
              canSend={canSend}
              busy={busy}
              active={Boolean(active)}
              touchInput={touchInput}
              onSubmit={send}
              queued={queued}
              suggestion={compacting ? null : feed.suggestion}
              available={available}
              onTakeBack={takeBackQueued}
              onFiles={setFiles}
              onStop={stop}
              output={output}
              stick={stick}
              scroll={scroll}
              mentionMembers={mentionMembers}
              // A user's agent never leads a team (user-agent-lock.js), also for the owner.
              team={!assistant.userAccess}
            />
          )}
        </div>
      </ChatPinboardBody>
    </section>
  );
}
