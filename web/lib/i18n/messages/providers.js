import * as de from "../de/providers.js";
import * as en from "../en/providers.js";
import { localizedCopy } from "../index.js";
export const providerCopy = localizedCopy(
  de.providerCopy,
  en.providerCopy,
  "providerCopy",
);
