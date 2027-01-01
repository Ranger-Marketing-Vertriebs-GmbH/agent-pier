import { completionFailure, valid, withLeastReasoning } from "./chat-title.js";

// The memory review after a model switch (memory-review.js): AgentPier asks the
// agent's new model which memory entries only record a model's own refusals or
// limits. Like the chat title (chat-title.js) it is one `api.runtime.llm.complete` in
// isolated mode on the agent's model and login, with a fresh context and no tools: no
// session, transcript or chat history, so nothing shows in a chat. It reads the
// memory text AgentPier sends and writes nothing. AgentPier's nightly dream
// (dreams/agent-dreams.js) asks the same way, with more room (`maxTokens`).
export const memoryReviewMethod = "agentpier.memoryReview";
// The most one call reads. A review stays far below it (memory-review.js reviewBudget);
// a nightly dream sends memory, day notes and chats (openclaw-dream-prompt.js).
export const memoryReviewInputLimit = 256000;
export const memoryReviewTimeoutMs = 120000;
const reviewTokens = 4000;
// A nightly dream names how many tokens its answer may take, and has longer: a local
// model reads its input for minutes, and nobody waits for it.
const maxAnswerTokens = 8000;
export const dreamTimeoutMs = 300000;
const instructionsLimit = 8000;
const answerLimit = 64000;

/**
 * Registers the review method, admin-only: only AgentPier holds that scope. A failure
 * answers UNAVAILABLE with OpenClaw's stable failure code, never content.
 */
export function registerMemoryReview(api) {
  api.registerGatewayMethod?.(
    memoryReviewMethod,
    async ({ params, respond }) => {
      const { agentId, instructions, input, maxTokens } = params || {};
      if (
        !valid(agentId, 100) ||
        !valid(instructions, instructionsLimit) ||
        !valid(input, memoryReviewInputLimit) ||
        (maxTokens !== undefined &&
          !(Number.isInteger(maxTokens) && maxTokens > 0 && maxTokens <= maxAnswerTokens))
      )
        return respond(false, undefined, {
          code: "INVALID_REQUEST",
          message: "invalid memory review request",
        });
      try {
        const result = await withLeastReasoning((reasoning) =>
          api.runtime.llm.complete({
            agentId,
            systemPrompt: instructions,
            messages: [{ role: "user", content: input }],
            purpose: "memory-review",
            maxTokens: maxTokens ?? reviewTokens,
            ...(reasoning && { reasoning }),
            execution: {
              mode: "isolated-agent-runtime",
              timeoutMs: maxTokens ? dreamTimeoutMs : memoryReviewTimeoutMs,
            },
          }),
        );
        const text = (typeof result?.text === "string" ? result.text : "")
          .replace(/<think>[\s\S]*?(<\/think>|$)/giu, "")
          .trim();
        respond(true, { text: text.slice(0, answerLimit) });
      } catch (error) {
        respond(false, undefined, completionFailure(error));
      }
    },
    { scope: "operator.admin" },
  );
}
