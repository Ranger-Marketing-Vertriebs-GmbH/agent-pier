import { mailCopy } from "../../lib/i18n/messages/mail.js";
import { mcpServerCopy } from "../../lib/i18n/messages/mcp-servers.js";
import { providerCopy } from "../../lib/i18n/messages/providers.js";
import { credentialListCopy } from "../../lib/i18n/messages/repositories.js";
import { sshCopy } from "../../lib/i18n/messages/ssh.js";
import { telegramSendersCopy } from "../../lib/i18n/messages/telegram-senders.js";
import { oauthStorageLine } from "../mcp-servers/oauth-storage.js";

// The storage mark of a list entry (StorageMark): `{ storage, reason }` with storage
// "vault" or "file" and the sentence the entry's opened view already shows as reason,
// or null for no mark. Every function answers null without a key vault (`vaultMode`
// false: not installed, not enrolled, or the ssh.vault value not known yet) and for an
// entry without a secret. A secret the vault no longer holds ("missing") gets no mark:
// its own warning says to enter it again.

const vault = { storage: "vault", reason: "" };
const file = (reason) => ({ storage: "file", reason });

/** A record whose server view names `storage` ("vault" | "file") and a reason line. */
function fromStorage(vaultMode, storage, reasonLine) {
  if (!vaultMode) return null;
  if (storage === "vault") return vault;
  if (storage === "file") return file(reasonLine());
  return null;
}

/**
 * An SSH key: where the server found it (`storage`, SshKeyStore.storageOf). A moved key
 * whose legacy copy needs the owner is in the vault; its own badge names the problem.
 */
export function sshKeyStorage(key, vaultMode) {
  return fromStorage(vaultMode, key?.storage, () => sshCopy.vault.needsAttentionHint);
}

/**
 * The password of an SFTP access (`value`: the ssh.vault value). Accesses that sign in
 * with a key, or have no password, get no mark.
 */
export function sftpPasswordStorage(access, value) {
  if (value?.mode !== "vault") return null;
  if (access?.type !== "sftp" || access.auth !== "password" || !access.hasPassword)
    return null;
  // Found neither as a file nor in the vault: its Needs attention mark asks for it.
  if (access.passwordMissing) return null;
  if (access.passwordInVault) return vault;
  const reasons = sshCopy.vault.passwordFile;
  if (access.passwordNeedsAttention) return file(reasons.attention);
  return file(value.passwordsInVault === true ? reasons.retry : reasons.noRelay);
}

/** A GitHub connection's token. */
export function githubStorage(credential, vaultMode) {
  if (!credential?.hasSecret && credential?.tokenStorage !== "vault") return null;
  return fromStorage(vaultMode, credential.tokenStorage, () =>
    credentialListCopy.tokenStorage.file(credential.tokenFileReason),
  );
}

/**
 * The key of a provider connection, an account with its own key, the speech key or
 * the Brave key: `storage` and `reason` as the record names them.
 */
export function keyStorage(vaultMode, storage, reason) {
  return fromStorage(vaultMode, storage, () => providerCopy.keyStorage.file(reason));
}

/**
 * A Telegram bot token: an AgentPier channel's or an agent's own bot's
 * (`keyStorage`, `keyFileReason`), which the server names only in vault mode.
 */
export function telegramTokenStorage(record) {
  return fromStorage(Boolean(record?.keyStorage), record?.keyStorage, () =>
    telegramSendersCopy.tokenStorage.file(record.keyFileReason),
  );
}

/** An email account's password. */
export function mailStorage(account, vaultMode) {
  return fromStorage(vaultMode, account?.passwordStorage, () =>
    mailCopy.passwordStorage.file(account.passwordFileReason),
  );
}

/**
 * An MCP server's header values and OAuth login together: a file when either is one
 * (each file's sentence as the reason), else none when either is missing, else the
 * vault when either is there. A server without headers and login gets no mark.
 */
export function mcpStorage(server, vaultMode) {
  if (!vaultMode || !server) return null;
  const parts = [server.headerStorage, server.oauthStorage];
  if (parts.includes("file"))
    return file(
      [
        server.headerStorage === "file" &&
          mcpServerCopy.headerStorage.file(server.headerFileReason),
        server.oauthStorage === "file" && oauthStorageLine(server),
      ]
        .filter(Boolean)
        .join(" "),
    );
  if (parts.includes("missing")) return null;
  return parts.includes("vault") ? vault : null;
}
