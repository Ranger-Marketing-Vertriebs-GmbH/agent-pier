// The folder of the login check (login-check.mjs): per CLI the check's own login, and
// nothing else a run leaves behind, the last result, its log and the last version that
// passed. The temporary AgentPier keeps its data in `<folder>/<cli>/data`, so the CLI
// renews the login in place and a run that is killed loses nothing of it; everything
// else in there goes before and after each run.
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { stringify } from "smol-toml";
import { CODEX_FILE_CREDENTIAL_STORES } from "../../server/features/providers/codex-credential-stores.js";
import {
  privateDirectory,
  privateFolder,
  readJSON,
  writePrivate,
  writePrivateText,
} from "../../server/lib/storage.js";

export const DEFAULT_FOLDER = ".agentpier-login-check";
/** Marks a folder as the check's own and holds the last version that passed per CLI. */
const STATE = "login-check.json";
export const accountId = (cli) => `login-check-${cli}`;

/** The file each CLI keeps its login in, below the config folder of the account. */
const loginFiles = { claude: ".credentials.json", codex: "auth.json" };
export const CHECKED_CLIS = Object.keys(loginFiles);

/** `folder` with the links of its existing parents resolved. */
function physical(folder) {
  const missing = [];
  let current = path.resolve(folder);
  for (;;)
    try {
      return path.join(fs.realpathSync(current), ...missing);
    } catch {
      missing.unshift(path.basename(current));
      current = path.dirname(current);
    }
}
const inside = (parent, child) =>
  child === parent || child.startsWith(parent.endsWith("/") ? parent : `${parent}/`);

/**
 * Opens `folder` (mode 0700), created when missing. Refuses a place where the CLIs,
 * AgentPier or the checkout keep their data, and a folder with other content.
 */
export function openFolder(folder, { home = os.homedir(), checkout }) {
  const target = physical(folder);
  const taken = [
    checkout,
    ...[".claude", ".codex", ".config", ".local", ".agentpier"].map((name) =>
      path.join(home, name),
    ),
    path.join(home, "Library"),
  ].map(physical);
  const refused = (why) => new Error(`The folder ${target} ${why}`);
  if (taken.some((other) => inside(other, target)) || inside(target, physical(home)))
    throw refused("belongs to something else; choose one for the login check alone.");
  const found = fs.existsSync(target) ? fs.readdirSync(target) : [];
  if (found.length && !found.includes(STATE))
    throw refused("is not empty and not the login check's; choose another one.");
  privateDirectory(target);
  const state = path.join(target, STATE);
  if (!fs.existsSync(state)) writePrivate(state, { passed: {} });
  return target;
}

/** Where everything of `cli` lies in the opened `folder`. */
export function places(folder, cli) {
  const root = path.join(folder, cli);
  const data = path.join(root, "data");
  const profile = path.join(data, "profiles", accountId(cli));
  const config = path.join(profile, cli);
  return {
    root,
    data,
    profile,
    config,
    login: path.join(config, loginFiles[cli]),
    lock: path.join(folder, `${cli}.lock`),
    log: path.join(folder, `${cli}.log`),
    result: path.join(folder, `${cli}-result.json`),
    state: path.join(folder, STATE),
  };
}

/** The variables that give a CLI the account's folder, as AgentPier sets them. */
export const loginEnvironment = (cli, config) =>
  cli === "claude"
    ? { CLAUDE_CONFIG_DIR: config, CLAUDE_SECURESTORAGE_CONFIG_DIR: config }
    : { CODEX_HOME: config };

/** Whether a login was stored at all; what it holds is never read here. */
export function hasLogin({ login }) {
  const info = fs.lstatSync(login, { throwIfNoEntry: false });
  return !!info?.isFile() && info.size > 2;
}

/**
 * Runs `signIn` while the login there is lies beside its place, and puts it back when
 * that fails: Codex deletes the one it finds before the new sign-in is complete.
 */
export async function replaceLogin(place, signIn) {
  const aside = `${place.login}.before`;
  const had = hasLogin(place);
  if (had) fs.renameSync(place.login, aside);
  try {
    await signIn();
  } catch (error) {
    if (had) fs.renameSync(aside, place.login);
    throw error;
  }
  if (had) fs.rmSync(aside);
}

