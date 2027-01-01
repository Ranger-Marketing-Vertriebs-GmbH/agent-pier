// OpenCode's messages as chat rows. A row's id comes from its message, so the same
// message gives the same rows on every page, over the server and from the database.
import { list, object } from "./observability-values.js";
import {
  join,
  show,
  stamp,
  string,
  taskList,
  text as textOf,
  toolStatus,
  withImages,
} from "./history-parsers.js";
import { openCodeErrorMessage } from "./opencode-error-message.js";
import { shellOutput } from "./shell-output.js";
import { stoppedRow } from "./stopped-row.js";
import { toolFileChanges } from "./tool-file-changes.js";
import { attachmentPlaceholders } from "./tool-images.js";

/** What the owner sent; a file the text does not mention is named below it. */
function userRow(message) {
  const files = list(message.files)
    .filter((file) => string(file?.name) && !file.mention)
    .map((file) => `[${file.name}]`);
  const text = join(string(message.text), files.join("\n"));
  return text
    ? [{ id: message.id, role: "user", text, ...stamp(message.time?.created) }]
    : [];
}

function toolRow(message, part) {
  const state = object(part.state);
  const status = toolStatus(state.status);
  const images = [];
  const failure = object(state.error);
  return withImages(
    {
      id: `${message.id}:tool:${string(part.id)}`,
      role: "tool",
      toolName: string(part.name) || "Tool",
      ...toolFileChanges(
        part.name,
        state.input,
        status === "completed" ? state.metadata : {},
      ),
      text: join(
        show(state.input, images),
        textOf(state.content),
        attachmentPlaceholders(state.content, images),
        string(failure.message) || string(failure.type),
      ),
      status,
      ...stamp(message.time?.created),
    },
    images,
    state.input,
  );
}

/** The command as typed (`! cmd`) and its output, like the other CLIs' shell mode. */
function shellRows(message) {
  const command = string(message.command).trim();
  if (!command) return [];
  const { content, omitted } = shellOutput({
    output: string(object(message.output).output),
  });
  const running = message.status === "running";
  const ok = message.status === "exited" && message.exit === 0;
  const at = stamp(message.time?.created);
  return [
    { id: `${message.id}:command`, role: "user", text: `! ${command}`, ...at },
    {
      id: message.id,
      role: "tool",
      toolName: "Command",
      shellOutput: true,
      status: running ? "running" : ok ? "completed" : "failed",
      ...(Object.keys(omitted).length && { shellOmitted: omitted }),
      text: content,
      ...at,
    },
  ];
}

/**
 * A reply's rows. Its texts are numbered as in the live stream (`<message>:<ordinal>`),
 * so the finished row replaces the streamed one; reasoning stays internal.
 */
function replyRows(message) {
  let texts = 0;
  return list(message.content).flatMap((part) => {
    if (part?.type === "tool") return [toolRow(message, part)];
    if (part?.type !== "text") return [];
    const id = `${message.id}:${texts++}`;
    return string(part.text)
      ? [{ id, role: "assistant", text: part.text, ...stamp(message.time?.created) }]
      : [];
  });
}

function todos(message) {
  let found = null;
  for (const part of list(message.content)) {
    const { status, input } = object(part?.state);
    if (part?.name === "todowrite" && status !== "error" && Array.isArray(input?.todos))
      found = taskList(input.todos, "opencode-todo");
  }
  return found;
}

/**
 * `{ messages, tasks }` of `{ messages }`, oldest first. Notes OpenCode adds for the
 * model or itself (`synthetic`, `system`, a switched model, a compaction) give no row.
 */
export function normalizeOpenCode(content) {
  const rows = new Map();
  let tasks = [];
  // Whether the running turn's refusal has its row: its end repeats the same error.
  let refused = false;
  for (const message of list(content?.messages)) {
    if (!string(message?.id)) continue;
    const found = [];
    if (message.type === "user") found.push(...userRow(message));
    if (message.type === "shell") found.push(...shellRows(message));
    if (message.type === "assistant") {
      found.push(...replyRows(message));
      tasks = todos(message) ?? tasks;
    }
    if (message.type === "idle" && message.outcome === "interrupted")
      found.push(stoppedRow(message.id, stamp(message.time?.created)));
    const failure = openCodeErrorMessage(message);
    if (failure && !(message.type === "idle" && refused)) found.push(failure);
    if (message.type === "assistant") refused = Boolean(failure);
    if (["user", "idle"].includes(message.type)) refused = false;
    for (const row of found) rows.set(row.id, row);
  }
  return { messages: [...rows.values()], tasks };
}
