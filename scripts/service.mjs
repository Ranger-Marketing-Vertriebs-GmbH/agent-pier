import { isMainModule } from "../server/lib/is-main-module.js";
import { scriptMessages } from "../server/lib/i18n/scripts.js";
import { operatorCommand } from "../server/lib/operator-commands.js";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { execFileSync } from "node:child_process";
import { projectDir, loadConfig } from "../server/lib/config.js";
import { privateDirectory } from "../server/lib/storage.js";
import { setupCodeNotice } from "./setup-code.mjs";
import {
  checkFile,
  label,
  refreshServiceDefinition,
  serviceDefinition,
  unitName,
  writeUnit,
} from "../server/features/operations/service-unit.js";
export {
  renderLaunchAgent,
  renderSystemdUnit,
  servicePath,
  unitQuote,
  unitValue,
  xml,
} from "../server/features/operations/service-unit.js";
// A fresh install in network mode: where the owner's one-time setup code is.
function firstRunNotice(config, log) {
  const notice = setupCodeNotice({
    dataDir: config.dataDir,
    networkEnabled: config.network?.enabled === true,
  });
  if (notice) log(notice);
}
/** Restarts the installed AgentPier service, e.g. so it picks up a new key vault. */
export function restartInstalledService({
  platform = process.platform,
  uid = process.getuid?.(),
  run = execFileSync,
} = {}) {
  const options = { stdio: ["ignore", "ignore", "pipe"] };
  if (platform === "linux") run("systemctl", ["--user", "restart", unitName], options);
  else run("launchctl", ["kickstart", "-k", `gui/${uid}/${label}`], options);
}
export async function runService({
  action = "status",
  platform = process.platform,
  home = os.homedir(),
  projectDir: project = projectDir,
  node = process.execPath,
  env = process.env,
  config,
  run = execFileSync,
  log = console.log,
  uid = process.getuid?.(),
  sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms)),
} = {}) {
  if (!["install", "refresh", "restart", "status", "stop"].includes(action))
    throw new Error(scriptMessages.serviceUsage(operatorCommand("service")));
  if (!["darwin", "linux"].includes(platform))
    throw new Error(scriptMessages.unsupportedServicePlatform(operatorCommand("start")));
  // Restarts the installed service as it is, e.g. after the key vault setup command.
  if (action === "restart") {
    // The service belongs to the instance user: root would reach no such service.
    if (uid === 0)
      throw new Error(scriptMessages.serviceRestartAsRoot(operatorCommand("service")));
    restartInstalledService({ platform, uid, run });
    log(scriptMessages.webServiceRestarted);
    return 0;
  }
  const service = serviceDefinition({
    platform,
    home,
    env,
    projectDir: project,
    node,
    dataDir: () => (config ??= loadConfig()).dataDir,
  });
  const { file, owner } = service;
  project = service.projectDir;
  const definition = () => service.text();
  if (action === "refresh") {
    refreshServiceDefinition(service, { platform, run });
    return 0;
  }
  if (platform === "linux") {
    const dir = path.dirname(file);
    const systemctl = (args) =>
      run("systemctl", ["--user", ...args], {
        encoding: "utf8",
        stdio: ["ignore", "pipe", "pipe"],
      });
    if (action === "status") {
      try {
        log(systemctl(["status", "--no-pager", unitName]));
        return 0;
      } catch (error) {
        log(error.stdout?.toString() || scriptMessages.userServiceUnavailable);
        return 1;
      }
    }
    if (action === "stop") {
      systemctl(["stop", unitName]);
      log(scriptMessages.webServiceStopped);
      return 0;
    }
    if (!fs.existsSync(path.join(project, "dist/index.html")))
      throw new Error(scriptMessages.buildRequired);
    checkFile(file, owner);
    const text = definition();
    try {
      systemctl(["show", "--property=Version", "--value"]);
    } catch {
      throw new Error(scriptMessages.systemctlUnavailable(operatorCommand("start")));
    }
    privateDirectory(config.dataDir);
    fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
    writeUnit(file, text);
    systemctl(["daemon-reload"]);
    systemctl(["enable", unitName]);
    systemctl(["restart", unitName]);
    log(scriptMessages.userServiceConfigured(config.port));
    firstRunNotice(config, log);
    return 0;
  }
  const target = `gui/${uid}/${label}`;
  const dir = path.dirname(file);
  if (action === "status") {
    try {
      const output = run("launchctl", ["print", target], {
        encoding: "utf8",
        stdio: ["ignore", "pipe", "pipe"],
      });
      log(
        output
          .split("\n")
          .filter((line) => /state =|pid =|last exit code =|program =/.test(line))
          .join("\n"),
      );
      return 0;
    } catch {
      log(scriptMessages.serviceNotLoaded);
      return 1;
    }
  }
  if (action === "stop") {
    run("launchctl", ["bootout", target], { stdio: "inherit" });
    log(scriptMessages.webServiceStopped);
    return 0;
  }
  config ??= loadConfig();
  privateDirectory(config.dataDir);
  fs.mkdirSync(dir, { recursive: true });
  checkFile(file, owner);
  if (!fs.existsSync(path.join(project, "dist/index.html")))
    throw new Error(scriptMessages.buildRequired);
  writeUnit(file, definition());
  run("plutil", ["-lint", file], { stdio: "inherit" });
  try {
    run("launchctl", ["bootout", target], { stdio: "ignore" });
  } catch {}
  // launchd may still be tearing down the previous instance after bootout returns.
  for (let attempt = 0; ; attempt++) {
    try {
      run("launchctl", ["bootstrap", `gui/${uid}`, file], {
        stdio: ["ignore", "pipe", "pipe"],
      });
      break;
    } catch (error) {
      if (error.status !== 5 || attempt >= 24) throw error;
      await sleep(250);
    }
  }
  log(scriptMessages.serviceConfigured(config.port));
  firstRunNotice(config, log);
  return 0;
}
if (isMainModule(import.meta.url))
  try {
    process.exitCode = await runService({
      action: process.argv[2] || "status",
    });
  } catch (e) {
    console.error(e.message);
    process.exitCode = 1;
  }
