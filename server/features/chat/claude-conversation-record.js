import { shellOutput } from "./shell-output.js";

const blocks = (record) =>
  Array.isArray(record?.message?.content) ? record.message.content : [];
const recordText = (record) => {
  const content = record?.message?.content;
  if (typeof content === "string") return content;
  const texts = blocks(record).filter((block) => block?.type === "text");
  return texts.length === 1 && typeof texts[0].text === "string" ? texts[0].text : null;
};
// Claude Code 2.1.288+ stores longer bracketed pastes as
// '<pasted_content id="e8ae">\n' + text + '\n</pasted_content id="e8ae">', with up to
// two newlines around the tags: a prompt sent at once has "\n\n" before and "\n"
// after, a queued prompt (2.1.335) none. Like Claude's own reader, each block becomes
// its text and the parts around it are joined by one newline. Only an opening tag
// with a closing tag of the same id is a block; text that merely mentions the tag
// stays as written. Keep in sync with web/features/chat/delivery-content.js.
const PASTE_OPEN = '<pasted_content id="';
const PASTE_ID = /([0-9a-f]{1,16})">\n/y;
function unwrapClaudePaste(text) {
  const parts = [];
  let end = 0;
  let from = 0;
  for (;;) {
    const start = text.indexOf(PASTE_OPEN, from);
    if (start < 0) break;
    PASTE_ID.lastIndex = start + PASTE_OPEN.length;
    const id = PASTE_ID.exec(text)?.[1];
    if (!id) {
      from = start + PASTE_OPEN.length;
      continue;
    }
    const body = PASTE_ID.lastIndex;
    const closer = `\n</pasted_content id="${id}">`;
    const close = text.indexOf(closer, body - 1);
    if (close < 0) break;
    let before = start;
    for (let n = 0; n < 2 && before > end && text[before - 1] === "\n"; n++) before--;
    if (before > end) parts.push(text.slice(end, before));
    parts.push(text.slice(body, Math.max(body, close)));
    end = close + closer.length;
    for (let n = 0; n < 2 && text[end] === "\n"; n++) end++;
    from = end;
  }
  if (!parts.length) return text;
  if (end < text.length) parts.push(text.slice(end));
  return parts.join("\n");
}
function unwrapPastes(record) {
  if (record?.type !== "user") return record;
  const content = record.message?.content;
  if (typeof content === "string") {
    const text = unwrapClaudePaste(content);
    return text === content
      ? record
      : { ...record, message: { ...record.message, content: text } };
  }
  if (!Array.isArray(content)) return record;
  let changed = false;
  const next = content.map((block) => {
    if (block?.type !== "text" || typeof block.text !== "string") return block;
    const text = unwrapClaudePaste(block.text);
    if (text === block.text) return block;
    changed = true;
    return { ...block, text };
  });
  return changed ? { ...record, message: { ...record.message, content: next } } : record;
}
const COMMAND_NAME = /<command-name>([^<]*)<\/command-name>/;
const COMMAND_ARGS = /<command-args>([\s\S]*?)<\/command-args>/;

/** A typed slash command or skill is shown as the user typed it: `/review foo`. */
function slashCommand(record) {
  if (record?.type !== "user" || record.isMeta) return record;
  const text = recordText(record);
  const name = typeof text === "string" && COMMAND_NAME.exec(text)?.[1]?.trim();
  if (!name || !/^\s*<command-(name|message|args)>/.test(text)) return record;
  const args = COMMAND_ARGS.exec(text)?.[1]?.trim() || "";
  const command = [name.startsWith("/") ? name : `/${name}`, args]
    .filter(Boolean)
    .join(" ");
  return { ...record, message: { ...record.message, content: command } };
}

