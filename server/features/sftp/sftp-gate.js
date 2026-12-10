import { isSftpProblem, sftpProblem } from "./sftp-errors.js";

export const AUTHORIZE_EVERY_MS = 2000;
/** Unknown authorize answers in a row that end the work (with that error, not revoked). */
export const MAX_UNKNOWN_ANSWERS = 3;
/** How long check() reuses an allowed answer; a denial or unknown answer never. */
export const ALLOWED_REUSE_MS = 1000;
// The server's answers that say nothing about the grant: busy, or not reachable.
const unknownCodes = new Set(["SSH_UNAVAILABLE", "SSH_BUSY"]);

/** The stable code for an error a transfer or delete stopped on. */
export function problemCode(error) {
  if (isSftpProblem(error)) return error.code;
  if (unknownCodes.has(error?.code)) return error.code;
  if (error?.status === 403) return "SFTP_PATH_REFUSED";
  if (error?.code === "EISDIR" || error?.code === "ENOTDIR") return "SFTP_TYPE_CONFLICT";
  if (error?.code === "EACCES" || error?.code === "EPERM") return "SFTP_PERMISSION";
  return "SFTP_FAILED";
}

/**
 * Stops a running transfer or delete: the caller's `signal` cancels, and
 * `stillAuthorized` — awaited by `check()` before each step and every `everyMs`
 * meanwhile — revokes when it answers false. A throw is an unknown answer (the server
 * busy or out of reach): the work goes on, and only MAX_UNKNOWN_ANSWERS in a row end
 * it as failed with that error. `signal` aborts the work.
 */
export class SftpGate {
  #controller = new AbortController();
  #outer;
  #cancel = () => this.stop("cancelled");
  #timer = null;
  #stillAuthorized;
  #unknown = 0;
  #failure = null;
  #allowedAt = -Infinity;
  #now;
  ended = null;

  constructor({
    signal,
    stillAuthorized,
    everyMs = AUTHORIZE_EVERY_MS,
    now = Date.now,
  } = {}) {
    this.#outer = signal;
    this.#now = now;
    this.#stillAuthorized = stillAuthorized;
    if (signal?.aborted) this.#cancel();
    signal?.addEventListener("abort", this.#cancel, { once: true });
    if (!stillAuthorized) return;
    let checking = false;
    this.#timer = setInterval(async () => {
      if (checking || this.ended) return;
      checking = true;
      await this.#ask();
      checking = false;
    }, everyMs);
    this.#timer.unref?.();
  }

  get signal() {
    return this.#controller.signal;
  }

  stop(state) {
    if (this.ended) return;
    this.ended = state;
    this.#controller.abort(sftpProblem("SFTP_CANCELLED"));
  }

  async #ask() {
    let allowed;
    try {
      allowed = Boolean(await this.#stillAuthorized());
    } catch (error) {
      this.#allowedAt = -Infinity;
      this.#unknown += 1;
      if (this.#unknown < MAX_UNKNOWN_ANSWERS) return;
      this.#failure = error;
      this.stop("failed");
      return;
    }
    this.#unknown = 0;
    this.#allowedAt = allowed ? this.#now() : -Infinity;
    if (!allowed) this.stop("revoked");
  }

  /**
   * Before each step: throws once cancelled or no longer authorized. An allowed answer
   * younger than ALLOWED_REUSE_MS is reused, so many small files ask once a second.
   */
  async check() {
    this.signal.throwIfAborted();
    const fresh = this.#now() - this.#allowedAt < ALLOWED_REUSE_MS;
    if (this.#stillAuthorized && !fresh) await this.#ask();
    this.signal.throwIfAborted();
  }

  /** The end state and code for an error the work stopped on. */
  outcome(error) {
    if (this.ended === "cancelled") return { state: "cancelled", code: "SFTP_CANCELLED" };
    if (this.ended === "revoked") return { state: "revoked" };
    if (this.ended === "failed")
      return { state: "failed", code: problemCode(this.#failure) };
    return { state: "failed", code: problemCode(error) };
  }

  close() {
    clearInterval(this.#timer);
    this.#outer?.removeEventListener("abort", this.#cancel);
  }
}
