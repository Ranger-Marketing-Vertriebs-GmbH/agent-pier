import ssh2 from "ssh2";
import { WireReader } from "../ssh/ssh-agent-protocol.js";
import { isKeyBackendProblem, vaultUnreachable } from "../ssh/ssh-errors.js";

// SFTP sign-in with a managed key (`connection.agent` of sftpConnection): the key never
// reaches this process, only its public half and a function that signs with it.
const { BaseAgent, utils } = ssh2;

// SSH agent SIGN_REQUEST flags, chosen as ssh2's OpenSSHAgent does.
const RSA_SHA2_256 = 2;
const RSA_SHA2_512 = 4;

function signFlags(key, options) {
  if (key?.type !== "ssh-rsa") return 0;
  if (options?.hash === "sha256") return RSA_SHA2_256;
  if (options?.hash === "sha512") return RSA_SHA2_512;
  return 0;
}

/**
 * An ssh2 agent that lists exactly `publicKey` and signs through `sign(data, flags)`,
 * which resolves with the agent signature blob (string algorithm, string signature);
 * ssh2 gets the inner signature. A rejected `sign` reaches ssh2 unchanged.
 */
export class HostKeyAgent extends BaseAgent {
  #key;
  #sign;

  constructor({ publicKey, sign }) {
    super();
    this.#key = utils.parseKey(publicKey);
    if (this.#key instanceof Error) throw this.#key;
    this.#sign = sign;
  }

  getIdentities(cb) {
    cb(null, [this.#key]);
  }

  sign(publicKey, data, options, cb) {
    if (typeof options === "function") {
      cb = options;
      options = undefined;
    }
    const flags = signFlags(utils.parseKey(publicKey), options);
    this.#signature(data, flags).then(
      (signature) => cb(null, signature),
      (error) => cb(error),
    );
  }

  async #signature(data, flags) {
    const blob = await this.#sign(data, flags);
    const reader = Buffer.isBuffer(blob) ? new WireReader(blob) : null;
    reader?.string();
    const signature = reader?.string();
    if (signature === undefined) throw new Error("Invalid agent signature");
    return Buffer.from(signature);
  }
}

/**
 * Fails when `probe` (sftpConnection's, through the key backend, so its answer also
 * reaches the vault status) fails: with the key backend's own translated problem (a
 * key it does not hold), otherwise with SSH_VAULT_UNREACHABLE. Without a probe there
 * is nothing to check.
 */
export async function assertAgentReachable({ probe } = {}) {
  if (!probe) return;
  try {
    await probe();
  } catch (error) {
    if (isKeyBackendProblem(error)) throw error;
    throw vaultUnreachable();
  }
}
