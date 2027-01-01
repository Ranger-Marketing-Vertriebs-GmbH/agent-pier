import path from "node:path";
import { TaskControl } from "../features/chat/task-control.js";
import { AnswerControl } from "../features/chat/answer-control.js";
import { TaskReads } from "../features/chat/task-reads.js";
import { TaskStopStore } from "../features/chat/task-stop-store.js";
import { ClaudeModCommands } from "../features/claude-mod/claude-mod-commands.js";
import { claudeAnswer } from "../features/claude-mod/claude-answer-stop.js";
import { claudeTaskDriver } from "../features/claude-mod/claude-task-driver.js";
import { NativeCommands } from "../features/requests/native-commands.js";
import { openCodeTaskDriver } from "../features/chat/opencode-task-driver.js";
import { CodexTaskState } from "../features/chat/codex-task-state.js";
import { codexTaskDriver } from "../features/chat/codex-task-driver.js";

// Claude Code's host aborts a mod's `$.http.fetch` after 30 s (measured on 2.1.325);
// a command poll is answered well before.
const CLAUDE_COMMAND_HOLD_MS = 25000;
const CLAUDE_TOOL = "claude";
const OPENCODE_TOOL = "opencode";
const CODEX_TOOL = "codex";

/**
 * What the chat's task sheet reads and controls, as one shared set: the reads of
 * transcripts and shell output, the stop control and the stops it persisted. The
 * control's overlay is installed on the chat store, so every chat read carries the
 * stop flags and notes. CLI drivers register on `taskControl` by tool id.
 * `claudeCommands` is the bridge mod's command channel (the request broker serves
 * its long-poll); `useChat({ mod, streams, delivery })` hands it the ClaudeModBridge,
 * which routes the mod's results and hello to it, and registers the Claude Code driver.
 * `streams` is ChatStreams and `delivery()` ChatDelivery, both created later.
 * `answerControl` stops the answer itself through the same drivers.
 * `nativeCommands` sends commands over the native request channel (the broker serves
 * it); the OpenCode driver stops subagents through it, the Codex driver subagents
 * and background terminals, which `codexTasks` (the proxy's reports, live only) lists.
 */
export function createTaskServices({ config, sessions, chat, history, chatEvents }) {
  const taskReads = new TaskReads({
    sessions,
    chat,
    history,
    sessionsRoot: path.join(config.dataDir, "native-sessions"),
  });
  const stops = new TaskStopStore({ dataDir: config.dataDir });
  const onChange = (id) => chatEvents.publish(id, "snapshot-changed");
  const taskControl = new TaskControl({
    sessions,
    chat,
    reads: taskReads,
    stops,
    onChange,
  });
  // Created later than these services: see useChat().
  let chatServices = null;
  let requests = null;
  const answerControl = new AnswerControl({
    sessions,
    chat,
    drivers: taskControl.drivers,
    stops,
    listen: (id, send) => chatServices.streams.subscribeReplies(id, send),
    onChange,
  });
  chat.overlay = (session, snapshot) =>
    answerControl.overlay(session, taskControl.overlay(session, snapshot));
  chat.overlayRows = (session, messages) => answerControl.rows(session, messages);
  const claudeCommands = new ClaudeModCommands({
    holdMs: CLAUDE_COMMAND_HOLD_MS,
    onChange: (id) => taskControl.channelChanged(id),
  });
  const useChat = ({ mod, ...services }) => {
    chatServices = services;
    mod.commands = claudeCommands;
    claudeCommands.onTurn = (id, turn) => mod.resume(id, turn);
    const answer = claudeAnswer({
      mod,
      sessions,
      history,
      asked: (id) => requests?.mainAsks(id) === true,
    });
    taskControl.register(
      CLAUDE_TOOL,
      claudeTaskDriver({ commands: claudeCommands, mod, answer }),
    );
  };
  const codexTasks = new CodexTaskState({
    onChange: (id) => taskControl.channelChanged(id),
  });
  const nativeCommands = new NativeCommands({
    onChange: (id) => taskControl.channelChanged(id),
    // What a Codex launch's proxy reports it can stop; its channel's end forgets it.
    onCut: (id, push) => answerControl.cut(id, push),
    onTasks: (id, push) => (push ? codexTasks.report(id, push) : codexTasks.forget(id)),
  });
  taskControl.register(
    OPENCODE_TOOL,
    openCodeTaskDriver({ commands: nativeCommands, state: codexTasks }),
  );
  taskControl.register(
    CODEX_TOOL,
    codexTaskDriver({
      commands: nativeCommands,
      state: codexTasks,
      sessions,
      delivery: () => chatServices.delivery(),
    }),
  );
  // The request broker's options for both command channels it serves.
  const brokerCommands = { modCommands: claudeCommands, commands: nativeCommands };
  return {
    taskReads,
    taskControl,
    answerControl,
    claudeCommands,
    nativeCommands,
    brokerCommands,
    useChat,
    // The broker, once it exists: a stop asks it which question a dialog belongs to.
    useRequests: (broker) => (requests = broker),
  };
}
