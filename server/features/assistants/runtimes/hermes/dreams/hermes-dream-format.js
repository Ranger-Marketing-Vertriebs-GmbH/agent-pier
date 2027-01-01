import { dreamMaxTokens } from "../../../dreams/dream-prompt.js";
import { memoryChars, memoryLimits } from "../hermes-config/memory.js";
import { dreamGuard } from "./hermes-dream-guard.js";
import {
  dreamInput,
  hermesDreamInstructions,
  parseDream,
} from "./hermes-dream-prompt.js";

/**
 * How a Hermes agent's memory is dreamed over (dreams/dream-once.js): both files are
 * lists of entries under Hermes's character limits, and pinned entries stay word for
 * word. A Hermes agent keeps no day notes.
 */
export const hermesDreamFormat = Object.freeze({
  product: "Hermes",
  files: Object.keys(memoryLimits),
  size: memoryChars,
  plan: ({ files, chats }) => ({
    instructions: hermesDreamInstructions,
    input: dreamInput({ files, chats }),
    maxTokens: dreamMaxTokens,
    parse: (text) => parseDream(text, files),
    guard: (parsed) => dreamGuard(files, parsed.files),
  }),
});
