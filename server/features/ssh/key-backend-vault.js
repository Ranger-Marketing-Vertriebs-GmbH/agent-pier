// The vault key backend: managed private keys live in the vault daemon, which serves
// them over an SSH agent socket. This side only ever sees public keys and signatures.
import { publicKeyBlob, signatureAlgorithm } from "./ssh-agent-keys.js";
import { WireReader } from "./ssh-agent-protocol.js";
import { codedError } from "./ssh-agent-shared.js";
import { VaultClient } from "./vault-client.js";

const unsupported = () =>
  codedError("SSH_AGENT_KEY_UNSUPPORTED", "The SSH key cannot be used with the vault");

function blobOf(key, options) {
  if (Buffer.isBuffer(options?.keyBlob)) return options.keyBlob;
  if (typeof key?.publicKey !== "string") throw unsupported();
  return publicKeyBlob(key.publicKey);
}

export function createVaultBackend({ socket, timeoutMs }) {
  const client = new VaultClient({ socket, timeoutMs });
  const has = async (blob) =>
    (await client.identities()).some((candidate) => candidate.equals(blob));
  return {
    mode: "vault",
    agentSocket: socket,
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
    // A cheap round trip; any failure means the vault cannot be used now.
    async probe() {
      try {
        await client.version();
      } catch {
        throw codedError("SSH_VAULT_UNREACHABLE", "The SSH key vault is not reachable");
      }
    },
  };
}
