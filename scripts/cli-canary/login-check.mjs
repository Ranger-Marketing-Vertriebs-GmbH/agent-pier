// Checks one exact release of Claude Code or Codex with a real login, on the computer of
// a person who signed in for it (docs/testing.md, "Login check"); never in CI:
//   node scripts/cli-canary/login-check.mjs --login <claude|codex>
//   node scripts/cli-canary/login-check.mjs --cli <claude|codex> [--version <x.y.z>] [--if-new]
//     [--only <check,...>]
// Exit code 0: passed, 1: the release or AgentPier failed, 2: the check could not run
// (not signed in, login expired, no network, plan limit, this script), 3: nothing failed,
// but a model did not do what a check asked of it. The result file
// and the terminal hold only our own names and the version; what the CLI says goes to a
// private log file in the check's folder.
import { execFileSync, spawn } from "node:child_process";
import { once } from "node:events";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { parseArgs } from "node:util";
import { cliDefinition } from "../../server/features/clis/catalog.js";
import { cliDriver } from "../../server/features/clis/drivers.js";
import {
  codexCredentialStoreArgs,
  codexCredentialStoreConfig,
} from "../../server/features/providers/codex-credential-stores.js";
import { writePrivate } from "../../server/lib/storage.js";
import {
  CHECKED_CLIS,
  DEFAULT_FOLDER,
  alreadyPassed,
  hasLogin,
  lock,
  loginEnvironment,
  openFolder,
  places,
  prepareAccount,
  prune,
  registerAccount,
  rememberPassed,
  replaceLogin,
} from "./login-folder.mjs";
import { cleanUp, startServer } from "./login-server.mjs";
import { runChecks } from "./login-steps.mjs";
import { readRawLimits } from "./login-usage.mjs";
import {
  CHECKS,
  CannotRun,
  REASONS,
  describe,
  exitCode,
  resultOf,
} from "./login-verdict.mjs";
import { isRelease } from "./result-schema.mjs";
import {
  CheckError,
  MINUTE,
  TimeUp,
  createRunner,
  onPath,
  thisSystem,
} from "./runner.mjs";
import { CLIS, resolveVersions } from "./targets.mjs";

const repository = fileURLToPath(new URL("../..", import.meta.url));
const SELECTABLE = Object.keys(CHECKS).filter((name) => name !== "limit-notice");
const USAGE =
  "Usage: login-check.mjs --login <claude|codex> [--version <x.y.z>] [--folder <path>]\n" +
  "       login-check.mjs --cli <claude|codex> [--version <x.y.z>] [--if-new]\n" +
  "                       [--only <check,...>] [--folder <path>]\n" +
  `Checks: ${SELECTABLE.join(", ")}`;
const THROWAWAY = /^\/tmp\/apl-[A-Za-z0-9]{6}$/;
// The way to the network, and nothing that could sign a CLI in.
const NETWORK = ["HTTPS_PROXY", "HTTP_PROXY", "NO_PROXY"]
  .flatMap((name) => [name, name.toLowerCase()])
  .concat("SSL_CERT_FILE", "SSL_CERT_DIR", "NODE_EXTRA_CA_CERTS", "CODEX_CA_CERTIFICATE");
// For the browser the sign-in opens, on Linux.
const DESKTOP = [
  "DISPLAY",
  "WAYLAND_DISPLAY",
  "XAUTHORITY",
  "XDG_RUNTIME_DIR",
  "BROWSER",
];
const pick = (env, names) =>
  Object.fromEntries(names.filter((name) => env[name]).map((name) => [name, env[name]]));

/** The arguments as `{ mode, cli, version, ifNew, only, folder }`; throws the usage. */
export function readArguments(args) {
  const text = { type: "string" };
  let values;
  try {
    ({ values } = parseArgs({
      args,
      options: {
        login: text,
        cli: text,
        version: text,
        folder: text,
        only: text,
        "if-new": { type: "boolean" },
      },
    }));
  } catch (error) {
    throw new Error(`${error.message}\n${USAGE}`, { cause: error });
  }
  const { login, cli, version, folder, "if-new": ifNew = false } = values;
  const chosen = login ?? cli;
  const only = values.only?.split(",") ?? null;
  const wrong =
    (login !== undefined && (cli !== undefined || ifNew || only)) ||
    only?.some((name) => !SELECTABLE.includes(name)) ||
    !CHECKED_CLIS.includes(chosen) ||
    (version !== undefined && !isRelease(version)) ||
    folder === "";
  if (wrong) throw new Error(USAGE);
  return {
    mode: login === undefined ? "check" : "login",
    cli: chosen,
    version,
    ifNew,
    only,
    folder,
  };
}

