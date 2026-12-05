import { isMainModule } from "../server/lib/is-main-module.js";
import { scriptMessages } from "../server/lib/i18n/scripts.js";
import { operatorCommand } from "../server/lib/operator-commands.js";
import { loadConfig } from "../server/lib/config.js";
import {
  detectNetworkAddresses,
  networkUrls,
  readNetworkConfig,
  writeNetworkConfig,
} from "../server/features/remote/network-access.js";
import {
  restartService,
  checkHealth,
} from "../server/features/operations/release-service.js";
import { AuditStore } from "../server/features/audit/audit-store.js";
import { applicationVersion } from "../server/features/operations/version.js";
import { setupCodeNotice } from "./setup-code.mjs";

const COMMANDS = ["status", "enable", "disable", "hosts"];
export function parseRemoteArguments(argv) {
  const [command = "status", ...rest] = argv;
  if (!COMMANDS.includes(command))
    throw new Error(
      scriptMessages.remoteUsage(COMMANDS.join("|"), operatorCommand("remote")),
    );
  const result = {
    command,
    // Left undefined so `enable` keeps whatever bind is already configured.
    bind: undefined,
    hosts: [],
    add: [],
    remove: [],
    accept: false,
    restart: true,
  };
  for (let index = 0; index < rest.length; index++) {
    const flag = rest[index];
    const value = () => {
      const next = rest[index + 1];
      if (next === undefined || next.startsWith("--"))
        throw new Error(scriptMessages.remoteFlagValueRequired(flag));
      index++;
      return next;
    };
    if (flag === "--bind") result.bind = value();
    else if (flag === "--host") result.hosts.push(value());
    else if (flag === "--add") result.add.push(value());
    else if (flag === "--remove") result.remove.push(value());
    else if (flag === "--accept-plain-http") result.accept = true;
    else if (flag === "--no-restart") result.restart = false;
    else
      throw new Error(
        scriptMessages.remoteUsage(COMMANDS.join("|"), operatorCommand("remote")),
      );
  }
  return result;
}
function recordAudit(dataDir, outcome, network) {
  let audit;
  try {
    audit = new AuditStore({ dataDir });
    audit.append({
      action: outcome === "success" ? "setting.updated" : "setting.failed",
      resourceType: "setting",
      resourceId: "network-access",
      outcome,
      // The audit vocabulary allows only user, system and mcp: the headless script is "system".
      source: "system",
      details: {
        enabled: network.enabled,
        bind: network.bind,
        count: network.hosts?.length,
      },
    });
  } catch {
    console.error(scriptMessages.remoteAuditFailed);
  } finally {
    audit?.close();
  }
}
/** The instance id of a running service, undefined when nothing answers. */
async function runningInstanceId(port, fetchImpl) {
  try {
    const response = await fetchImpl(`http://127.0.0.1:${port}/api/health`, {
      signal: AbortSignal.timeout(1000),
      redirect: "error",
    });
    const value = await response.json();
    return typeof value.instanceId === "string" ? value.instanceId : undefined;
  } catch {
    return undefined;
  }
}
export async function runRemote({
  argv,
  dataDir,
  port = 4380,
  log = console.log,
  restart = restartService,
  health = checkHealth,
  detect = detectNetworkAddresses,
  fetchImpl = fetch,
} = {}) {
  const options = parseRemoteArguments(argv);
  const config = readNetworkConfig(dataDir);
  const detected = detect();
  const print = (network) => {
    log(scriptMessages.remoteStatus(network.enabled, network.bind, dataDir));
    for (const url of networkUrls({ ...network, enabled: true }, port, detected))
      log(`  ${url}`);
    if (network.enabled) log(scriptMessages.remotePlainHttpWarning);
    // A fresh install: the owner created over this network needs the setup code.
    const notice = setupCodeNotice({ dataDir, networkEnabled: network.enabled });
    if (notice) log(notice);
  };
  if (options.command === "status") {
    print(config.network);
    return 0;
  }
  let network = config.network;
  if (options.command === "enable") {
    if (!options.accept) {
      log(scriptMessages.remotePlainHttpWarning);
      log(scriptMessages.remoteAcceptRequired);
      return 2;
    }
    network = {
      enabled: true,
      bind: options.bind ?? network.bind,
      hosts: [...network.hosts, ...options.hosts],
    };
  } else if (options.command === "disable") network = { ...network, enabled: false };
  else {
    const remove = options.remove.map((host) => host.toLowerCase());
    for (const host of remove)
      if (!network.hosts.includes(host)) log(scriptMessages.remoteHostNotListed(host));
    network = {
      ...network,
      hosts: [...network.hosts.filter((host) => !remove.includes(host)), ...options.add],
    };
  }
  try {
    writeNetworkConfig(dataDir, network);
  } catch (error) {
    recordAudit(dataDir, "failure", network);
    throw error;
  }
  recordAudit(dataDir, "success", network);
  print(readNetworkConfig(dataDir).network);
  if (!options.restart) {
    log(scriptMessages.remoteRestartSkipped);
    return 0;
  }
  // Read before the restart so an unchanged instance id proves the service never came back.
  const previousInstanceId = await runningInstanceId(port, fetchImpl);
  try {
    await restart();
  } catch {
    log(
      scriptMessages.remoteServiceMissing(
        operatorCommand("serviceInstall"),
        operatorCommand("start"),
      ),
    );
    return 1;
  }
  const healthy = await health({
    port,
    version: applicationVersion(),
    previousInstanceId,
  });
  log(healthy ? scriptMessages.remoteRestarted : scriptMessages.remoteUnhealthy(port));
  return healthy ? 0 : 1;
}
if (isMainModule(import.meta.url)) {
  const config = loadConfig();
  runRemote({ argv: process.argv.slice(2), dataDir: config.dataDir, port: config.port })
    .then((code) => process.exit(code))
    .catch((error) => {
      console.error(error.message);
      process.exit(1);
    });
}
