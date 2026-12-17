import { setTimeout as sleep } from "node:timers/promises";
import { isCodingCli } from "../clis/catalog.js";

export function isNativeSlashCommand(tool, text) {
  return (
    isCodingCli(tool) &&
    /^\/[a-z][a-z0-9_:-]*(?: +[^\r\n]*)?$/i.test(text) &&
    ![...text].some((character) => {
      const code = character.codePointAt(0);
      return code < 32 || (code >= 127 && code <= 159);
    })
  );
}

/**
 * A Claude command whose arguments span lines: `[head, rest]` or null. Claude runs
 * a command only when the prompt starts with it as typed text; a pasted one becomes
 * "[Pasted text]" and starts nothing. The head is typed, the arguments pasted.
 */
export function splitSlashCommand(tool, text) {
  if (tool !== "claude" || !text.includes("\n")) return null;
  const match = /^(\/[a-z][a-z0-9_:-]*)[ \n]+(?=\S)/i.exec(text);
  return match ? [`${match[1]} `, text.slice(match[0].length)] : null;
}

/** Slash commands belong to the native TUI, not the provider's message queue. */
export async function sendSlashCommand(manager, session, text, submit) {
  if (!isNativeSlashCommand(session.tool, text)) return false;
  const target = `${manager.target(session.id)}:0.0`;
  await manager.tmux(["send-keys", "-l", "-t", target, "--", text]);
  if (submit) {
    // As with the native model picker, let Codex's paste-burst window close
    // before Enter so it submits the command instead of inserting a newline.
    if (session.tool === "codex") await sleep(250);
    await manager.tmux(["send-keys", "-t", target, "Enter"]);
  }
  return true;
}
