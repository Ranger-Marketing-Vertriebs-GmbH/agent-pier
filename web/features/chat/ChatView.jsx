import ChatScrollToBottom from "./ChatScrollToBottom.jsx";
import ChatReset from "./ChatReset.jsx";
import { resetPresentation, resetHistory } from "./chat-reset.js";
import useFileDrop from "../../components/useFileDrop.js";
import ChatDeliveryStatus from "./ChatDeliveryStatus.jsx";
import RequestPanel from "../requests/RequestPanel.jsx";
import CodexQuestion from "../requests/CodexQuestion.jsx";
import { requestCopy } from "../../lib/i18n/messages/requests.js";
import ErrorMessage from "../../components/ErrorMessage.jsx";
import { commonCopy } from "../../lib/i18n/messages/common.js";
import { devicesCopy } from "../../lib/i18n/messages/devices.js";
import { serverText } from "../../lib/server-messages.js";
import {
  chatViewCopy as copy,
  chatAttachmentsCopy as attachmentsCopy,
} from "../../lib/i18n/messages/chat.js";
import { providerNames } from "./presentation.js";
import React, { useEffect, useRef, useState } from "react";
import ModelControl from "../models/ModelControl.jsx";
import BackgroundTasksLine from "./BackgroundTasksLine.jsx";
import BackgroundTasksSheet from "./BackgroundTasksSheet.jsx";
import ChatTranscript from "./ChatTranscript.jsx";
import ChatLiveReplies from "./ChatLiveReplies.jsx";
import ConversationPicker from "./ConversationPicker.jsx";
import ChatComposer from "./ChatComposer.jsx";
import ChatLimitBar from "./ChatLimitBar.jsx";
import ChatCliVersionNotice from "./ChatCliVersionNotice.jsx";
import { sessionActivity } from "../sessions/sessionPresentation.js";
import ChatObservability from "./ChatObservability.jsx";
import useChatController from "./useChatController.js";
import { groupTasks, tasksLine } from "./background-tasks.js";
import { transcriptRows, visibleReplies } from "./reply-stream.js";
import useScrollbarWidth from "./useScrollbarWidth.js";
import { usePageAction } from "../../app/page-action.js";
export default function ChatView({
  active,
  session,
  request,
  onConnection,
  openTerminal,
  openFile,
  cliTool,
  updateCli,
  // On a phone the status line sits at the composer and carries the background tasks
  // and the session's devices in use (`deviceStatus`: { asks, open }).
  statusAtComposer = false,
  deviceStatus = null,
}) {
  const {
    data,
    replies,
    liveStatus,
    historyError,
    historyLoading,
    loadOlder,
    restored,
    delivery,
    tasksOpen,
    closeTasks,
    taskTrigger,
    openTasks,
    setPicking,
    output,
    outputHeight,
    scroll,
    stick,
    picking,
    choose,
    loadError,
    error,
    answerStop,
    setModelPending,
    submit,
    sendText,
    questions,
    text,
    setText,
    setSent,
    touchInput,
    sent,
    busy,
    modelPending,
    attachments,
  } = useChatController({
    active,
    session,
    request,
    onConnection,
    openTerminal,
  });
  const requestsAvailable = Boolean(
    session.nativeRequests?.enabled &&
    session.purpose !== "login" &&
    session.tool !== "shell" &&
    !session.pipeline?.headless,
  );
  const [requestState, setRequestState] = useState(null);
  const [modelOpenRequest, setModelOpenRequest] = useState(0);
  const [modelOpenable, setModelOpenable] = useState(false);
  const requestPending =
    requestsAvailable && (requestState?.sessionId !== session.id || requestState.blocked);
  // An open model picker holds sending, not the draft: a file dropped anywhere on
  // the chat, the picker's popover included, still attaches.
  const drop = useFileDrop({
    enabled:
      active &&
      attachments.supported &&
      !attachments.loading &&
      !busy &&
      !attachments.uploading &&
      !delivery.locked,
    onFiles: attachments.add,
  });
  const resetStatus = resetPresentation(
    delivery.reset,
    data,
    session.restartGeneration || 0,
  );
  const liveReplies =
    restored || session.status !== "running" ? [] : visibleReplies(replies, data);
  // An open question shows as a card instead of its text.
  const carded = new Set(questions.cards.map(({ messageId }) => messageId));
  const history = resetHistory(
    delivery.reset,
    transcriptRows(data?.messages || [], liveReplies).filter(({ id }) => !carded.has(id)),
    resetStatus,
  );
  const historyLoader = data?.history?.cursor && (
    <div className="chat-history-loader">
      <button
        type="button"
        disabled={historyLoading || restored}
        onClick={() => void loadOlder()}
      >
        {historyLoading
          ? copy.historyLoading
          : historyError
            ? copy.historyRetry
            : copy.historyOlder}
      </button>
      {historyError && <p role="alert">{copy.historyFailed}</p>}
    </div>
  );
  // History paging waits for live data; once the first frame arrives, a view
  // restored near the top loads older pages without another scroll.
  const wasRestored = useRef(restored);
  useEffect(() => {
    const was = wasRestored.current;
    wasRestored.current = restored;
    const element = output.current;
    if (!was || restored || !active || !element) return;
    // Same condition as the scroll trigger, which only a scrollable view can fire.
    if (
      element.scrollHeight > element.clientHeight &&
      element.scrollTop < 100 &&
      !historyError &&
      resetStatus !== "requested"
    )
      void loadOlder();
  }, [restored, active, output, historyError, resetStatus, loadOlder]);
  useScrollbarWidth(output);
  const subagentsLive =
    session.status === "running" && !restored && !data?.observability?.stale;
  // Subagents and shells; the line counts both, the header lists the agents.
  const grouped = groupTasks(data?.observability || {}, subagentsLive);
  const subagents = [...grouped.running, ...grouped.finished].filter(
    (entry) => entry.kind === "agent",
  );
  const tasks = data?.tasks || [];
  const line = tasksLine({ ...grouped, tasks });
  // A sheet whose content vanished closes for good instead of reopening later.
  const nothingToShow = !line;
  // ⌘K "<session> · Background tasks" (session-action-entries.js) opens the sheet.
  usePageAction(
    `session-tasks:${session.id}`,
    () => openTasks(),
    active && !nothingToShow,
  );
  useEffect(() => {
    if (tasksOpen && nothingToShow) closeTasks();
  }, [tasksOpen, nothingToShow, closeTasks]);
  const tasksButton = (
    <BackgroundTasksLine line={line} onOpen={openTasks} buttonRef={taskTrigger} />
  );
  const status = (
    <ChatObservability
      session={session}
      liveStatus={liveStatus}
      observability={data?.observability}
      // At the composer the tasks line opens the same sheet and counts the agents.
      subagents={statusAtComposer && line ? [] : subagents}
      showSubagents={openTasks}
    >
      {statusAtComposer && tasksButton}
      {statusAtComposer && deviceStatus && (
        <button
          type="button"
          className={`chat-device-status${deviceStatus.asks ? " asks" : ""}`}
          aria-haspopup="dialog"
          onClick={deviceStatus.open}
        >
          {devicesCopy.viewer.strip.label}
        </button>
      )}
    </ChatObservability>
  );
  return (
    <div className="chat-layout">
      {tasksOpen && active && line && (
        <BackgroundTasksSheet
          {...grouped}
          tasks={tasks}
          session={session}
          openFile={openFile}
          close={closeTasks}
        />
      )}
      <section
        className="chat-main"
        aria-label={copy.chatMainAriaLabel}
        {...drop}
        data-drop-hint={attachmentsCopy.dropHint}
      >
        <div className="chat-context">
          <div>
            {data?.providerSessionId && data.manualBindingSupported !== false && (
              <button onClick={() => setPicking((value) => !value)}>
                {copy.changeConversation}
              </button>
            )}
            <button onClick={openTerminal}>
              {requestsAvailable ? copy.terminalFallback : copy.terminalApprovals}
            </button>
          </div>
        </div>
        {!statusAtComposer && status}
        <div
          className="chat-messages"
          ref={output}
          aria-label={commonCopy.chatHistory}
          onScroll={(event) => {
            if (!active) return;
            const element = event.currentTarget;
            // The last position: the previous scroll event or a programmatic follow.
            const previous = scroll.current;
            scroll.current = element.scrollTop;
            // Resizing can emit scroll before ResizeObserver runs. It must not
            // turn off bottom-following as though the user scrolled backwards.
            if (element.clientHeight !== outputHeight.current) return;
            // Following the end of a chat that barely overflows also lands near the
            // top, but must not page by itself: whether it did would depend on when
            // the live data arrived. Near the top and away from the end loads.
            const gap = element.scrollHeight - element.scrollTop - element.clientHeight;
            const atEnd = gap < 2;
            if (
              !atEnd &&
              scroll.current < 100 &&
              !historyError &&
              resetStatus !== "requested"
            )
              void loadOlder();
            // Any step up leaves the bottom, however short: streamed output would
            // otherwise pull a reader back before they got past a threshold. Near
            // the end, only scrolling down (or a follow) resumes following.
            stick.current = atEnd || (gap < 80 && element.scrollTop >= previous);
          }}
        >
          {data?.manualBindingSupported !== false &&
            (data?.availability === "unbound" || picking) && (
              <ConversationPicker
                session={session}
                request={request}
                selected={data?.providerSessionId}
                choose={choose}
                cancel={picking ? () => setPicking(false) : undefined}
              />
            )}
          {data?.notice && <p className="chat-notice">{serverText(data.notice)}</p>}
          <ChatReset key={delivery.reset?.deliveryId || "history"} status={resetStatus}>
            {historyLoader}
            <ChatDeliveryStatus
              position="earlier"
              openFile={openFile}
              openTerminal={openTerminal}
              delivery={delivery}
              messages={data?.messages || []}
              earlier={Boolean(data?.history?.cursor)}
              session={session}
              blocked={
                requestPending ||
                modelPending ||
                session.status !== "running" ||
                session.pipeline?.headless
              }
            />
            <ChatTranscript
              nativeStates={delivery.nativeStates}
              key={`${session.id}:${data?.providerSessionId}:${data?.history?.generation}`}
              messages={history.previous}
              live={session.status === "running" && !data?.observability?.stale}
              subagentsLive={subagentsLive}
              observedSubagents={data?.observability?.subagents}
              tool={session.tool}
              sandboxProfile={session.sandbox?.profile}
              sessionId={session.id}
              cwd={session.cwd}
              openFile={openFile}
            />
          </ChatReset>
          <ChatTranscript
            nativeStates={delivery.nativeStates}
            key={`${session.id}:${data?.providerSessionId}:${data?.history?.generation}`}
            messages={history.current}
            live={session.status === "running" && !data?.observability?.stale}
            subagentsLive={subagentsLive}
            observedSubagents={data?.observability?.subagents}
            tool={session.tool}
            sandboxProfile={session.sandbox?.profile}
            sessionId={session.id}
            cwd={session.cwd}
            openFile={openFile}
          />
          <ChatDeliveryStatus
            openFile={openFile}
            openTerminal={openTerminal}
            delivery={delivery}
            messages={data?.messages || []}
            earlier={Boolean(data?.history?.cursor)}
            session={session}
            blocked={
              requestPending ||
              modelPending ||
              session.status !== "running" ||
              session.pipeline?.headless
            }
          />
          <ChatLiveReplies runs={liveReplies} session={session} openFile={openFile} />
          {data &&
            !resetStatus &&
            !delivery.outbox &&
            !delivery.recent.length &&
            !data.messages.length &&
            data.availability !== "unbound" && (
              <div className="chat-empty">
                <span aria-hidden="true">{"\u2733\uFE0E"}</span>
                <h2>{copy.chatEmptyHeading}</h2>
                <p>
                  {copy.emptyConversationPrefix} {providerNames[session.tool]}
                  {copy.emptyConversationSuffix}
                </p>
              </div>
            )}
          {!data && !loadError && <p className="chat-notice">{copy.chatNotice}</p>}
        </div>
        {loadError && <ErrorMessage error={loadError} />}
        {error && <ErrorMessage error={error} />}
        <div
          className="chat-compose-area"
          data-native-request-pending={requestPending || undefined}
        >
          <ChatScrollToBottom {...{ active, output, stick, scroll }} />
          {statusAtComposer ? status : tasksButton}
          {session.status === "running" &&
            !restored &&
            data?.nativeInput?.providerSessionId === data?.providerSessionId &&
            data?.nativeInput?.warnings?.length > 0 && (
              <div
                className="chat-limit-warnings"
                role="status"
                aria-label={copy.limitWarning}
              >
                <strong>{copy.limitWarning}</strong>
                {data.nativeInput.warnings.map((warning) => (
                  <p key={warning}>{warning}</p>
                ))}
              </div>
            )}
          <ChatCliVersionNotice session={session} tool={cliTool} update={updateCli} />
          {sessionActivity(session).limited && (
            <ChatLimitBar
              detail={session.activity.limit.detail}
              disabled={
                busy ||
                requestPending ||
                modelPending ||
                delivery.locked ||
                session.status !== "running"
              }
              changeModelDisabled={!modelOpenable}
              continueDisabled={
                attachments.uploading || attachments.blocked || delivery.sendHeld
              }
              onChangeModel={() => setModelOpenRequest((count) => count + 1)}
              onContinue={() => void sendText(copy.limitContinuePrompt)}
            />
          )}
          {requestsAvailable && (
            <RequestPanel
              onStateChange={setRequestState}
              session={session}
              active={active}
              openTerminal={openTerminal}
            />
          )}
          {questions.cards.length > 0 && (
            <section className="native-requests" aria-label={requestCopy.codexQuestion}>
              {questions.cards.map((card) => (
                <CodexQuestion
                  // One answered in the terminal leaves the others to start anew.
                  key={card.questions.map(({ id }) => id).join()}
                  questions={card.questions}
                  disabled={questions.disabled}
                  answer={(answers) => void questions.answer(card, answers)}
                />
              ))}
            </section>
          )}
          <div className="chat-composer-shell">
            <ModelControl
              blocked={requestPending || delivery.locked}
              session={session}
              active={active}
              request={request}
              openTerminal={openTerminal}
              onPendingChange={setModelPending}
              openRequest={modelOpenRequest}
              onOpenableChange={setModelOpenable}
            />
            <ChatComposer
              {...{
                // A message sent while a request is open waits on the server
                // and follows the answer; the request stays in the panel above.
                submit,
                requestPending,
                deliveryLocked: delivery.locked,
                sendHeld: delivery.sendHeld,
                session,
                request,
                text,
                setText,
                setSent,
                touchInput,
                sent,
                busy,
                modelPending,
                attachments,
                answerStop,
              }}
            />
          </div>
        </div>
      </section>
    </div>
  );
}
