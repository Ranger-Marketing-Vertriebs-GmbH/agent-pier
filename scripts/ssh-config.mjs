// Removes AgentPier's marked block from ~/.ssh/config (docs/installation.md, Stop and
// remove): `node scripts/ssh-config.mjs remove`. Every other line stays.
import { isMainModule } from "../server/lib/is-main-module.js";
import { scriptMessages } from "../server/lib/i18n/scripts.js";
import { operatorCommand } from "../server/lib/operator-commands.js";
import { loadConfig } from "../server/lib/config.js";
import {
  removeSshConfigInclude,
  sshConfigKey,
} from "../server/features/ssh/ssh-user-config.js";

export function runSshConfig({
  action,
  home = loadConfig().home,
  dataDir = loadConfig().dataDir,
  log = console.log,
}) {
  if (action !== "remove")
    throw new Error(scriptMessages.sshConfigUsage(operatorCommand("sshConfig")));
  try {
    // Only this data folder's block; other instances keep theirs.
    const result = removeSshConfigInclude({ home, key: sshConfigKey(dataDir) });
    log(
      result === "removed"
        ? scriptMessages.sshConfigRemoved
        : scriptMessages.sshConfigAbsent,
    );
    return 0;
  } catch (error) {
    if (!error?.code?.startsWith("SSH_CONFIG_")) throw error;
    log(scriptMessages.sshConfigRefused(error.code));
    return 1;
  }
}

if (isMainModule(import.meta.url))
  try {
    process.exitCode = runSshConfig({ action: process.argv[2] });
  } catch (error) {
    console.error(error.message);
    process.exitCode = 1;
  }
