// Sets up the SSH key vault: `install`, `status`, `export` and `remove` (npm run vault --
// <command>). Everything except `status` needs root and says how to run it with sudo.
import { isMainModule } from "../server/lib/is-main-module.js";
import { exportVault, removeVault } from "./vault-export.mjs";
import {
  formatStatus,
  installVault,
  shellCommand,
  vaultOptions,
  vaultStatus,
} from "./vault-setup.mjs";

const usage = `Usage: node scripts/vault.mjs <command>
  install --user <name> --data-dir <path>  set up or update the key vault for one AgentPier (root)
  status [--json]                          show the key vault's state
  export --data-dir <path>                 move one AgentPier's keys back to files (root)
  remove                                   remove the key vault from this machine (root)`;

const commands = {
  install: { options: ["--user", "--data-dir"], required: ["--user", "--data-dir"] },
  status: { options: ["--json"], required: [] },
  export: { options: ["--data-dir"], required: ["--data-dir"] },
  remove: { options: [], required: [] },
};
const flags = new Set(["--json"]);

function parse(argv) {
  const [command, ...rest] = argv;
  const spec = Object.hasOwn(commands, command ?? "") ? commands[command] : null;
  if (!spec) return null;
  const values = {};
  for (let index = 0; index < rest.length; index++) {
    const name = rest[index];
    if (!spec.options.includes(name) || name in values) return null;
    if (flags.has(name)) values[name] = true;
    else {
      const value = rest[++index];
      if (typeof value !== "string" || value === "") return null;
      values[name] = value;
    }
  }
  if (spec.required.some((name) => values[name] === undefined)) return null;
  return { command, values };
}

/** Runs one subcommand; resolves with the exit code. Failures throw. */
export async function runVaultCommand(argv, overrides = {}) {
  const options = vaultOptions(overrides);
  const parsed = parse(argv);
  if (!parsed) {
    options.log(usage);
    return 2;
  }
  if (!["darwin", "linux"].includes(options.platform))
    throw new Error("The key vault supports macOS and Linux only.");
  const { command, values } = parsed;
  if (command !== "status" && options.getuid() !== 0) {
    options.log(
      `This needs administrator rights. Run:\n  ${shellCommand(["sudo", options.node, options.script, ...argv])}`,
    );
    return 1;
  }
  // Every file and folder the root subcommands create gets an explicit mode or is
  // meant to be readable (the runtime's parents); a restrictive umask of the
  // administrator's shell must not lock the vault user out of its code.
  if (command !== "status") options.umask(0o022);
  if (command === "install")
    return installVault(options, {
      user: values["--user"],
      dataDir: values["--data-dir"],
    });
  if (command === "export")
    return exportVault(options, { dataDir: values["--data-dir"] });
  if (command === "remove") return removeVault(options);
  const status = await vaultStatus(options);
  options.log(values["--json"] ? JSON.stringify(status) : formatStatus(status));
  return 0;
}

if (isMainModule(import.meta.url))
  try {
    process.exitCode = await runVaultCommand(process.argv.slice(2));
  } catch (error) {
    console.error(error.message);
    process.exitCode = 1;
  }