/** The commit of the checkout, or null with changes in it: what ran has no name then. */
export function checkoutCommit(root = repository) {
  const git = (...args) => execFileSync("git", args, { cwd: root, encoding: "utf8" });
  try {
    return git("status", "--porcelain").trim() ? null : git("rev-parse", "HEAD").trim();
  } catch {
    return null;
  }
}

async function latestOf(cli, log) {
  const [{ version }] = await resolveVersions({ cli, log });
  return version;
}
/** Whether npm can be reached at all; true when that is not known. */
async function registryAnswers(env, registry = "https://registry.npmjs.org") {
  // Node would not go through the proxy npm goes through.
  if (["HTTPS_PROXY", "https_proxy"].some((name) => env[name])) return true;
  try {
    await fetch(registry, { method: "HEAD", signal: AbortSignal.timeout(10_000) });
    return true;
  } catch {
    return false;
  }
}

/** The programs beside the CLI, none of them able to reach the person's own logins. */
function fillTools(tools, cli, callerPath) {
  fs.mkdirSync(tools);
  const tmux = onPath("tmux", callerPath.split(path.delimiter));
  if (!tmux) throw new CannotRun("tmux");
  fs.symlinkSync(fs.realpathSync(tmux), path.join(tools, "tmux"));
  const write = (name, text) => {
    const file = path.join(tools, name);
    fs.writeFileSync(file, text, { mode: 0o755 });
    return file;
  };
  // Found before the person's own ones, which AgentPier looks for outside PATH too.
  const others = [...CLIS.filter((other) => other !== cli), "gh"];
  const placeholders = others.map((name) => write(name, "#!/bin/sh\nexit 1\n"));
  // Told that the keychain holds nothing and takes nothing, Claude Code keeps its login
  // in its config folder (server/features/clis/claude/login-store.js).
  if (process.platform === "darwin") write("security", "#!/bin/sh\nexit 44\n");
  return { placeholders, tmux };
}

/**
 * Runs `action` with the release installed in a throwaway folder, holding the lock of
 * the CLI, and removes everything but the login afterwards.
 */
async function withRelease(options, action) {
  const { cli, place, log, signal, registry, budgetMs } = options;
  const { npmPackage, name } = cliDefinition(cli);
  const callerPath = options.env.PATH ?? "";
  // Short: a Unix socket path holds about 100 bytes.
  const work = fs.mkdtempSync(path.join("/tmp", "apl-"));
  const held = lock(place.lock, { work });
  if (!held) {
    fs.rmSync(work, { recursive: true, force: true });
    throw new CannotRun("busy");
  }
  options.openLog();
  const tools = path.join(work, "tools");
  let tmux = onPath("tmux", callerPath.split(path.delimiter));
  let runner;
  const stop = () => runner?.stop();
  signal?.addEventListener("abort", stop);
  try {
    const left = held.previous?.work;
    if (held.previous)
      await cleanUp({ work: THROWAWAY.test(left) ? left : null, data: place.data, tmux });
    const filled = fillTools(tools, cli, callerPath);
    tmux = filled.tmux;
    const temporary = path.join(work, "t");
    const project = path.join(work, "project");
    for (const folder of [temporary, project]) fs.mkdirSync(folder);
    runner = createRunner({
      target: { cli, npmPackage: options.npmPackage ?? npmPackage },
      work,
      temporary,
      tools,
      callerPath,
      registry,
      placeholders: filled.placeholders,
      inherited: pick(options.env, NETWORK),
      deadline: Date.now() + budgetMs,
      log,
      signal,
    });
    options.say(`Installing ${name} ${options.version} into a throwaway folder ...`);
    // npm itself would try for a minute before it gives up.
    if (!(await registryAnswers(options.env, registry)))
      throw new CannotRun("no-network");
    let prefix;
    try {
      prefix = await runner.install(options.version);
    } catch (error) {
      if (!(error instanceof CheckError) || error instanceof TimeUp || signal?.aborted)
        throw error;
      log(`${error.message}\n`);
      const answers = await registryAnswers(options.env, registry);
      throw new CannotRun(answers ? "install" : "no-network", { cause: error });
    }
    return await action({ runner, prefix, project: fs.realpathSync(project) });
  } finally {
    signal?.removeEventListener("abort", stop);
    stop();
    try {
      await cleanUp({ work, data: place.data, tmux });
      prune(cli, place);
    } finally {
      held.release();
    }
  }
}

