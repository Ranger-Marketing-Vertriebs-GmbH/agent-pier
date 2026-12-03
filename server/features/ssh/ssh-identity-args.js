import { serverMessages } from "../../lib/i18n/de.js";
import { sshProblem } from "./ssh-errors.js";

// How the server's own `ssh` (SshAccessStore.connection) finds the host's key. File
// mode: the private file, no agent. Vault mode: the vault's agent socket as
// IdentityAgent and the public file with `-i`; with IdentitiesOnly=yes OpenSSH asks
// the agent for exactly that key and never reads a private file.

// OpenSSH parses a `-o` value like a config line: quotes group words, a backslash
// escapes, `%` starts a token and `${…}` an environment variable. The socket path is
// quoted when it has whitespace, `%` is doubled, and anything that could change how the
// value is read is refused.
function agentOptionValue(socket) {
  if (
    typeof socket !== "string" ||
    !socket.startsWith("/") ||
    /["\\$\p{Cc}]/u.test(socket)
  )
    throw sshProblem("SSH_VAULT_SOCKET", serverMessages.ssh.vaultSocketUnusable, 500);
  const escaped = socket.replaceAll("%", "%%");
  return /\s/.test(escaped) ? `"${escaped}"` : escaped;
}

/** The IdentityAgent option for the connection's `-o` list. */
export function identityAgentOption(backend) {
  if (backend?.mode !== "vault") return "IdentityAgent=none";
  return `IdentityAgent=${agentOptionValue(backend.agentSocket)}`;
}

/** The `-i` arguments, relative to the connection's invocation folder. */
export function identityFileArgs(backend, keyId) {
  const file = backend?.mode === "vault" ? "identity.pub" : "identity";
  return ["-i", `../../identities/${keyId}/${file}`];
}
