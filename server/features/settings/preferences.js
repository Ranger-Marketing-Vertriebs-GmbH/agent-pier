import { serverMessages } from "../../lib/i18n/de.js";
import fs from "node:fs/promises";
import path from "node:path";
import { readJSON, writePrivate, problem } from "../../lib/storage.js";
import {
  defaultBaseUrl,
  directorySettings,
  normaliseBaseUrl,
} from "../mcp-directory/directory-settings.js";
import { cliDefinition, isCodingCli } from "../clis/catalog.js";

export class Preferences {
  constructor({ dataDir, home, accounts }) {
    this.accounts = accounts;
    this.home = home;
    this.file = path.join(dataDir, "preferences.json");
    const saved = readJSON(this.file, {});
    if (
      !saved ||
      typeof saved !== "object" ||
      Array.isArray(saved) ||
      (saved.defaultCwd !== undefined &&
        (typeof saved.defaultCwd !== "string" || !path.isAbsolute(saved.defaultCwd)))
    )
      throw problem(serverMessages.settings.invalidSavedPreferences);
    this.value = saved;
  }
  get() {
    const accounts = this.accounts?.list() || [];
    const defaultAccountIds = Object.fromEntries(
      Object.entries(this.value.defaultAccountIds || {}).filter(([tool, id]) =>
        accounts.some((account) => this.eligible(account, tool) && account.id === id),
      ),
    );
    return {
      defaultCwd: this.value.defaultCwd || this.home,
      defaultAccountIds,
      autoResumeInterrupted: this.value.autoResumeInterrupted !== false,
      sessionsUseOwnSshAgent: this.value.sessionsUseOwnSshAgent !== false,
      mcpDirectory: directorySettings(this.value.mcpDirectory),
    };
  }
  eligible(account, tool) {
    return (
      isCodingCli(tool) &&
      account.tool === tool &&
      ["local", "managed"].includes(account.kind) &&
      !account.provider &&
      !account.internal
    );
  }
  accountDefaults(changes) {
    if (!changes || typeof changes !== "object" || Array.isArray(changes))
      throw problem(serverMessages.settings.invalidDefaultAccounts);
    const next = { ...this.get().defaultAccountIds };
    for (const [tool, id] of Object.entries(changes)) {
      if (!isCodingCli(tool))
        throw problem(serverMessages.settings.defaultAccountRequiresCodingCli);
      if (id === null) {
        delete next[tool];
        continue;
      }
      const account = this.accounts?.list().find((account) => account.id === id);
      if (!account || !this.eligible(account, tool))
        throw problem(serverMessages.settings.nativeDefaultAccountRequired);
      next[tool] = id;
    }
    return next;
  }
  async update(body) {
    if (
      !body ||
      typeof body !== "object" ||
      Array.isArray(body) ||
      Object.keys(body).some(
        (key) =>
          ![
            "defaultCwd",
            "defaultAccountIds",
            "autoResumeInterrupted",
            "sessionsUseOwnSshAgent",
            "mcpDirectory",
          ].includes(key),
      )
    )
      throw problem(serverMessages.settings.invalidPreferences);
    for (const key of ["autoResumeInterrupted", "sessionsUseOwnSshAgent"])
      if (Object.hasOwn(body, key) && typeof body[key] !== "boolean")
        throw problem(serverMessages.settings.invalidPreferences);
    const mcpDirectory = Object.hasOwn(body, "mcpDirectory")
      ? this.directoryChange(body.mcpDirectory)
      : undefined;
    const defaultCwd = Object.hasOwn(body, "defaultCwd")
      ? await this.directory(body.defaultCwd)
      : undefined;
    // Merge after asynchronous path validation so concurrent preference writes survive.
    const next = { ...this.value };
    if (Object.hasOwn(body, "defaultAccountIds"))
      next.defaultAccountIds = this.accountDefaults(body.defaultAccountIds);
    if (Object.hasOwn(body, "autoResumeInterrupted"))
      next.autoResumeInterrupted = body.autoResumeInterrupted;
    if (Object.hasOwn(body, "sessionsUseOwnSshAgent"))
      next.sessionsUseOwnSshAgent = body.sessionsUseOwnSshAgent;
    if (defaultCwd !== undefined) next.defaultCwd = defaultCwd;
    if (mcpDirectory) next.mcpDirectory = mcpDirectory;
    writePrivate(this.file, next);
    this.value = next;
    return this.get();
  }
  /**
   * The launch mode the owner last started an interactive coding session with for
   * `tool` (sessions.js), or null; mods start sessions with it (mod-host-api.js).
   */
  lastLaunchMode(tool) {
    const mode = isCodingCli(tool) ? this.value.lastLaunchModes?.[tool] : undefined;
    return typeof mode === "string" &&
      Object.hasOwn(cliDefinition(tool).launchModes, mode)
      ? mode
      : null;
  }
  rememberLaunchMode(tool, mode) {
    if (!isCodingCli(tool) || !Object.hasOwn(cliDefinition(tool).launchModes, mode))
      return;
    if (this.lastLaunchMode(tool) === mode) return;
    const next = {
      ...this.value,
      lastLaunchModes: { ...this.value.lastLaunchModes, [tool]: mode },
    };
    writePrivate(this.file, next);
    this.value = next;
  }
  /** `{ enabled?, baseUrl? }` merged onto the stored setting; `baseUrl: null` resets it. */
  directoryChange(change) {
    if (
      !change ||
      typeof change !== "object" ||
      Array.isArray(change) ||
      Object.keys(change).some((key) => !["enabled", "baseUrl"].includes(key)) ||
      (Object.hasOwn(change, "enabled") && typeof change.enabled !== "boolean")
    )
      throw problem(serverMessages.settings.invalidPreferences);
    const current = directorySettings(this.value.mcpDirectory);
    const enabled = change.enabled ?? current.enabled;
    const baseUrl =
      change.baseUrl === undefined
        ? current.baseUrl
        : change.baseUrl === null
          ? defaultBaseUrl
          : normaliseBaseUrl(change.baseUrl);
    // The default is not stored, so the setting follows it if it ever moves.
    return baseUrl === defaultBaseUrl ? { enabled } : { enabled, baseUrl };
  }
  async directory(value) {
    if (
      typeof value !== "string" ||
      !value.trim() ||
      value.length > 4096 ||
      /[\x00-\x1f\x7f]/.test(value)
    )
      throw problem(serverMessages.common.workingDirectoryRequired);
    const input =
      value === "~"
        ? this.home
        : value.startsWith("~/")
          ? path.join(this.home, value.slice(2))
          : value;
    if (!path.isAbsolute(input))
      throw problem(serverMessages.common.absoluteDirectoryRequired);
    let defaultCwd;
    try {
      defaultCwd = await fs.realpath(input);
      if (!(await fs.stat(defaultCwd)).isDirectory()) throw Error();
    } catch {
      throw problem(serverMessages.common.workingDirectoryUnavailable);
    }
    return defaultCwd;
  }
}
