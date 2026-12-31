import { claudeHistoryGroup, claudeImageSources } from "./claude-image-history.js";
import {
  claudeConversationRecord,
  claudeVisibleRecord,
} from "./claude-conversation-record.js";
import { normalizeClaude } from "./history-parsers.js";
import { observeClaude } from "./claude-observability.js";
import { ownsTranscript } from "./claude-transcript-project.js";
import { JsonlHistoryReader } from "./jsonl-history-reader.js";
import { problem } from "../../lib/storage.js";
import { serverMessages } from "../../lib/i18n/de.js";

const LIMIT = 50;
const key = claudeHistoryGroup;
const resultEnvelope = (record) =>
  record.type === "user" &&
  Array.isArray(record.message?.content) &&
  record.message.content.some((block) => block?.type === "tool_result");

export async function readClaudePage(history, session, id, state) {
  let file;
  try {
    file = await history.claudeFile(session, id);
  } catch (error) {
    if (state) throw problem(serverMessages.chat.sessionHistoryMismatch, 409);
    throw error;
  }
  const read = await readClaudeContent(history, session, id, state, file);
  if (state) return read;
  // The live page names its transcript for the chat's source probe.
  const page = { ...read, sources: [file] };
  if (!page.observability || !history.claudeUsage) return page;
  return {
    ...page,
    observability: {
      ...page.observability,
      subagentUsage: history.claudeUsage.peek(session, id, file),
    },
  };
}

async function readClaudeContent(history, session, id, state, file) {
  const reader = await JsonlHistoryReader.open(file, state?.identity);
  try {
    const metadata = await reader.metadata();
    if (!ownsTranscript(metadata, { session, id, file }))
      throw problem(serverMessages.chat.sessionHistoryMismatch, 409);
    const indexed = await history.claudePages?.read(session, id, reader, state);
    if (indexed) return indexed;
    if (state?.remaining?.length) {
      await reader.validate();
      return split(state.remaining, state.end, reader.identity);
    }
    const records = [],
      pendingResults = new Set(),
      pendingImages = new Set(),
      collected = new Set();
    let end = state?.end ?? reader.identity.size;
    let stopped = false;
    let content = { messages: [], tasks: [] },
      candidate = null;
    try {
      for await (const item of reader.backwards(end, Boolean(state))) {
        const record = claudeConversationRecord(item.record);
        if (claudeImageSources(record)) pendingImages.add(key(record));
        if (!record.uuid && !record.message?.id)
          record.uuid = `claude-byte:${item.start}`;
        const visible = claudeVisibleRecord(record);
        const fresh = visible && !collected.has(key(record));
        if (fresh) content = normalizeClaude(records.toReversed());
        // Pending results and image sources are bounded: an orphan must not make
        // the provisional tail scan the whole transcript.
        const full =
          content.messages.length >= LIMIT &&
          ((!pendingResults.size && !pendingImages.size) ||
            content.messages.length >= LIMIT * 2);
        // Never cut through fragments of one message.id. A tool-result envelope
        // may sit between two fragments, so a cut before it is only a candidate
        // until the next message shows whether it continues a collected one.
        if (visible && !fresh && !resultEnvelope(record)) candidate = null;
        if (fresh && resultEnvelope(record)) {
          if (full && !candidate) candidate = { length: records.length, end };
        } else if (fresh && (candidate || full)) {
          if (candidate) {
            records.length = candidate.length;
            end = candidate.end;
          }
          stopped = true;
          break;
        }
        records.push(record);
        end = item.start;
        if (visible) {
          pendingImages.delete(key(record));
          collected.add(key(record));
          for (const block of Array.isArray(record.message?.content)
            ? record.message.content
            : []) {
            if (block?.type === "tool_result" && block.tool_use_id)
              pendingResults.add(block.tool_use_id);
            if (block?.type === "tool_use" && block.id) pendingResults.delete(block.id);
          }
        }
      }
    } catch (error) {
      // Huge records can exceed the provisional read budget. The index scans in
      // bounded blocks, so it still has to start; clients see an indexing state.
      if (state || error.status !== 413) throw error;
      history.claudePages?.warm(session, id, reader.identity);
      if (!history.claudePages?.warming(session, id, reader.identity)) throw error;
      return {
        messages: [],
        tasks: [],
        indexing: true,
        observability: { ...observeClaude([]), stale: true },
        next: null,
      };
    }
    if (!stopped) end = 0;
    const ordered = records.toReversed();
    content = normalizeClaude(ordered);
    await reader.validate();
    if (!state) history.claudePages?.warm(session, id, reader.identity);
    const whole =
      state || end === 0
        ? null
        : await history.claudePages?.metadata(session, id, reader);
    return {
      ...content,
      indexing: history.claudePages?.warming(session, id, reader.identity) || false,
      ...(whole || fallbackObservability(ordered, state, end)),
      ...split(content.messages, end, reader.identity),
    };
  } finally {
    await reader.close();
  }
}
function fallbackObservability(ordered, state, end) {
  const observed = observeClaude(ordered);
  // Only a first-page read that reached the transcript start saw the whole history.
  return {
    observability: {
      ...observed,
      totals: state || end > 0 ? null : observed.totals,
      stale: end > 0,
    },
  };
}
function split(messages, end, identity) {
  const start = Math.max(0, messages.length - LIMIT);
  return {
    messages: messages.slice(start),
    next:
      start || end > 0
        ? { identity, end, ...(start ? { remaining: messages.slice(0, start) } : {}) }
        : null,
  };
}
