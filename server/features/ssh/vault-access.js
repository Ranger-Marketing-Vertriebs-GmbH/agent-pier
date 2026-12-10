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
//
// `onChange`, when set (vault-status.js), runs whenever `protocol`, `digestKnown`,
// `refused` or `problem` changes, so the status can push what the owner must do.
import path from "node:path";
import { VaultClient } from "./vault-client.js";
import { accessKeyFolder, ensureAccessKey } from "./vault-access-key.js";
import { ACCESS_DENIED, ACCESS_PROTOCOL } from "./vault-access-wire.js";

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
    this.onChange = null;
    this.#load();
  }

  #state() {
    return [this.protocol, this.digestKnown, this.refused, this.problem].join("|");
  }

  // Runs `change` and tells `onChange` when it altered the visible state.
  #changing(change) {
    const before = this.#state();
    try {
      return change();
    } finally {
      if (this.#state() !== before)
        try {
          this.onChange?.();
        } catch {
          // A listener never fails a vault request.
        }
    }
  }

  /**
   * What stands between this installation and a vault that requires the key, or null:
   * "key-unusable" (the key file cannot be used: `problem`), "key-unknown" (a vault of
   * ACCESS_PROTOCOL or newer has no digest for this instance) or "key-refused" (it has
   * one, but not of this key: the key file was replaced, by deleting it so that a new
   * one was made, or by putting a restored or another installation's data directory in
   * place of the enrolled one).
   */
  standing() {
    if (this.problem) return "key-unusable";
    if (!Number.isInteger(this.protocol) || this.protocol < ACCESS_PROTOCOL) return null;
    if (this.digestKnown === false) return "key-unknown";
    return this.refused ? "key-refused" : null;
  }

  // Reads or makes the key; on failure keeps none and logs each new reason once.
  #load() {
    this.#changing(() => this.#read());
  }

  #read() {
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
    this.#changing(() => {
      this.protocol = info.version;
      this.digestKnown = info.digestKnown ?? null;
    });
  }

  /** One version probe at a time; concurrent callers share it. */
  refresh() {
    this.#probe ??= (async () => {
      try {
        // Yields first: a synchronous throw below must clear the probe only after it
        // was stored, or the failed probe would stay cached.
        await null;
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

  /**
   * `attempt(key)`, once more after a re-probe when it fails with an access problem.
   * `refused` is set only when the last failure `isDenial` (the vault refused the key),
   * never for another access problem such as a keyed request the vault read as
   * malformed; a success clears it.
   */
  async run(
    attempt,
    { isAccessProblem = isAccessDenied, isDenial = isAccessProblem } = {},
  ) {
    let result;
    try {
      result = await attempt(this.key());
    } catch (error) {
      if (!isAccessProblem(error)) throw error;
      await this.refresh();
      try {
        result = await attempt(this.key());
      } catch (again) {
        if (isDenial(again)) this.#changing(() => (this.refused = true));
        throw again;
      }
    }
    this.#changing(() => (this.refused = false));
    return result;
  }
}

/**
 * Whether a forwarder's failure code (`AgentPier-Vault-Error`) is an access problem: an
 * access denial, or a vault that read a keyed control value or path as malformed (it is
 * older than the protocol the server cached).
 */
export const forwardAccessProblem = (vaultError, keyed) =>
  vaultError === ACCESS_DENIED || (keyed && vaultError === "bad-request");

/** Probes once when nothing was probed yet, so a first request is keyed as it must be. */
export async function accessReady(access) {
  if (access && access.protocol === null) await access.refresh().catch(() => {});
}

const accessProblem = Symbol("access problem");

/**
 * One request of a vault door through `access`: `send(key)` sends it (keyed when `key`
 * is not null) and resolves its answer; `problem(answer, keyed)` says whether the answer
 * is an access problem; `problem(answer, false)` must hold only for a plain denial
 * (forwardAccessProblem does), which alone marks the access `refused`. Then the access
 * is probed again and, only when the request is `replayable`, sent once more after
 * `discard(answer)`; a streamed body is never sent twice. Resolves the last answer.
 * Without `access` the request goes unkeyed.
 */
export async function sendWithAccess(
  access,
  send,
  { problem, replayable = true, discard = () => {} },
) {
  if (!access) return send(null);
  await accessReady(access);
  if (!replayable) {
    const key = access.key();
    const answer = await send(key);
    if (problem(answer, key !== null)) access.refresh().catch(() => {});
    return answer;
  }
  let last;
  try {
    return await access.run(
      async (key) => {
        if (last !== undefined) discard(last);
        last = undefined;
        const answer = await send(key);
        if (!problem(answer, key !== null)) return answer;
        last = answer;
        throw accessProblem;
      },
      {
        isAccessProblem: (error) => error === accessProblem,
        isDenial: (error) =>
          error === accessProblem && last !== undefined && problem(last, false),
      },
    );
  } catch (error) {
    if (last !== undefined) return last;
    throw error;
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
