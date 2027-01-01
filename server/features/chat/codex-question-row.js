import { createHash } from "node:crypto";
import { readQuestions } from "../clis/codex/question-reply.js";

/**
 * What a question Codex asks without waiting adds to its message row: the questions with
 * their choices, and the id under which the chat delivers the answer. Every browser gets
 * the same id, so the delivery receipts let only one answer through. Nothing for other
 * messages and for a structure this version does not know; the text then stands alone.
 */
export function codexQuestionFields(thread, item) {
  const questions = item.type === "agentMessage" && readQuestions(item.questions);
  if (!questions) return {};
  const hex = createHash("sha256")
    .update(JSON.stringify(["codex-question", thread.id ?? null, item.id]))
    .digest("hex");
  // The form of a UUID of version 8, which is free for such uses.
  const deliveryId = [
    hex.slice(0, 8),
    hex.slice(8, 12),
    `8${hex.slice(13, 16)}`,
    `8${hex.slice(17, 20)}`,
    hex.slice(20, 32),
  ].join("-");
  return { questions, questionDeliveryId: deliveryId };
}
