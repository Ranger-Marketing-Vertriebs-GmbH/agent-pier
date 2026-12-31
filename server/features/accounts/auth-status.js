import { CODING_CLI_IDS, cliDefinition } from "../clis/catalog.js";
import { cliDriver } from "../clis/drivers.js";
import { runStatusCommand } from "./status-command.js";

// CLI status probes that run at once across accounts; more wait their turn.
export const MAX_AUTH_PROBES = 3;
export const statusArgs = Object.fromEntries(
  [...CODING_CLI_IDS].sort().map((id) => [id, cliDefinition(id).authStatusArgs]),
);

/** Whether the account's own CLI reports a sign-in: no provider and no stored key. */
export const reportsAuthStatus = (account) =>
  Object.hasOwn(statusArgs, account.tool) && !account.provider && !account.hasSecret;

/** Read native authentication state without exposing the CLI's credential metadata. */
export class AccountAuthStatus {
  constructor({ accounts, tools, home, timeout = 6000 }) {
    Object.assign(this, { accounts, tools, home, timeout });
    this.cache = new Map();
    this.pending = new Map();
    this.controller = new AbortController();
    // The status commands that are running.
    this.commands = new Set();
    // Raised by forget() (of every account, or of one in `generations`): a probe
    // started before it never fills the cache; other accounts' probes still do.
    this.generation = 0;
    this.generations = new Map();
    this.running = 0;
    this.queued = [];
  }
  /** The sign-in state as browsers get it, without `plan`. */
  async get(id) {
    const { plan: _plan, ...status } = await this.login(id);
    return status;
  }
  /** The sign-in state and whether the login belongs to a plan, for the server only. */
  async login(id) {
    const account = this.accounts.get(id);
    if (!reportsAuthStatus(account)) return { state: "unsupported", plan: false };
    const cached = this.cache.get(id);
    if (cached && Date.now() - cached.checkedAt < 10000) return cached;
    if (this.pending.has(id)) return this.pending.get(id);
    const pending = this.probe(account).finally(() => {
      if (this.pending.get(id) === pending) this.pending.delete(id);
    });
    this.pending.set(id, pending);
    return pending;
  }
  /** What a probe of `id` started now must still match to fill the cache. */
  stamp(id) {
    return `${this.generation}:${this.generations.get(id) || 0}`;
  }
  async probe(account) {
    const generation = this.stamp(account.id);
    await this.slot();
    try {
      return await this.run(account, generation);
    } finally {
      this.release();
    }
  }
  slot() {
    if (this.running < MAX_AUTH_PROBES) {
      this.running += 1;
      return Promise.resolve();
    }
    return new Promise((resolve) => this.queued.push(resolve));
  }
  release() {
    const next = this.queued.shift();
    if (next) next();
    else this.running -= 1;
  }
  async run(account, generation) {
    const result = { state: "unknown", plan: false, checkedAt: Date.now() };
    if (this.controller.signal.aborted) return result;
    const tool = this.tools().find(
      (entry) => entry.id === account.tool && entry.installed,
    );
    if (!tool) return result;
    const driver = cliDriver(account.tool);
    try {
      await this.accounts.settleLogin?.(account.id);
      const args = [
        ...this.accounts.credentialArgs(account.id),
        ...statusArgs[account.tool],
      ];
      const env = await this.accounts.runEnvironment(account.id, tool.path);
      const command = runStatusCommand(tool.path, args, {
        env: driver.readEnvironment?.(env, this.accounts.dataDir) ?? env,
        cwd: this.home,
        timeout: this.timeout,
        signal: this.controller.signal,
      });
      this.commands.add(command);
      const { stdout, stderr, exitCode } = await command.finally(() =>
        this.commands.delete(command),
      );
      if (exitCode !== 0 && exitCode !== 1) return result;
      const { signedIn, state } = driver.parseAuthStatus(stdout, exitCode, stderr);
      result.plan = signedIn && !!driver.planLimits?.planLogin(stdout, stderr);
      result.state = state;
      if (result.state === "unauthenticated" && driver.storedCredential?.(env, this.home))
        result.state = "authenticated";
    } catch {
      // A missing binary, unknown CLI version or timeout is not a logout result.
      return result;
    }
    if (generation !== this.stamp(account.id)) return result;
    if (this.cache.size >= 1000) this.cache.clear();
    this.cache.set(account.id, result);
    return result;
  }
  /**
   * Drops the cached state and the running probe of `id` (of every account without
   * one): the next read probes anew, and a probe already running fills no cache.
   */
  forget(id) {
    // Every account, or the per-account stamps grew past their bound.
    if (id === undefined || this.generations.size >= 1000) {
      this.generation += 1;
      this.generations.clear();
    }
    if (id === undefined) {
      this.cache.clear();
      this.pending.clear();
    } else {
      this.generations.set(id, (this.generations.get(id) || 0) + 1);
      this.cache.delete(id);
      this.pending.delete(id);
    }
  }
  /** Ends the running status commands and starts no other; settles once they are gone. */
  async close() {
    this.controller.abort();
    this.cache.clear();
    await Promise.allSettled(this.commands);
  }
}
