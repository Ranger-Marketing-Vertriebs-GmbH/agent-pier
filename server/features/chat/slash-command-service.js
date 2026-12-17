import fs from "node:fs/promises";
import path from "node:path";
import { serverMessages } from "../../lib/i18n/de.js";
import { problem } from "../../lib/storage.js";
import { DiscoveryScan } from "./slash-discovery-files.js";
import { cliDriver } from "../clis/drivers.js";
import { isCodingCli } from "../clis/catalog.js";

// The slash commands a session's CLI offers beyond its built-ins (the chat keeps the
// built-in list itself). Discovery reads the account's config folder and the session's
// project folder; a result is reused until one of the paths it read changes.

/** One discovery without a cache: the deduplicated entries and the paths it read. */
export async function discoverSlashCommands({ tool, env, cwd }) {
  if (!isCodingCli(tool) || !env?.HOME) return { commands: [], watched: [] };
  const scan = new DiscoveryScan();
  await cliDriver(tool).history.slashCommands(
    scan,
    env,
    typeof cwd === "string" && path.isAbsolute(cwd) ? cwd : null,
  );
  const seen = new Set();
  const commands = scan.entries.filter((entry) => {
    const key = entry.name.toLowerCase();
    if (seen.has(key)) return false;
    seen.add(key);
    return true;
  });
  return { commands, watched: [...scan.watched] };
}

async function signature(paths) {
  const parts = await Promise.all(
    paths.map((file) =>
      fs.stat(file).then(
        (stat) => `${stat.mtimeMs}:${stat.size}`,
        () => "-",
      ),
    ),
  );
  return parts.join("|");
}

export class SlashCommandService {
  constructor({
    sessions,
    accounts,
    now = Date.now,
    recheckMs = 3000,
    maxAgeMs = 5 * 60 * 1000,
    maxEntries = 64,
  }) {
    Object.assign(this, { sessions, accounts, now, recheckMs, maxAgeMs, maxEntries });
    this.cache = new Map();
    this.pending = new Map();
    // Chat input types a discovered command whose arguments span lines
    // (session-chat-input.js); built-ins stay pasted text.
    if (sessions) sessions.customCommand = (session, name) => this.offers(session, name);
  }
  /** The discovered commands of a running coding-CLI session. */
  async list(sessionId) {
    return this.discovered(await this.sessions.get(sessionId));
  }
  discovered(session) {
    if (!isCodingCli(session.tool) || session.purpose === "login")
      throw problem(serverMessages.chat.slashCommandsUnavailable, 409);
    const account = this.accounts.get(session.accountId);
    if (account.tool !== session.tool)
      throw problem(serverMessages.chat.sessionToolMismatch);
    const key = JSON.stringify([session.tool, account.id, session.cwd || ""]);
    if (this.pending.has(key)) return this.pending.get(key);
    const work = this.read(key, () => ({
      tool: session.tool,
      env: this.accounts.environment(account.id),
      cwd: session.cwd,
    })).finally(() => this.pending.delete(key));
    this.pending.set(key, work);
    return work;
  }
  /**
   * Whether `name` is a discovered command of `session`; false when unreadable. It
   * takes the session itself: chat input asks while it holds the session's lock.
   */
  async offers(session, name) {
    try {
      const { commands } = await this.discovered(session);
      return commands.some(
        (command) => command.name.toLowerCase() === name.toLowerCase(),
      );
    } catch {
      return false;
    }
  }
  async read(key, input) {
    const now = this.now();
    const cached = this.cache.get(key);
    if (cached && now - cached.at < this.maxAgeMs) {
      if (now - cached.checkedAt < this.recheckMs) return cached.value;
      if ((await signature(cached.watched)) === cached.signature) {
        cached.checkedAt = now;
        return cached.value;
      }
    }
    const { tool, env, cwd } = input();
    const { commands, watched } = await discoverSlashCommands({ tool, env, cwd });
    const value = { tool, commands };
    this.cache.delete(key);
    this.cache.set(key, {
      at: now,
      checkedAt: now,
      watched,
      signature: await signature(watched),
      value,
    });
    while (this.cache.size > this.maxEntries)
      this.cache.delete(this.cache.keys().next().value);
    return value;
  }
}
