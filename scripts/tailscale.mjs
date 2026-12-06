import { isMainModule } from "../server/lib/is-main-module.js";
import { scriptMessages } from "../server/lib/i18n/scripts.js";
import { operatorCommand } from "../server/lib/operator-commands.js";
import { loadConfig, updateStoredConfig } from "../server/lib/config.js";
import {
  readPreviewConfig,
  tailscaleHttpsPort,
} from "../server/features/previews/preview-config.js";
import {
  applyPreviewServe,
  previewServeOwned,
} from "../server/features/previews/preview-serve.js";
import {
  runTailscale,
  tailscaleAuthUrl,
  tailscaleOutput,
} from "../server/features/remote/tailscale-cli.js";
import { askOnTerminal } from "./setup-port.mjs";

// The ports the question offers: 443 gives an address without a port, 8443 is what
// AgentPier takes when nobody is asked.
const OFFERED_PORTS = [443, 8443];
const AUTOMATIC_PORTS = [8443, 10000, 9443];
const ATTEMPTS = 5;
const validPort = (port) => Number.isSafeInteger(port) && port >= 1 && port <= 65535;
const portFree = (status, port, localPort) =>
  previewServeOwned(status, port, localPort) ||
  (!status.TCP?.[port] &&
    !Object.keys(status.Web || {}).some((host) => host.endsWith(`:${port}`)));
export function selectServePort(status, localPort, { httpsPort } = {}) {
  if (httpsPort !== undefined && !validPort(httpsPort))
    throw Error("Invalid Tailscale HTTPS port.");
  for (const port of httpsPort === undefined ? AUTOMATIC_PORTS : [httpsPort])
    if (portFree(status, port, localPort)) return port;
  throw new Error(scriptMessages.httpsPortsOccupied);
}
/** The port AgentPier's own share already uses, among the ports it knows. */
const sharedPort = (status, localPort) =>
  [...OFFERED_PORTS, ...AUTOMATIC_PORTS].find((port) =>
    previewServeOwned(status, port, localPort),
  );
/**
 * Asks on the terminal which HTTPS port to share AgentPier on: 443, 8443 or another
 * one. Resolves with the port, or with undefined when nobody can be asked (no
 * terminal, end of input) or neither offered port is free; the caller then chooses
 * as before. Enter keeps the port AgentPier already shares on, else 8443.
 */
export async function askServePort(status, localPort, { host, ask, notify }) {
  const free = OFFERED_PORTS.filter((port) => portFree(status, port, localPort));
  if (!free.length) return undefined;
  const fallback =
    sharedPort(status, localPort) ?? (free.includes(8443) ? 8443 : free[0]);
  notify(scriptMessages.tailscalePortChoice(host));
  for (const port of OFFERED_PORTS)
    if (!free.includes(port)) notify(scriptMessages.tailscalePortTaken(port));
  for (let attempt = 0; attempt < ATTEMPTS; attempt++) {
    const answer = await ask(scriptMessages.tailscalePortQuestion(fallback));
    if (answer === null) return undefined;
    if (!answer.trim()) return fallback;
    const port = /^\d+$/.test(answer.trim()) ? Number(answer.trim()) : NaN;
    if (!validPort(port)) notify(scriptMessages.tailscalePortInvalid);
    else if (!portFree(status, port, localPort))
      notify(scriptMessages.tailscalePortTaken(port));
    else return port;
  }
  throw new Error(scriptMessages.tailscalePortInvalid);
}
/**
 * Registers the preview range with Tailscale Serve when previews are on and network mode
 * is off (the server re-applies it on every start); prints the commands of failures.
 */
