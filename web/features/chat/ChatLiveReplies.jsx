import Message from "./ChatMessage.jsx";
import "./live-replies.css";

/**
 * The reply the CLI is generating now (`runs`: visibleReplies in reply-stream.js), as
 * live assistant bubbles below the transcript; each gives way to its message once the
 * transcript sync holds all of it. An ended run waits for the transcript without
 * claiming to be written. What the turn does meanwhile (a tool call the model is
 * writing) stands in the status line above the composer (ChatObservability.jsx), not
 * here.
 */
export default function ChatLiveReplies({ runs, session, openFile }) {
  return runs.map((run) => (
    <Message
      key={`stream:${run.runId}`}
      message={{ id: `stream:${run.runId}`, role: "assistant", text: run.text }}
      streaming={!run.ended}
      tool={session.tool}
      sessionId={session.id}
      cwd={session.cwd}
      openFile={openFile}
    />
  ));
}
