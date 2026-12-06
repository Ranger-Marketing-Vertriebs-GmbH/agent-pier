import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { execFileSync } from "node:child_process";
import { installLauncher, linkLauncher } from "./release-activation.js";
import { refreshServiceDefinition, serviceDefinition } from "./service-unit.js";
import { ensureLoginPath, loginPathNotes } from "./login-path.js";

function userShell() {
  try {
    return os.userInfo().shell || null;
  } catch {
    return null;
  }
}

/**
 * Brings what a release installation keeps outside its versioned releases up to the
 * running release, at every server start: the `bin/agentpier` launcher and, when the
 * login service runs this installation, its definition (a stale PATH such as the
 * installer's temporary directory) and the `agentpier` link in ~/.local/bin. An update
 * thereby fixes installations made by older releases; the service uses its new
 * definition from its next start. When the login shell's PATH lacks ~/.local/bin it
 * logs the line to add; the service never edits a shell profile. A source checkout
 * keeps everything as it is. Resolves what changed; never throws.
 */
export function refreshInstallation({
  env = process.env,
  home = os.homedir(),
  platform = process.platform,
  run = execFileSync,
  log = console.error,
  loginPath = ensureLoginPath,
  shell = env.SHELL || userShell(),
} = {}) {
  const installRoot = env.AGENTPIER_INSTALL_ROOT,
    dataDir = env.AGENTPIER_DATA_DIR;
  if (!installRoot || !dataDir || !path.isAbsolute(installRoot)) return null;
  const result = { launcher: null, link: null, service: false };
  try {
    result.launcher = installLauncher({ installRoot, dataDir });
  } catch (error) {
    log(`AgentPier launcher not refreshed: ${error.message}`);
    return result;
  }
  if (!["darwin", "linux"].includes(platform)) return result;
  try {
    const definition = serviceDefinition({ platform, home, env, dataDir });
    // Only the service of this very installation is rewritten, and only then is the
    // link made: another installation's (or a test's) service stays untouched.
    if (!fs.existsSync(definition.file)) return result;
    result.service = refreshServiceDefinition(definition, { platform, run });
    result.link = linkLauncher({ launcher: result.launcher, home, env });
  } catch (error) {
    log(`AgentPier service definition not refreshed: ${error.message}`);
  }
  if (result.link?.linked)
    try {
      const login = loginPath({ home, env, shell, change: false });
      if (login.state === "advise")
        for (const line of loginPathNotes(login, result.link.link)) log(line);
    } catch {
      // Advice only; the launcher's absolute path always works.
    }
  return result;
}
