import { scripts as german } from "./de/scripts.js";
import { scripts as english } from "./en/scripts.js";
import { englishServerMessages } from "./catalog-en.js";
import { messageIdentity } from "./message-identity.js";
import { resolveMessage } from "./message-keys.js";

/**
 * The language of operator script output: AGENTPIER_SCRIPT_LANGUAGE (de or en) when
 * set, else German when the locale (LC_ALL, then LC_MESSAGES, then LANG) is German,
 * English otherwise.
 */
export function scriptLanguage(env = process.env) {
  if (["de", "en"].includes(env.AGENTPIER_SCRIPT_LANGUAGE))
    return env.AGENTPIER_SCRIPT_LANGUAGE;
  const locale = env.LC_ALL || env.LC_MESSAGES || env.LANG || "";
  return /^de(?:[_.@-]|$)/i.test(locale) ? "de" : "en";
}

/** The operator script catalog for `env`'s locale. */
export function scriptMessagesFor(env = process.env) {
  return scriptLanguage(env) === "de" ? german : english;
}

/** The operator script catalog of this process. */
export const scriptMessages = scriptMessagesFor();

/**
 * A server message (German, as the server throws it) in the operator's language: the
 * English catalog's text for a known message unless the locale is German, else as is.
 */
export function scriptText(message, env = process.env) {
  if (scriptLanguage(env) === "de") return message;
  const { messageKey, messageArgs } = messageIdentity(message);
  return resolveMessage(englishServerMessages, messageKey, messageArgs) ?? message;
}
