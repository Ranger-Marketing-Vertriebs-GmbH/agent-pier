// The installed Claude Code in AgentPier's own launch: a fixture app with its private
// tmux server, a disposable account and a loopback Messages API (anthropic-mock.js).
// Signed out: the key is the mock's, and no file of the owner is read.
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { stripVTControlCharacters } from "node:util";
import { anthropicMock } from "./anthropic-mock.js";
import { applicationFixture } from "./application.js";
import { installedClis, isolatedHome } from "./cli-contract.js";
import { parseCliVersion } from "../../server/features/tools/cli-version.js";
import { execFileSync } from "node:child_process";

const key = "sk-ant-api03-agentpier-contract-mock-0000000000000000000000";

/** Polls until `check()` is truthy; `what()` describes the state of a timeout. */
export async function until(check, what = () => "a condition", timeout = 30000) {
  for (const deadline = Date.now() + timeout; Date.now() < deadline;) {
    const value = await check();
    if (value) return value;
    await new Promise((resolve) => setTimeout(resolve, 50));
  }
  assert.fail(`timed out waiting for ${await what()}`);
}

/**
 * One running session of a real Claude Code: `{ app, session, api, version, screen() }`.
 * `mod: false` launches it without AgentPier's bridge mod (an unknown version).
 */
export async function realClaude(t, { mock = {}, mod = true, launch = {} } = {}) {
  const claude = installedClis().claude;
  // Stops first, folders last: hooks run in the order they were added.
  const cleanups = [];
  const f = await applicationFixture(t);
  t.after(async () => {
    for (const cleanup of cleanups.reverse()) await cleanup();
  });
  const isolated = isolatedHome({ after: (cleanup) => cleanups.push(cleanup) });
  const api = await anthropicMock(mock);
  cleanups.push(() => api.close());
  const version = parseCliVersion(
    execFileSync(claude, ["--version"], { env: isolated.env, encoding: "utf8" }),
  );
  const app = f.application;
  const account = app.accounts.create({ name: "Real", tool: "claude" });
  const config = app.accounts.environment(account.id).CLAUDE_CONFIG_DIR;
  fs.mkdirSync(config, { recursive: true });
  fs.writeFileSync(
    path.join(config, ".claude.json"),
    JSON.stringify({
      hasCompletedOnboarding: true,
      theme: "dark",
      customApiKeyResponses: { approved: [key.slice(-20)], rejected: [] },
      projects: { [f.project]: { hasTrustDialogAccepted: true } },
    }),
  );
  const command = app.accounts.command.bind(app.accounts);
  app.accounts.command = async (id, _binaries, login, mode, options) => {
    const made = await command(id, { claude }, login, mode, {
      ...options,
      cliVersion: version,
    });
    if (!mod) delete made.cliVersion;
    Object.assign(made.env, {
      PATH: isolated.env.PATH,
      BROWSER: isolated.env.BROWSER,
      ANTHROPIC_BASE_URL: api.url,
      ANTHROPIC_API_KEY: key,
      CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC: "1",
      DISABLE_AUTOUPDATER: "1",
      TERM: "xterm-256color",
    });
    made.args.push("--model", "claude-sonnet-4-5");
    return made;
  };
  const session = await app.launch({
    accountId: account.id,
    cwd: f.project,
    agentbus: false,
    ...launch,
  });
  const screen = async () =>
    stripVTControlCharacters(
      await app.sessions.tmux([
        "capture-pane",
        "-p",
        "-t",
        `${app.sessions.target(session.id)}:0.0`,
      ]),
    );
  const shown = async () => `the screen; it shows:\n${await screen()}`;
  await until(async () => /\? for shortcuts/.test(await screen()), shown, 60000);
  if (mod) await until(() => app.claudeCommands?.connected(session.id) ?? true, shown);
  return { ...f, app, session, api, version, screen, shown };
}
