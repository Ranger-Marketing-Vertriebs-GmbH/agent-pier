import path from "node:path";
import { pathToFileURL } from "node:url";
import { isCodingCli } from "../clis/catalog.js";
import { cliDriver } from "../clis/drivers.js";
import { nativePromptState } from "./native-prompt.js";

/**
 * The prompt a CLI's own server can take in place of a prompt box AgentPier cannot read
 * (`fresh`), as `{ shown, text, files }`, or null: a slash or `!` line needs the
 * terminal UI, and only the screen says which conversation, agent and model are open
 * there (tui.shownPrompt). Images get the placeholders the UI would give them; `message`
 * is the text split from its images (claudeImageMessage).
 */
export function directPrompt(tool, fresh, text, message) {
  if (!isCodingCli(tool) || nativePromptState(tool, fresh).state !== "unknown")
    return null;
  const shown = cliDriver(tool).tui.shownPrompt?.(fresh.raw, fresh.pane);
  const words = message ? message.text : text;
  if (!shown?.agent || !shown.title || /^\s*[/!]/.test(words)) return null;
  return { shown, ...serverPrompt(text, message) };
}

/** `{ text, files }` of a message as the terminal UI would send it. */
export function serverPrompt(text, message) {
  const words = message ? message.text : text;
  const files = [];
  let start = 0;
  for (const [index, file] of (message?.images ?? []).entries()) {
    const chip = `[Image ${index + 1}]`;
    const mention = { start, end: start + chip.length, text: chip };
    files.push({ uri: pathToFileURL(file).href, name: path.basename(file), mention });
    start = mention.end + 1;
  }
  const chips = files.map(({ mention }) => `${mention.text} `).join("");
  return { text: chips + words, ...(files.length ? { files } : {}) };
}
