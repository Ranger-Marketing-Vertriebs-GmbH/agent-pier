import { agentOptionValue } from "./ssh-client-args.js";

// How the server's own `ssh` (SshAccessStore.connection) finds the host's key. File
// mode: the private file, no agent. Vault mode: the vault's agent socket as
// IdentityAgent and the public file with `-i`; with IdentitiesOnly=yes OpenSSH asks
// the agent for exactly that key and never reads a private file.

/** The IdentityAgent value for sshClientArgs: `none` or the vault's agent socket. */
export function identityAgentValue(backend) {
  return backend?.mode === "vault" ? backend.agentSocket : "none";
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
