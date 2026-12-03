import ssh2 from "ssh2";
import { publicKeyBlob } from "../ssh/ssh-agent-keys.js";
import { keyNotInVault, vaultUnreachable } from "../ssh/ssh-errors.js";
import { VaultClient } from "../ssh/vault-client.js";

// SFTP sign-in with a key the vault holds (`connection.agent` of sftpConnection): the
// vault serves every key of this instance, but a host is offered only its own.
const { BaseAgent, OpenSSHAgent } = ssh2;

/**
 * An ssh2 agent over the agent socket `socket` that lists only the key whose public
 * blob equals `publicKey`'s and signs through the socket. A socket that does not
 * answer fails with SSH_VAULT_UNREACHABLE, one without that key with SSH_KEY_NOT_FOUND;
 * either fails before any key is offered to the host.
 */
export class HostKeyAgent extends BaseAgent {
  #agent;
  #blob;

  constructor({ socket, publicKey }) {
    super();
    this.#agent = new OpenSSHAgent(socket);
    this.#blob = publicKeyBlob(publicKey);
  }

  getIdentities(cb) {
    this.#agent.getIdentities((error, keys) => {
      if (error) return cb(vaultUnreachable());
      const key = keys.find((candidate) => candidate.getPublicSSH().equals(this.#blob));
      if (!key) return cb(keyNotInVault());
      cb(null, [key]);
    });
  }

  sign(publicKey, data, options, cb) {
    this.#agent.sign(publicKey, data, options, cb);
  }
}

/**
 * Fails with the translated SSH_VAULT_UNREACHABLE problem when the vault does not
 * answer. `probe` is the key backend's (key-backend-vault.js), so the answer also
 * reaches the vault status; without it the socket is asked directly.
 */
export async function assertAgentReachable({ socket, probe }) {
  try {
    if (probe) await probe();
    else await new VaultClient({ socket }).version();
  } catch {
    throw vaultUnreachable();
  }
}
