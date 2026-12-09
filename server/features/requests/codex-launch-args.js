import fs from "node:fs";
import path from "node:path";
import os from "node:os";
import { parse } from "smol-toml";
import { tomlValue } from "../../lib/launch-serialization.js";
import { OUTER_SANDBOX_VARIABLE, codexOuterSandboxArguments } from "../../lib/sandbox.js";
import { cliDriver } from "../clis/drivers.js";
import { configFiles } from "../clis/codex/profile.js";

const valueOptions = new Set([
  "-c",
  "--config",
  "-m",
  "--model",
  "-p",
  "--profile",
  "--enable",
  "--disable",
  "-C",
  "--cd",
  "-i",
  "--image",
  "--add-dir",
]);
const permissionKeys = new Set([
  "approval_policy",
  "approvals_reviewer",
  "sandbox_mode",
  "default_permissions",
  "permissions",
  "network",
  "sandbox_workspace_write",
]);
function launchOptions(args) {
  const options = [];
  for (let i = 0; i < args.length; i++) {
    const arg = args[i];
    if (arg === "--") {
      options.push(args.slice(i));
      break;
    }
    options.push(
      valueOptions.has(arg) && args[i + 1] !== undefined ? [arg, args[++i]] : [arg],
    );
  }
  return options;
}
function configOverride([arg, value]) {
  return ["-c", "--config"].includes(arg)
    ? value
    : arg.startsWith("--config=")
      ? arg.slice(9)
      : null;
}

const REVIEWER = "approvals_reviewer";
const configures = (file, key) => {
  try {
    return parse(fs.readFileSync(file, "utf8"))[key] !== undefined;
  } catch {
    // A missing or unreadable layer names no reviewer; Codex reports a broken file.
    return false;
  }
};

/**
 * `args` with approvals left to the person. From 0.175.0 Codex lets a reviewer of its
 * own (`auto_review`) answer approval requests of an OpenAI account in a
 * workspace-write session, so they would no longer reach AgentPier's cards, default
 * list and audit. The owner's choice stands: a launch override, CODEX_HOME's
 * config.toml or the project's `.codex/config.toml` that names a reviewer is kept.
 */
export function ownerReviewedArgs(args, { env = process.env, cwd = process.cwd() } = {}) {
  const options = launchOptions(args);
  const named = options.some((option) =>
    configOverride(option)?.trimStart().startsWith(REVIEWER),
  );
  if (
    named ||
    configFiles(env, os.homedir(), cwd).some((file) => configures(file, REVIEWER))
  )
    return args;
  // After the launch's own options, like the sandbox arguments below, and before a
  // prompt behind `--`.
  const last = options.at(-1);
  const prompt = last?.[0] === "--" ? args.length - last.length : args.length;
  return args.toSpliced(prompt, 0, "-c", `${REVIEWER}="user"`);
}

// Remote TUIs cannot grant directories. Keep the grant on the owned app-server,
// using the workspace-write configuration supported by older Codex releases too.
export function remoteLaunchArgs(args, { env = process.env, cwd = process.cwd() } = {}) {
  const terminal = [],
    overrides = [],
    directories = [];
  const options = launchOptions(args);
  const resume = options.some(([arg]) => arg === "resume");
  // Inside nono Codex runs without a sandbox of its own (server/lib/sandbox.js).
  const outer = env[OUTER_SANDBOX_VARIABLE] === "nono";
  let prompt = -1;
  for (const option of options) {
    const [arg, value] = option;
    if (arg === "--") {
      prompt = terminal.length;
      terminal.push(...option);
      break;
    }
    const override = configOverride(option);
    if (outer && override && /^sandbox_mode\s*=/.test(override)) continue;
    // Remote resume rejects permission flags on the TUI. Keep the launch mode
    // on the owned server, whose defaults also affect resumed threads.
    if (
      resume &&
      ["--yolo", "--dangerously-bypass-approvals-and-sandbox"].includes(arg)
    ) {
      overrides.push(
        "-c",
        'approval_policy="never"',
        "-c",
        'sandbox_mode="danger-full-access"',
      );
      continue;
    }
    if (resume && override && permissionKeys.has(override.split(/[.=]/, 1)[0].trim())) {
      overrides.push(...option);
      continue;
    }
    if (arg === "--add-dir") {
      if (!value) throw Error("Missing Codex additional directory");
      directories.push(path.resolve(cwd, value));
    } else if (arg.startsWith("--add-dir=")) {
      const value = arg.slice("--add-dir=".length);
      if (!value) throw Error("Missing Codex additional directory");
      directories.push(path.resolve(cwd, value));
    } else {
      // Values of other options may look like flags; never reinterpret them.
      terminal.push(...option);
    }
  }
  if (outer) {
    // A resumed TUI rejects permission settings; its server takes them instead.
    if (resume) overrides.push(...codexOuterSandboxArguments());
    else
      terminal.splice(
        prompt < 0 ? terminal.length : prompt,
        0,
        ...codexOuterSandboxArguments(),
      );
  }
  if (!directories.length) return { terminal, overrides };
  let config = {};
  const home = cliDriver("codex").configRoot(env, os.homedir());
  try {
    config = parse(fs.readFileSync(path.join(home, "config.toml"), "utf8"));
  } catch (error) {
    if (error.code !== "ENOENT") throw error;
  }
  let roots = config.sandbox_workspace_write?.writable_roots || [];
  for (const option of options) {
    if (option[0] === "--") break;
    const override = configOverride(option);
    if (!override || !/^sandbox_workspace_write(?:\.writable_roots)?\s*=/.test(override))
      continue;
    const parsed = parse(override);
    if (parsed.sandbox_workspace_write?.writable_roots !== undefined)
      roots = parsed.sandbox_workspace_write.writable_roots;
  }
  if (!Array.isArray(roots) || roots.some((root) => typeof root !== "string"))
    throw Error("Invalid Codex writable roots");
  return {
    terminal,
    overrides: [
      ...overrides,
      "-c",
      `sandbox_workspace_write.writable_roots=${tomlValue([...new Set([...roots, ...directories])])}`,
    ],
  };
}
