import * as de from "../de/dictation.js";
import * as en from "../en/dictation.js";
import { localizedCopy } from "../index.js";
export const dictationCopy = localizedCopy(
  de.dictationCopy,
  en.dictationCopy,
  "dictationCopy",
);
