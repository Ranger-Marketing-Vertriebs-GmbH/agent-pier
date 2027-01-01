import { createHash } from "node:crypto";
import { parseAnswer } from "./openclaw-dream-answer.js";
import { memoryGuard, memorySize } from "./openclaw-dream-guard.js";
import { dayNotes } from "./openclaw-dream-notes.js";
import {
  dreamRoom,
  openClawDreamInput,
  openClawDreamInstructions,
} from "./openclaw-dream-prompt.js";

const memoryFile = "MEMORY.md";

/**
 * How an OpenClaw agent's memory is dreamed over (dreams/dream-once.js). MEMORY.md is
 * free Markdown, rewritten block by block; USER.md is the owner's (the team plugin
 * refuses an agent's write to it, tool-guard.js) and no dream touches it. Beside the
 * chats, a night reads the day notes the agent wrote (`notes`).
 */
export const openClawDreamFormat = Object.freeze({
  product: "OpenClaw",
  files: [memoryFile],
  size: memorySize,
  budget: dreamRoom,
  notes: dayNotes,
  // The Gateway hashes the file's bytes and serves them as text: a file that is not
  // valid UTF-8 would not come back as it was, so it is left alone.
  refuse: ({ [memoryFile]: file }) =>
    file.missing || createHash("sha256").update(file.content).digest("hex") === file.hash
      ? null
      : { reason: "notText", file: memoryFile },
  plan({ files, chats, notes, budget }) {
    const content = files[memoryFile];
    const room = budget ?? dreamRoom();
    const { input, open } = openClawDreamInput({ content, chats, notes, room });
    return {
      instructions: openClawDreamInstructions,
      input,
      maxTokens: room.maxTokens,
      parse: (text) => parseAnswer(text, content, open),
      guard(parsed) {
        const verdict = memoryGuard(content, parsed);
        return verdict.ok
          ? verdict
          : {
              ...verdict,
              retry:
                `${input}\n\n=== Your last answer was refused\nNothing was changed: ` +
                `${verdict.detail}. Answer again, for the file as it stands above.`,
            };
      },
    };
  },
});