/** The reason an unexpected `error` stands for; its text goes to the log. */
function reasonOf(error, { log, signal }) {
  log(`ERROR: ${error.stack}\n`);
  if (signal?.aborted) return "stopped";
  if (error instanceof CannotRun) return error.reason;
  return error instanceof TimeUp ? "time" : "internal";
}

/**
 * The CLI's own sign-in. Codex's with a code, as in AgentPier: the browser may run on
 * another computer, which could not reach the address the plain one returns to.
 */
export const signInArgs = (cli) =>
  cli === "codex" ? cliDefinition(cli).loginArgs : ["auth", "login", "--claudeai"];

/** The sign-in of the check's own account, in the person's terminal. */
async function signIn(options) {
  const { cli, place, log, signal } = options;
  await withRelease(options, async ({ runner, prefix }) => {
    prepareAccount(cli, place);
    await replaceLogin(place, async () => {
      const env = {
        ...runner.environment(prefix),
        ...pick(options.env, DESKTOP),
        ...loginEnvironment(cli, place.config),
      };
      const command = path.join(prefix, "bin", cli);
      const stores = cli === "codex" ? codexCredentialStoreArgs() : [];
      const args = signInArgs(cli);
      options.say("The CLI's own sign-in follows.\n");
      // In our process group, so that it may read from the terminal.
      const child = spawn(command, [...stores, ...args], {
        cwd: env.HOME,
        env,
        stdio: options.stdio ?? "inherit",
      });
      const end = () => child.kill("SIGTERM");
      signal?.addEventListener("abort", end);
      const [code] = await once(child, "exit").finally(() =>
        signal?.removeEventListener("abort", end),
      );
      log(`The sign-in ended, exit ${code}\n`);
      if (signal?.aborted) throw new CannotRun("stopped");
      // A login that went anywhere else is none of this check.
      if (code !== 0 || !hasLogin(place)) throw new CannotRun("login");
      const { authStatusArgs } = cliDefinition(cli);
      const status = await runner.run(command, [...stores, ...authStatusArgs], {
        env,
        limit: MINUTE,
      });
      log(`${authStatusArgs.join(" ")}: ${status.output}\n`);
      const driver = cliDriver(cli);
      let plan;
      try {
        const { signedIn } = driver.parseAuthStatus(
          status.output,
          status.exitCode,
          status.output,
        );
        if (!signedIn) throw new Error("not signed in");
        plan = driver.planLimits.planLogin(status.output, status.output);
      } catch (error) {
        throw new CannotRun("login", { cause: error });
      }
      if (!plan) throw new CannotRun("no-plan");
    });
  });
}

/** The plan limits as the CLI itself tells them, asked the way AgentPier asks. */
function rawLimits({ cli, place, signal }, { runner, prefix, env }) {
  const command = path.join(prefix, "bin", cli);
  return readRawLimits({
    cli,
    command,
    args: cli === "codex" ? codexCredentialStoreArgs() : [],
    env: { ...env, ...loginEnvironment(cli, place.config) },
    cwd: runner.environment(prefix).HOME,
    signal,
  });
}

/** The checks of one release; resolves the reason the rest could not run, or null. */
async function checkRelease(options, checks) {
  const { cli, place, log, signal } = options;
  if (!hasLogin(place)) throw new CannotRun("not-signed-in");
  return withRelease(options, async ({ runner, prefix, project }) => {
    prepareAccount(cli, place, { project, settings: options.settings });
    registerAccount(cli, place);
    const env = runner.environment(prefix);
    // AgentPier asks the CLI about the profile in the home folder too: an empty one,
    // whose Codex must not look into a keychain either.
    fs.mkdirSync(path.join(env.HOME, ".codex"));
    fs.writeFileSync(
      path.join(env.HOME, ".codex/config.toml"),
      codexCredentialStoreConfig(),
    );
    options.say("Checking through a temporary AgentPier ...");
    let server;
    try {
      server = await startServer({
        env: { ...env, AGENTPIER_DATA_DIR: place.data },
        checkout: repository,
        log,
        signal,
      });
    } catch (error) {
      throw new CannotRun("server", { cause: error });
    }
    let reason;
    try {
      reason = await (options.runChecks ?? runChecks)({
        cli,
        project,
        checks,
        log,
        signal,
        request: server.request,
        live: server.live,
        rawLimits: () => rawLimits(options, { runner, prefix, env }),
        only: options.only,
        deadline: options.started + options.budgetMs,
        ...options.steps,
      });
    } finally {
      await server.stop();
    }
    if (reason || signal?.aborted) return reason ?? "stopped";
    // A CLI that replaced itself meanwhile: which release was checked is not known.
    try {
      const last = runner.environment(prefix);
      await runner.confirmVersion(prefix, options.version, last, { last: true });
    } catch (error) {
      if (!(error instanceof CheckError)) throw error;
      throw new CannotRun("version", { cause: error });
    }
    return null;
  });
}

