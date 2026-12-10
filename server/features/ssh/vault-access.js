// The server's view of one vault instance's access protection: the access key, the
// last protocol the vault reported and whether it knows the key's digest. Callers send
// the key only to a vault of ACCESS_PROTOCOL or newer; after an access denial they
// re-probe once and try again. One instance per agent socket in this process, so every
// door of the vault (agent, relay, forwarder, mail) shares it. The key lives in a
// private field: it never shows in an inspected or serialised instance.
//
// An unusable key file never stops the server: the instance then has no key, `problem`
// names the non-secret reason (vault-access-key.js), and each refresh() tries to read
// the key again, so a repaired folder recovers without a restart.
import path from "node:path";
import { VaultClient } from "./vault-client.js";
import { accessKeyFolder, ensureAccessKey } from "./vault-access-key.js";
import { ACCESS_PROTOCOL } from "./vault-access-wire.js";

const isAccessDenied = (error) => error?.code === "SSH_VAULT_ACCESS_DENIED";

export class VaultAccess {
  #key = null;
  #client;
  #log;
  #probe = null;

  constructor({
    dataDir,
    socket,
    client = (socket) => new VaultClient({ socket }),
    log = console,
  }) {
    this.dataDir = path.resolve(dataDir);
    this.socket = socket;
    this.#client = client;
    this.#log = log;
    this.protocol = null;
    this.digestKnown = null;
    this.refused = false;
    /** null, or the reason the key file is unusable (no path, no content). */
    this.problem = null;
    this.#load();
  }

  // Reads or makes the key; on failure keeps none and logs each new reason once.
  #load() {
    try {
      this.#key = ensureAccessKey(this.dataDir);
      this.problem = null;
    } catch (error) {
      this.#key = null;
      const reason = error?.reason ?? "read-failed";
      if (reason !== this.problem)
        this.#log.warn?.(
          `The vault access key in ${accessKeyFolder(this.dataDir)} is unusable (${reason})`,
        );
      this.problem = reason;
    }
  }

  /** The key for a vault that requires it; null (send unkeyed) otherwise. */
  key() {
    return Number.isInteger(this.protocol) && this.protocol >= ACCESS_PROTOCOL
      ? this.#key
      : null;
  }

  observe(info) {
    this.protocol = info.version;
    this.digestKnown = info.digestKnown ?? null;
  }

  /** One version probe at a time; concurrent callers share it. */
  refresh() {
    this.#probe ??= (async () => {
      try {
        if (this.problem) this.#load();
        const info = await this.#client(this.socket).versionInfo();
        this.observe(info);
        return info;
      } finally {
        this.#probe = null;
      }
    })();
    return this.#probe;
  }

  async run(attempt, { isAccessProblem = isAccessDenied } = {}) {
    let result;
    try {
      result = await attempt(this.key());
    } catch (error) {
      if (!isAccessProblem(error)) throw error;
      await this.refresh();
      try {
        result = await attempt(this.key());
      } catch (again) {
        if (isAccessProblem(again)) this.refused = true;
        throw again;
      }
    }
    this.refused = false;
    return result;
  }
}

const registry = new Map();
const doorSuffixes = [".relay.sock", ".http.sock", ".mail.sock"];

/** The process's one VaultAccess for an agent socket; `dataDir` makes the first one. */
export function vaultAccessFor(agentSocket, { dataDir, log } = {}) {
  let access = registry.get(agentSocket);
  if (access) return access;
  if (typeof agentSocket !== "string" || typeof dataDir !== "string")
    throw new TypeError("A vault access needs an agent socket and a data folder");
  access = new VaultAccess({ dataDir, socket: agentSocket, log });
  registry.set(agentSocket, access);
  return access;
}

/** The registered VaultAccess of an agent socket or one of its door sockets, or null. */
export function accessForSocket(socket) {
  if (typeof socket !== "string") return null;
  const own = registry.get(socket);
  if (own) return own;
  const suffix = doorSuffixes.find((s) => socket.endsWith(s));
  if (!suffix) return null;
  return registry.get(`${socket.slice(0, -suffix.length)}.sock`) ?? null;
}

/** Drops the registered instance of an agent socket (tests). */
export function forgetVaultAccess(agentSocket) {
  registry.delete(agentSocket);
}
