import { sshCopy as copy } from "../../lib/i18n/messages/ssh.js";

/**
 * The mark of a password SFTP access whose password needs the owner, or null: missing
 * (restored without it, `hasPassword` false) or not in the vault although it should be
 * (`passwordNeedsAttention`, the server's rule). Shown in a warning tone in place of the
 * last test in the list and the full view, and as a badge in the detail pane.
 */
export function passwordMark(access) {
  if (access?.type !== "sftp" || access.auth !== "password") return null;
  if (!access.hasPassword) return copy.passwordMissing;
  return access.passwordNeedsAttention ? copy.vault.needsAttention : null;
}
