import fs from "node:fs";
import os from "node:os";
import path from "node:path";

// The operator commands as `bin/agentpier` subcommands (release installation) and as
// npm scripts (source checkout).
const subcommands = {
  tailscale: ["tailscale", "npm run tailscale"],
  serviceInstall: ["service install", "npm run service:install"],
  service: ["service", "node scripts/service.mjs"],
  start: ["start", "npm start"],
  setupCode: ["setup-code", "npm run setup-code"],
  remote: ["remote", "npm run remote --"],
  sshConfig: ["ssh-config", "node scripts/ssh-config.mjs"],
  vault: ["vault", "npm run vault --"],
};

const shellWord = (value) =>
  /^[A-Za-z0-9_@%+=:,./-]+$/.test(value) ? value : `'${value.replaceAll("'", "'\\''")}'`;

/** The `bin/agentpier` launcher of a release installation, or null in a checkout. */
export function launcherPath(env = process.env) {
  const root = env.AGENTPIER_INSTALL_ROOT;
  return root && path.isAbsolute(root)
    ? path.join(path.resolve(root), "bin", "agentpier")
    : null;
}

/** Where the installer links the launcher so that `agentpier` is a command. */
export function launcherLink(home = os.homedir()) {
  return path.join(home, ".local", "bin", "agentpier");
}

/**
 * How an operator calls the launcher: `agentpier` when ~/.local/bin links to it,
 * otherwise its absolute path. Null in a source checkout.
 */
export function launcherCommand({ env = process.env, home = os.homedir() } = {}) {
  const launcher = launcherPath(env);
  if (!launcher) return null;
  try {
    if (fs.realpathSync(launcherLink(home)) === fs.realpathSync(launcher))
      return "agentpier";
  } catch {
    // No link, or a dangling one: the absolute path always works.
  }
  return shellWord(launcher);
}

/**
 * The command line for operator command `name` (with `args`) on this installation.
 * `options.bare` names the launcher `agentpier` even where only its absolute path
 * works, for pages that must not reveal the installation's paths.
 */
export function operatorCommand(name, args = "", options = {}) {
  const [subcommand, npm] = subcommands[name];
  const launcher =
    options.bare && launcherPath(options.env) ? "agentpier" : launcherCommand(options);
  const base = launcher ? `${launcher} ${subcommand}` : npm;
  return args ? `${base} ${args}` : base;
}

/** The operator commands the web app names, for this installation. */
export function operatorCommands(options) {
  return {
    tailscale: operatorCommand("tailscale", "", options),
    serviceInstall: operatorCommand("serviceInstall", "", options),
    start: operatorCommand("start", "", options),
    setupCode: operatorCommand("setupCode", "", options),
    remoteEnable: operatorCommand("remote", "enable --accept-plain-http", options),
  };
}
