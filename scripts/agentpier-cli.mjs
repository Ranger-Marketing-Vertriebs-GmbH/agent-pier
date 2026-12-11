// The commands of `bin/agentpier` in a release installation. The launcher starts the
// server itself only without arguments; every argument list lands here, so --help,
// --version and typos never start a second server.
import fs from "node:fs";
import path from "node:path";
import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import { isMainModule } from "../server/lib/is-main-module.js";

const root = path.dirname(path.dirname(fileURLToPath(import.meta.url)));

/** Subcommand → script (relative to the release) and the arguments it always gets. */
export const commands = Object.freeze({
  start: {
    script: "server/index.js",
    args: [],
    about: "Start the server in the foreground",
  },
  tailscale: {
    script: "scripts/tailscale.mjs",
    args: [],
    about: "Serve AgentPier in your tailnet over HTTPS (Tailscale Serve)",
  },
  service: {
    script: "scripts/service.mjs",
    args: [],
    about: "Manage the login service: install | restart | status | stop",
  },
  remote: {
    script: "scripts/remote.mjs",
    args: [],
    about: "Network access without Tailscale: status | enable | disable | hosts",
  },
  "setup-code": {
    script: "scripts/setup-code.mjs",
    args: [],
    about: "Show the one-time code for creating the owner over the network",
  },
  vault: {
    script: "scripts/vault.mjs",
    args: [],
    about: "Set up the SSH key vault: install | status | export | remove",
  },
  "ssh-config": {
    script: "scripts/ssh-config.mjs",
    args: [],
    about: "Remove the AgentPier block from ~/.ssh/config: remove",
  },
});

export function usage() {
  const width = Math.max(...Object.keys(commands).map((name) => name.length));
  return [
    "Usage: agentpier [command] [options]",
    "",
    "Without a command, agentpier starts the server in the foreground.",
    "",
    "Commands:",
    ...Object.entries(commands).map(
      ([name, { about }]) => `  ${name.padEnd(width)}  ${about}`,
    ),
    "",
    "  -h, --help     Show this help",
    "  -V, --version  Show the installed AgentPier version",
  ].join("\n");
}

export function version(release = root) {
  return JSON.parse(fs.readFileSync(path.join(release, "package.json"), "utf8")).version;
}

/** What `args` ask for: help, the version, a script to run, or a usage error. */
export function resolveCommand(args) {
  const [name, ...rest] = args;
  if (name === undefined || ["-h", "--help", "help"].includes(name))
    return { kind: "help" };
  if (["-V", "--version", "version"].includes(name)) return { kind: "version" };
  if (!Object.hasOwn(commands, name))
    return {
      kind: "error",
      message: `Unknown command: ${name}\nRun agentpier --help for the commands.`,
    };
  const command = commands[name];
  if (name === "start" && rest.length)
    return { kind: "error", message: "agentpier start takes no options." };
  if (rest.some((arg) => arg === "--help" || arg === "-h") && name !== "vault")
    return { kind: "help" };
  return { kind: "run", script: command.script, args: [...command.args, ...rest] };
}

/** Runs the command line; resolves the exit status. */
export function cliMain(
  args,
  {
    print = (text) => console.log(text),
    printError = (text) => console.error(text),
    run = (script, scriptArgs) =>
      spawnSync(process.execPath, [path.join(root, script), ...scriptArgs], {
        stdio: "inherit",
      }),
    release = root,
  } = {},
) {
  const resolved = resolveCommand(args);
  if (resolved.kind === "help") {
    print(usage());
    return 0;
  }
  if (resolved.kind === "version") {
    print(version(release));
    return 0;
  }
  if (resolved.kind === "error") {
    printError(resolved.message);
    return 2;
  }
  const result = run(resolved.script, resolved.args);
  if (result.error) {
    printError(result.error.message);
    return 1;
  }
  if (result.signal) return 128 + (signalNumbers[result.signal] ?? 0);
  return result.status ?? 1;
}

const signalNumbers = { SIGHUP: 1, SIGINT: 2, SIGQUIT: 3, SIGTERM: 15 };

if (isMainModule(import.meta.url)) process.exitCode = cliMain(process.argv.slice(2));
