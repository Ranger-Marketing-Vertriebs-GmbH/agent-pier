// The vault key backend: managed private keys live in the vault daemon, which serves
// them over an SSH agent socket. This side only ever sees public keys and signatures.
import { publicKeyBlob, signatureAlgorithm } from "./ssh-agent-keys.js";
import { WireReader } from "./ssh-agent-protocol.js";
import { codedError } from "./ssh-agent-shared.js";
import { accessForSocket } from "./vault-access.js";
import { VaultClient } from "./vault-client.js";

/**
 * The vault protocol version this server needs (`version@agentpier.dev`). Protocol 2
 * adds SFTP password records and the SFTP relay (password-backend-vault.js); protocol 3
 * adds the HTTP forwarder and token records (token-backend-vault.js); protocol 4 adds
 * the forwarder's own bounds for GitHub tokens, protocol 5 those for model keys;
 * protocol 6 adds the service kinds' budgets and WebSocket pass-through; protocol 7 adds
 * MCP header records, several of which one forward may carry; protocol 8 adds oauth
 * records, the OAuth logins of MCP servers that the vault renews; protocol 9 adds mail
 * password records and the mail relay socket; protocol 10 makes every socket of the
 * vault refuse a request without this installation's access key (vault-access.js),
 * whose digest install registers. An older vault keeps signing (and, from
 * protocol 2, keeps the SFTP passwords; from protocol 3, the other tokens; from
 * protocol 4, the GitHub tokens; from protocol 5, the model keys; from protocol 6, the
 * service keys; from protocol 7, the MCP headers; from protocol 8, the OAuth logins;
 * from protocol 9, the mail passwords), but its status says an update is needed.
 */
export const VAULT_PROTOCOL = 10;

// A refusal, also of the access key, is an answer: the vault runs.
const answered = (error) =>
  error?.code === "SSH_VAULT_REFUSED" || error?.code === "SSH_VAULT_ACCESS_DENIED";

const unsupported = () =>
  codedError("SSH_AGENT_KEY_UNSUPPORTED", "The SSH key cannot be used with the vault");

function blobOf(key, options) {
  if (Buffer.isBuffer(options?.keyBlob)) return options.keyBlob;
  if (typeof key?.publicKey !== "string") throw unsupported();
  return publicKeyBlob(key.publicKey);
}

// `backend.onReachability(reachable)`, when set (also by `createVaultBackend`'s option),
// hears every vault operation's outcome: false when the vault did not answer, true when
// it did (also with a refusal). Errors found before the vault is asked report nothing.
// `access` (the instance's VaultAccess) keys every request; the probe renews it.
export function createVaultBackend({
  socket,
  timeoutMs,
  onReachability = null,
  access = accessForSocket(socket),
}) {
  const client = new VaultClient({ socket, timeoutMs, access });
  const has = async (blob) =>
    (await client.identities()).some((candidate) => candidate.equals(blob));
  const backend = {
    mode: "vault",
    agentSocket: socket,
    onReachability,
    async generate() {
      return { publicKey: await client.generate() };
    },
    async import(keyText) {
      return { publicKey: await client.importKey(keyText) };
    },
    async sign(key, data, flags, options = {}) {
      const blob = blobOf(key, options);
      const keyType = new WireReader(blob).text();
      // The vault signs whatever the flags ask, so SHA-1 is refused here.
      signatureAlgorithm(keyType, flags, { allowSha1: options.allowSha1 === true });
      return client.sign(blob, data, flags);
    },
    async remove(key) {
      const blob = blobOf(key);
      if (await has(blob)) await client.remove(blob);
    },
    async has(key) {
      return has(blobOf(key));
    },
    // One keyed request: whether the vault accepts this installation's access key.
    async checkAccess() {
      await client.identities();
    },
    // A cheap round trip; any failure means the vault cannot be used now.
    // Resolves with the vault's protocol version.
    async probe() {
      try {
        return access ? (await access.refresh()).version : await client.version();
      } catch {
        throw codedError("SSH_VAULT_UNREACHABLE", "The SSH key vault is not reachable");
      }
    },
  };
  for (const name of [
    "generate",
    "import",
    "sign",
    "remove",
    "has",
    "probe",
    "checkAccess",
  ]) {
    const operation = backend[name];
    backend[name] = async (...args) => {
      try {
        const result = await operation(...args);
        backend.onReachability?.(true);
        return result;
      } catch (error) {
        if (error?.code === "SSH_VAULT_UNREACHABLE") backend.onReachability?.(false);
        else if (answered(error)) backend.onReachability?.(true);
        throw error;
      }
    };
  }
  return backend;
}
