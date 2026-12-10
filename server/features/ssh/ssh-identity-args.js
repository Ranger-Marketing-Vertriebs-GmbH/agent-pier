// Which key file the server's own `ssh` (SshAccessStore.connection) names with `-i`.
// File mode: the private file, no agent. Vault mode: the public file, with the call
// agent of that one access as IdentityAgent (ssh-call-agent.js); with
// IdentitiesOnly=yes OpenSSH asks the agent for exactly that key and never reads a
// private file.

/** The `-i` arguments, relative to the connection's invocation folder. */
export function identityFileArgs(backend, keyId) {
  const file = backend?.mode === "vault" ? "identity.pub" : "identity";
  return ["-i", `../../identities/${keyId}/${file}`];
}