/** Removes everything from `folder` except the entry `keep`. */
function keepOnly(folder, keep) {
  if (!fs.lstatSync(folder, { throwIfNoEntry: false })) return;
  privateFolder(folder);
  for (const name of fs.readdirSync(folder))
    if (!keep.includes(name))
      fs.rmSync(path.join(folder, name), {
        recursive: true,
        force: true,
        maxRetries: 5,
        retryDelay: 100,
      });
}

/** Claude Code's own record of who is signed in; the rest of the file is history. */
function trimClaude(config) {
  const file = path.join(config, ".claude.json");
  let oauthAccount;
  try {
    ({ oauthAccount } = JSON.parse(fs.readFileSync(file, "utf8")));
  } catch {
    // Missing or cut off: the login itself is in the other file.
  }
  // Signed in with `claude auth login`, its first-run questions were never asked.
  const kept = { ...(oauthAccount && { oauthAccount }), hasCompletedOnboarding: true };
  writePrivate(file, { ...kept, theme: "dark" });
}

/** Removes what a run left, also one that was killed: only the login stays. */
export function prune(cli, { root, data, profile, config, login }) {
  if (!fs.existsSync(root)) return;
  const steps = [root, data, path.dirname(profile), profile, config];
  steps.forEach((folder, index) => {
    const next = steps[index + 1];
    keepOnly(
      folder,
      next ? [path.basename(next)] : [path.basename(login), ".claude.json"],
    );
  });
  if (cli === "claude" && fs.existsSync(config)) trimClaude(config);
}

/**
 * The account's folder as a run or a sign-in starts with it: the login, and settings
 * that keep the login in it, the release as it is and the turns small. `settings` are
 * more of the same, for the tests of this check.
 */
export function prepareAccount(cli, place, { project, settings = {} } = {}) {
  prune(cli, place);
  for (const folder of [place.root, place.data, path.dirname(place.profile)])
    privateDirectory(folder);
  for (const folder of [place.profile, place.config]) privateDirectory(folder);
  if (cli === "claude") {
    trimClaude(place.config);
    writePrivate(path.join(place.config, "settings.json"), {
      env: { DISABLE_AUTOUPDATER: "1", ...settings },
      // A plan may start in auto mode, which asks for no approval.
      permissions: { defaultMode: "default" },
    });
    return;
  }
  writePrivateText(
    path.join(place.config, "config.toml"),
    stringify({
      ...CODEX_FILE_CREDENTIAL_STORES,
      check_for_update_on_startup: false,
      model_reasoning_effort: "low",
      ...settings,
      ...(project ? { projects: { [project]: { trust_level: "trusted" } } } : {}),
    }),
  );
}

/** Makes the account known to an AgentPier that starts on `data`. */
export function registerAccount(cli, { data }) {
  const account = { id: accountId(cli), name: "Login check", tool: cli, kind: "managed" };
  writePrivate(path.join(data, "accounts.json"), [
    { ...account, hasSecret: false, createdAt: new Date().toISOString() },
  ]);
}

const running = (pid) => {
  try {
    return process.kill(pid, 0);
  } catch (error) {
    return error.code === "EPERM";
  }
};

/**
 * Takes the lock of one CLI: two runs would renew and overwrite one login. Returns
 * `{ previous, release }`, `previous` being what a run that was killed noted, or null
 * while another run holds it.
 */
export function lock(file, note) {
  let previous = null;
  for (let tries = 0; tries < 3; tries++)
    try {
      fs.writeFileSync(file, JSON.stringify({ pid: process.pid, ...note }), {
        flag: "wx",
        mode: 0o600,
      });
      return { previous, release: () => fs.rmSync(file, { force: true }) };
    } catch (error) {
      if (error.code !== "EEXIST") throw error;
      try {
        previous = JSON.parse(fs.readFileSync(file, "utf8"));
      } catch {
        previous = {};
      }
      if (Number.isInteger(previous?.pid) && running(previous.pid)) return null;
      fs.rmSync(file, { force: true });
    }
  return null;
}

/** Whether `version` already passed with this `commit` of the checkout. */
export function alreadyPassed({ state }, cli, version, commit) {
  const passed = readJSON(state, {}).passed?.[cli];
  return !!commit && passed?.version === version && passed.commit === commit;
}

export function rememberPassed({ state }, cli, version, commit) {
  const { passed } = readJSON(state, {});
  writePrivate(state, { passed: { ...passed, [cli]: { version, commit } } });
}