export async function applyPreviews({ config, stored, remoteUrl, run, log }) {
  if (stored.network?.enabled) return null;
  const previews = readPreviewConfig(config.dataDir, {
    hostPort: config.port,
    pipelineRange: config.pipelines?.portRange,
    tailscaleHttpsPort: tailscaleHttpsPort(remoteUrl),
  });
  if (!previews.enabled) return null;
  const result = await applyPreviewServe({
    run,
    range: { start: previews.portRangeStart, end: previews.portRangeEnd },
  });
  for (const { port, reason } of result.failed)
    log(scriptMessages.previewServeFailed(port, reason));
  if (result.commands.length)
    log([scriptMessages.previewServeCommands, ...result.commands].join("\n"));
  return result;
}
/**
 * Serves AgentPier over Tailscale and records the URL; `run` is injectable for tests.
 * With `ask` (the command line passes the terminal) and no AGENTPIER_TAILSCALE_HTTPS_PORT
 * the person chooses the HTTPS port.
 */
export async function configureTailscale({
  config = loadConfig(),
  run = runTailscale,
  log = console.log,
  ask,
  env = process.env,
} = {}) {
  const status = JSON.parse(await run(["status", "--json"]));
  if (status.BackendState !== "Running")
    throw new Error(
      status.AuthURL
        ? scriptMessages.tailscaleLoginRequired(status.AuthURL)
        : scriptMessages.tailscaleDisconnected,
    );
  const login = status.User?.[String(status.Self?.UserID)]?.LoginName;
  const host = status.Self?.DNSName?.replace(/\.$/, "");
  if (!login || !host) throw new Error(scriptMessages.tailscaleIdentityUnavailable);
  const serve = JSON.parse(await run(["serve", "status", "--json"]));
  const selectedPort = env.AGENTPIER_TAILSCALE_HTTPS_PORT;
  let httpsPort;
  if (selectedPort !== undefined) httpsPort = Number(selectedPort);
  else if (ask)
    httpsPort = await askServePort(serve, config.port, { host, ask, notify: log });
  const port = selectServePort(serve, config.port, { httpsPort });
  const earlier = sharedPort(serve, config.port);
  const remoteUrl = `https://${host}${port === 443 ? "" : `:${port}`}`;
  log(
    String(
      await run(["serve", "--bg", `--https=${port}`, `http://127.0.0.1:${config.port}`]),
    ).trim(),
  );
  // Merge, never replace: network, pipelines and files settings must survive.
  const stored = updateStoredConfig(config.dataDir, {
    port: config.port,
    remoteUrl,
    // Only this account may create the owner over Tailscale; everyone else signs in.
    ownerLogin: login,
  });
  await applyPreviews({ config, stored, remoteUrl, run, log });
  if (earlier !== undefined && earlier !== port)
    log(scriptMessages.tailscaleEarlierShare(earlier));
  log(
    scriptMessages.remoteAccessConfigured(remoteUrl, operatorCommand("serviceInstall")),
  );
  return remoteUrl;
}
/**
 * The operator's explanation of a failure: a Tailscale login or consent link first,
 * then everything the failed `tailscale` call printed.
 */
export function tailscaleFailure(error) {
  // execFile reports a missing tailscale binary as ENOENT on the spawn.
  if (error?.code === "ENOENT") return scriptMessages.tailscaleNotInstalled;
  if (!error || !("stdout" in error || "stderr" in error)) return String(error?.message);
  const url = tailscaleAuthUrl(error);
  const command = error.cmd ? String(error.cmd).replace(/^tailscale\s+/, "") : "";
  const output = scriptMessages.tailscaleCommandFailed(command, tailscaleOutput(error));
  return url ? `${scriptMessages.tailscaleLoginRequired(url)}\n\n${output}` : output;
}
/** The command line: exit status 1 on every failure, with Tailscale's own output. */
export async function tailscaleMain({
  configure = configureTailscale,
  error = console.error,
} = {}) {
  try {
    // Asked only where a person sits at the terminal; a piped run chooses as before.
    await configure(process.stdin.isTTY ? { ask: askOnTerminal } : {});
    return 0;
  } catch (failure) {
    error(tailscaleFailure(failure));
    return 1;
  }
}
if (isMainModule(import.meta.url)) process.exitCode = await tailscaleMain();