// Claude Code bash mode (`! ls`) writes the command and its output as user records:
// "<bash-input> ls</bash-input>" and "<bash-stdout>…</bash-stdout><bash-stderr>…</bash-stderr>".
// Only records that consist of exactly those tags are rewritten; text that merely
// mentions them stays as written. Every user record passes through here, so parsing
// is linear (no backtracking regex). Keep in sync with web/features/chat/delivery-content.js.
const skipSpace = (text, at) => {
  while (at < text.length && /\s/.test(text[at])) at++;
  return at;
};
function bashInput(text) {
  const trimmed = text.trim();
  return trimmed.startsWith("<bash-input>") && trimmed.endsWith("</bash-input>")
    ? trimmed.slice("<bash-input>".length, -"</bash-input>".length)
    : undefined;
}
function bashStreams(text) {
  let at = skipSpace(text, 0);
  const streams = {};
  for (const name of ["stdout", "stderr"]) {
    const open = `<bash-${name}>`;
    if (!text.startsWith(open, at)) continue;
    const end = text.indexOf(`</bash-${name}>`, at + open.length);
    if (end < 0) return null;
    streams[name] = text.slice(at + open.length, end);
    at = skipSpace(text, end + open.length + 1);
  }
  return Object.keys(streams).length && at === text.length ? streams : null;
}
/** A bash-mode command is shown as typed (`! ls`); its output becomes shell output. */
function bashMode(record) {
  if (record?.type !== "user" || record.isMeta) return record;
  const text = recordText(record);
  if (typeof text !== "string") return record;
  const command = bashInput(text);
  if (command !== undefined)
    return { ...record, message: { ...record.message, content: `! ${command.trim()}` } };
  const streams = bashStreams(text);
  if (!streams) return record;
  const { content, omitted } = shellOutput(streams);
  return {
    ...record,
    shellOutput: true,
    ...(Object.keys(omitted).length && { shellOmitted: omitted }),
    message: { ...record.message, content },
  };
}

// A queued prompt with images is an array of text and image blocks only.
const queuedBlocks = (prompt) =>
  Array.isArray(prompt) &&
  prompt.length > 0 &&
  prompt.every(
    (block) =>
      (block?.type === "text" && typeof block.text === "string") ||
      block?.type === "image",
  );
const queuedContent = (prompt) =>
  typeof prompt === "string"
    ? unwrapClaudePaste(prompt)
    : prompt.map((block) =>
        block.type === "text" ? { ...block, text: unwrapClaudePaste(block.text) } : block,
      );

/** Claude surfaces human messages absorbed mid-turn as queued-command attachments.
 * Queue operations alone are not conversation messages (they may be cancelled).
 */
export function claudeConversationRecord(record) {
  // Native API failures are system records, not assistant content blocks.
  // Preserve the provider's explanation (including reset time), not its raw error object.
  if (record?.type === "system" && record.subtype === "api_error") {
    const text = record.error?.error?.message || record.error?.message;
    if (typeof text === "string" && text.trim())
      return {
        ...record,
        type: "assistant",
        isApiErrorMessage: true,
        apiErrorStatus: record.error?.status,
        message: { role: "assistant", content: text },
      };
  }
  const attachment = record?.attachment;
  if (
    record?.type !== "attachment" ||
    record.isSidechain ||
    attachment?.type !== "queued_command" ||
    attachment.commandMode !== "prompt" ||
    attachment.origin?.kind !== "human" ||
    typeof attachment.source_uuid !== "string" ||
    !attachment.source_uuid ||
    !(
      (typeof attachment.prompt === "string" && attachment.prompt) ||
      queuedBlocks(attachment.prompt)
    )
  )
    return bashMode(slashCommand(unwrapPastes(record)));
  const images = Array.isArray(attachment.prompt);
  return {
    ...record,
    type: "user",
    uuid: attachment.source_uuid,
    origin: attachment.origin,
    ...(images && {
      queuedCommand: true,
      imagePasteIds: attachment.imagePasteIds,
    }),
    message: { role: "user", content: queuedContent(attachment.prompt) },
  };
}

// Claude-generated input written as user records (Claude Code 2.1: notifications,
// peer and channel messages, automatic continuations, observer activity). Unknown
// origin kinds stay visible so new user input is never silently dropped.
const GENERATED_ORIGINS = new Set([
  "task-notification",
  "peer",
  "channel",
  "auto-continuation",
  "observer-activity",
  "unclassified",
]);
// Output of local commands, not something the user wrote.
const LOCAL_OUTPUT =
  /^\s*<(local-command-stdout|local-command-stderr|local-command-caveat)>/;

/** User records Claude writes for notifications or local command output. */
function providerInput(record) {
  if (record.type !== "user") return false;
  if (blocks(record).some((block) => block?.type === "tool_result")) return false;
  if (GENERATED_ORIGINS.has(record.origin?.kind)) return true;
  const text = recordText(record);
  return typeof text === "string" && LOCAL_OUTPUT.test(text);
}

/** One visibility rule for live pages, indexed pages and full normalization. */
export function claudeVisibleRecord(record) {
  return Boolean(
    record &&
    ["user", "assistant"].includes(record.type) &&
    !record.isMeta &&
    !record.isCompactSummary &&
    !record.isSidechain &&
    (!record.message?.role || record.message.role === record.type) &&
    !providerInput(record),
  );
}