/**
 * Signs in (`mode: "login"`) or checks, and resolves the exit code. `env` is the
 * caller's environment: PATH finds npm and tmux, the proxy and certificate variables are
 * passed on, nothing else is. The options below `say` are for the tests.
 */
export async function runLoginCheck({
  mode,
  cli,
  version,
  ifNew = false,
  only = null,
  folder = path.join(os.homedir(), DEFAULT_FOLDER),
  env = process.env,
  signal,
  say = (text) => console.log(text),
  // A person signs in at their own pace.
  budgetMs = mode === "login" ? Infinity : 45 * MINUTE,
  latest = latestOf,
  commit = checkoutCommit(),
  ...seams
}) {
  const { name } = cliDefinition(cli);
  const place = places(openFolder(folder, { checkout: repository }), cli);
  // The file belongs to the run that holds the lock; until then the lines wait.
  const waiting = [];
  let file = null;
  const log = (text) => (file === null ? waiting.push(text) : fs.writeSync(file, text));
  const openLog = () => {
    fs.rmSync(place.log, { force: true });
    file = fs.openSync(place.log, "wx", 0o600);
    fs.writeSync(file, waiting.join(""));
  };
  version ??= await latest(cli, log);
  if (ifNew && version && alreadyPassed(place, cli, version, commit)) {
    say(`${name} ${version} already passed with this checkout.`);
    return 0;
  }
  const checks = {};
  let reason;
  let busy = false;
  const options = { ...seams, cli, version, only, place, env, signal, say, budgetMs };
  Object.assign(options, { started: Date.now(), log, openLog });
  try {
    if (!version) throw new CannotRun("no-network");
    if (mode === "login") await signIn(options);
    else reason = await checkRelease(options, checks);
  } catch (error) {
    busy = error instanceof CannotRun && error.reason === "busy";
    reason = reasonOf(error, { log, signal });
  }
  if (file === null && !busy) openLog();
  if (file !== null) fs.closeSync(file);
  const logNote = `Raw output, which may hold private data: ${place.log}`;
  if (mode === "login") {
    say(
      reason ? REASONS[reason](name, cli) : `${name} is signed in for the login check.`,
    );
    if (reason && !busy) say(logNote);
    return reason ? 2 : 0;
  }
  const result = resultOf({
    cli,
    version,
    commit,
    system: thisSystem,
    checks,
    reason,
    only,
  });
  if (!busy) writePrivate(place.result, result);
  // A part of the checks says nothing about the others.
  if (result.status === "passed" && !result.partial && commit)
    rememberPassed(place, cli, version, commit);
  say(describe(result, name));
  if (!busy) say(`Result: ${place.result}\n${logNote}`);
  return exitCode(result);
}

async function main() {
  const options = readArguments(process.argv.slice(2));
  const stopped = new AbortController();
  // Kept until the end: a second Ctrl+C must not cut the cleanup short.
  for (const name of ["SIGINT", "SIGTERM", "SIGHUP"])
    process.on(name, () => stopped.abort());
  return runLoginCheck({
    ...options,
    folder: options.folder ?? process.env.AGENTPIER_LOGIN_CHECK_DIR,
    signal: stopped.signal,
  });
}

if (
  process.argv[1] &&
  fs.realpathSync(process.argv[1]) === fileURLToPath(import.meta.url)
)
  main().then(
    (code) => (process.exitCode = code),
    (error) => {
      console.error(error.message);
      process.exitCode = 2;
    },
  );
