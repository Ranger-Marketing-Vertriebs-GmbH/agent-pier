import { createHash } from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { createInterface } from "node:readline/promises";
import { parseArgs } from "node:util";
import { autostart } from "./autostart.js";
import * as api from "./bridge-api.js";
import { adbCommand } from "./android.js";
import { problemText } from "./local-network.js";
import { start } from "./start-command.js";
import { TEAM_ID, xcodeTeams } from "./ios/teams.js";
import { runningBridge, updateCommand } from "./update-command.js";
import {
  BRIDGE_COMMAND,
  bridgeHome,
  checkUrl,
  plainHttpRemote,
  readConfig,
  readJson,
  readState,
  writeConfig,
} from "./bridge-home.js";

/*
 * The commands of `agentpier-device-bridge` (cli.js runs them). Output is English
 * only: it is a native CLI's own output, like adb's. The token never appears in
 * output or logs.
 *
 * Exit codes: 0 done, 1 failed, 2 usage, 75 updated (restart me; launcher.mjs),
 * 76 `start` found this home's bridge running already (the launcher passes it on
 * and does not try again; the systemd unit does not restart it either, while
 * launchd, which tells no exit codes apart, starts it again after its 10 s
 * throttle, so an autostarted copy waits for one started by hand).
 */
export const BAKED_URL = "__AGENTPIER_BRIDGE_URL__";
export const EXIT = Object.freeze({
  ok: 0,
  failed: 1,
  usage: 2,
  updated: 75,
  running: 76,
});

const USAGE = `Usage: ${BRIDGE_COMMAND} <command>

  pair <CODE> [--name NAME] [--url URL] [--accept-plain-http]
       [--accept-android-terms] [--no-simulator-apps] [--no-autostart] [--yes]
                       Pair this computer with AgentPier (Devices › Computers)
  start                Connect and serve until stopped
  status [--json]      Show the pairing, the connection and autostart
  autostart on|off     Start the bridge when you log in, or not
  autoupdate on|off    Let AgentPier update the bridge, or not
  update [--check] [--now] [--force]
                       Update the bridge now (--check: only say whether one
                       is available; --now: even while a phone is in use;
                       --force: try a version again that failed here)
  adb pair <host:port> <code> | connect <host:port> | disconnect | devices
                       Pair or connect a phone for wireless debugging with the
                       bridge's own adb, or list its phones
  ios apps on|off      Let AgentPier install apps and copy files onto this
                       Mac's iOS Simulators, or not (on by default; an app
                       runs as your user on this Mac; AgentPier's Simulator
                       apps switch sets the same, the last change wins)
  ios team <TEAM_ID>|off
                       Sign AgentPier's UI driver for iPhones with this paid
                       Apple team that Xcode lists on this Mac, or with none
                       (AgentPier's team select sets the same)
  unpair               Unpair this computer
  version              Show this build
`;

const OPTIONS = {
  pair: {
    name: { type: "string" },
    url: { type: "string" },
    "accept-plain-http": { type: "boolean" },
    "accept-android-terms": { type: "boolean" },
    "no-simulator-apps": { type: "boolean" },
    "no-autostart": { type: "boolean" },
    yes: { type: "boolean", short: "y" },
  },
  status: { json: { type: "boolean" } },
  update: {
    check: { type: "boolean" },
    now: { type: "boolean" },
    force: { type: "boolean" },
  },
};
const CODE = /^[A-HJ-NP-Z2-9]{8}$/;
export const NOT_PAIRED = `Not paired. Run: ${BRIDGE_COMMAND} pair <code>`;

class Usage extends Error {}

/** Runs command `argv` and resolves its exit code. */
export async function main(argv, deps = {}) {
  const c = context(deps);
  try {
    const [command, ...rest] = argv;
    if (command === "--help" || command === "-h" || command === "help") {
      c.out(USAGE);
      return EXIT.ok;
    }
    const handler = COMMANDS[command];
    if (!handler) throw new Usage(command ? `Unknown command: ${command}` : "");
    let parsed;
    try {
      parsed = parseArgs({
        args: rest,
        options: OPTIONS[command] ?? {},
        allowPositionals: true,
        strict: true,
      });
    } catch (error) {
      throw new Usage(error.message);
    }
    return await handler(c, parsed.positionals, parsed.values);
  } catch (error) {
    if (!(error instanceof Usage)) throw error;
    if (error.message) c.err(`${error.message}\n`);
    c.err(USAGE);
    return EXIT.usage;
  }
}

function context(deps) {
  const env = deps.env ?? process.env;
  const stdout = deps.stdout ?? process.stdout;
  const stderr = deps.stderr ?? process.stderr;
  const platform = deps.platform ?? process.platform;
  const home = deps.home ?? bridgeHome(env, { platform });
  const stdin = deps.stdin ?? process.stdin;
  return {
    ...deps,
    env,
    platform,
    home,
    stdin,
    fetch: deps.fetch ?? globalThis.fetch,
    timers: deps.timers ?? globalThis,
    bakedUrl: deps.bakedUrl ?? BAKED_URL,
    hostname: deps.hostname ?? os.hostname,
    autostart: deps.autostart ?? autostart({ platform, home, run: deps.run }),
    out: (text) => stdout.write(text),
    err: (text) => stderr.write(text),
    ask: deps.ask ?? ((question) => askTerminal(question, stdin, stderr)),
  };
}

async function askTerminal(question, input, output) {
  const prompt = createInterface({ input, output });
  try {
    return await prompt.question(question);
  } finally {
    prompt.close();
  }
}

/** The address this copy was served by, or null in a development build. */
const servedBy = (value) => (value && !value.startsWith("__") ? value : null);
export const paired = (config) =>
  !!config && !config.unpaired && typeof config.token === "string";
const shortName = (hostname) => hostname().split(".")[0] || "computer";

/** The SHA-256 of this build's file (`self`), or null in a development build. */
export function ownHash({ self, bakedUrl }) {
  if (!self || !servedBy(bakedUrl)) return null;
  try {
    return createHash("sha256").update(fs.readFileSync(self)).digest("hex");
  } catch {
    return null;
  }
}

function claimFailure(result, url) {
  switch (result.error) {
    case "DEVICE_BRIDGE_CODE_INVALID":
      return "The pairing code is wrong, expired or already used. Make a new one in AgentPier (Devices › Computers).";
    case "DEVICE_BRIDGE_NAME_INVALID":
      return "AgentPier did not accept the name. Choose one of 1 to 64 characters with --name.";
    case "DEVICE_BRIDGE_RATE_LIMITED":
      return `Too many pairing attempts. Try again in ${result.retryAfterS ?? 60} s.`;
    case "DEVICE_BRIDGE_FORBIDDEN":
      return `AgentPier refused this address (${url}). Use the command its pairing dialog shows.`;
    default:
      return result.status === 0
        ? `Could not reach AgentPier at ${url} (${result.cause}).`
        : `AgentPier could not pair this computer (${result.error ?? `HTTP ${result.status}`}).`;
  }
}

async function pair(c, positionals, flags) {
  const code = String(positionals[0] ?? "")
    .toUpperCase()
    .replace(/[\s-]/g, "");
  if (positionals.length !== 1 || !CODE.test(code))
    throw new Usage("A pairing code is 8 letters and digits from AgentPier.");
  const address = flags.url ?? servedBy(c.bakedUrl);
  if (!address)
    throw new Usage("This build names no AgentPier. Give its address with --url.");
  const previous = readConfig(c.home);
  let url;
  try {
    const origin = new URL(address).origin;
    const consent =
      flags["accept-plain-http"] ||
      (previous?.url === origin && previous.acceptPlainHttp === true);
    url = checkUrl(address, { acceptPlainHttp: consent }).origin;
  } catch (error) {
    if (error?.code === "URL_NOT_SECURE") {
      c.err(
        `AgentPier is at ${address} over plain http, so this computer's token would travel unencrypted.\n` +
          "If you trust that network, run the command again with --accept-plain-http.\n",
      );
      return EXIT.failed;
    }
    throw new Usage(`Not an AgentPier address: ${address}`);
  }
  const elsewhere = paired(previous) && previous.url !== url;
  if (elsewhere && !flags.yes) {
    const question = `This computer is paired with ${previous.url}. Pair it with ${url} instead? [y/N] `;
    if (!c.stdin.isTTY) {
      c.err(
        `This computer is paired with ${previous.url}. Run the command again with --yes to pair it with ${url} instead.\n`,
      );
      return EXIT.failed;
    }
    if (!/^y(es)?$/i.test((await c.ask(question)).trim())) {
      c.err("Nothing changed.\n");
      return EXIT.failed;
    }
  }
  const same = previous?.url === url;
  const name = flags.name ?? (same ? previous.name : null) ?? shortName(c.hostname);
  const result = await api.claim(c.fetch, url, {
    code,
    name,
    replaces: same && paired(previous) ? previous.token : undefined,
  });
  if (result.status !== 200 || typeof result.token !== "string") {
    c.err(`${claimFailure(result, url)}\n`);
    return EXIT.failed;
  }
  const plain = plainHttpRemote(new URL(url));
  writeConfig(c.home, {
    url,
    token: result.token,
    bridgeId: result.bridgeId,
    name,
    autoUpdate: same ? previous.autoUpdate !== false : true,
    ...(plain ? { acceptPlainHttp: true } : {}),
    ...(flags["accept-android-terms"] || (same && previous.androidTerms)
      ? { androidTerms: true }
      : {}),
    ...(flags["no-simulator-apps"] || (same && previous.simulatorApps === false)
      ? { simulatorApps: false }
      : {}),
    // The Apple team for iPhones stays with the same AgentPier only.
    ...(same && typeof previous.iosTeam === "string"
      ? { iosTeam: previous.iosTeam }
      : {}),
  });
  if (plain)
    c.err(
      "Warning: AgentPier is reached over plain http, so this computer's token travels unencrypted on that network.\n",
    );
  // The old AgentPier forgets this computer, if it can be reached.
  if (elsewhere) await api.unpair(c.fetch, previous.url, previous.token);
  c.out(`Paired as "${name}" with ${url}.\n`);
  if (flags["no-autostart"]) {
    c.out(`Start it with: ${BRIDGE_COMMAND} start\n`);
    return EXIT.ok;
  }
  return startByItself(c, result.bridgeId);
}

/** Turns autostart on and waits up to `waitOnlineMs` (15 s) for the link. */
async function startByItself(c, bridgeId) {
  if (c.autostart.status() === "unsupported") {
    c.out(
      c.home.overridden
        ? `This bridge has its own home (AGENTPIER_DEVICE_BRIDGE_HOME), so it has no autostart. Start it with: ${BRIDGE_COMMAND} start\n`
        : `Autostart is not available here. Start it with: ${BRIDGE_COMMAND} start\n`,
    );
    return EXIT.ok;
  }
  try {
    await c.autostart.on();
  } catch (error) {
    c.err(`Could not turn autostart on (${error?.code || error?.message || "error"}).\n`);
    c.err(`Start it with: ${BRIDGE_COMMAND} start\n`);
    return EXIT.failed;
  }
  const deadline = Date.now() + (c.waitOnlineMs ?? 15_000);
  while (Date.now() < deadline) {
    const state = readState(c.home);
    if (state.online && state.bridgeId === bridgeId) {
      c.out("Connected. The bridge starts by itself when you log in.\n");
      return EXIT.ok;
    }
    await new Promise((resolve) => c.timers.setTimeout(resolve, 250));
  }
  c.err(
    `Paired, but not connected yet. See: ${BRIDGE_COMMAND} status` +
      (c.home.log
        ? ` and ${c.home.log}`
        : " and journalctl --user -u agentpier-device-bridge") +
      "\n",
  );
  return EXIT.failed;
}

function status(c, _positionals, flags) {
  const config = readConfig(c.home);
  const value = {
    paired: paired(config),
    url: config?.url ?? null,
    name: config?.name ?? null,
    online: paired(config) && readState(c.home).online,
    problem: (paired(config) && readState(c.home).problem) || null,
    autostart: c.autostart.status(),
    autoupdate: config?.autoUpdate !== false,
    update: readJson(c.home.update),
  };
  if (flags.json) {
    c.out(`${JSON.stringify(value)}\n`);
    return EXIT.ok;
  }
  const lines = [
    value.paired
      ? `Paired with ${value.url} as "${value.name}".`
      : config?.unpaired
        ? `Unpaired (was ${value.url}). ${NOT_PAIRED}`
        : NOT_PAIRED,
    `Connected: ${value.online ? "yes" : "no"}`,
    `Autostart: ${value.autostart}`,
    `Auto-update: ${value.autoupdate ? "on" : "off"}`,
    `Update: ${value.update?.state ?? "-"}`,
    ...(value.problem ? [`Problem: ${problemText(value.problem)}`] : []),
  ];
  c.out(`${lines.join("\n")}\n`);
  return EXIT.ok;
}

const onOff = (positionals) => {
  if (positionals.length !== 1 || !["on", "off"].includes(positionals[0]))
    throw new Usage("Say on or off.");
  return positionals[0] === "on";
};

async function autostartCommand(c, positionals) {
  // `restart` is install.sh's: it restarts an autostarted bridge on the new files.
  if (positionals.length === 1 && positionals[0] === "restart") {
    if (c.autostart.status() !== "on") return EXIT.ok;
    try {
      await c.autostart.restart();
    } catch (error) {
      c.err(
        `Could not restart the autostarted bridge (${error?.code || "error"}); ` +
          "it runs the new version from its next start.\n",
      );
      return EXIT.failed;
    }
    c.out("Restarted the bridge on the new version.\n");
    return EXIT.ok;
  }
  const wanted = onOff(positionals);
  if (c.autostart.status() === "unsupported") {
    c.err(
      c.home.overridden
        ? "A bridge with its own home (AGENTPIER_DEVICE_BRIDGE_HOME) has no autostart.\n"
        : "Autostart is available on macOS and Linux with systemd only.\n",
    );
    return EXIT.failed;
  }
  if (!wanted) {
    await c.autostart.off({ stop: true });
    c.out("Autostart is off. The bridge no longer starts by itself.\n");
    return EXIT.ok;
  }
  if (!paired(readConfig(c.home))) {
    c.err(`${NOT_PAIRED}\n`);
    return EXIT.failed;
  }
  await c.autostart.on();
  c.out("Autostart is on. The bridge starts by itself when you log in.\n");
  if (c.platform === "linux")
    c.out(
      "To keep it running while you are logged out, run: loginctl enable-linger $USER\n",
    );
  return EXIT.ok;
}

function autoupdate(c, positionals) {
  const wanted = onOff(positionals);
  const config = readConfig(c.home);
  if (!config) {
    c.err(`${NOT_PAIRED}\n`);
    return EXIT.failed;
  }
  writeConfig(c.home, { ...config, autoUpdate: wanted });
  c.out(
    wanted
      ? "Auto-update is on. AgentPier updates the bridge when it is idle.\n"
      : "Auto-update is off. Update the bridge by running the install command again.\n",
  );
  return EXIT.ok;
}

async function unpairCommand(c) {
  const config = readConfig(c.home);
  if (!paired(config)) {
    c.out("Not paired.\n");
    return EXIT.ok;
  }
  const result = await api.unpair(c.fetch, config.url, config.token);
  const { token: _token, bridgeId: _id, ...kept } = config;
  writeConfig(c.home, { ...kept, unpaired: true });
  await c.autostart.off({ stop: true });
  if (result.status === 204 || result.status === 401)
    c.out(`Unpaired. ${config.url} no longer lists this computer.\n`);
  else
    c.err(
      `Unpaired here, but AgentPier at ${config.url} could not be told. ` +
        "Remove the computer there (Devices › Computers).\n",
    );
  return EXIT.ok;
}

// `ios apps on|off`: the owner's choice on this Mac, on unless turned off, also set
// by AgentPier's switch (`ios.settings`, client/ios/ios.js); the last change wins,
// and a running bridge reads it at every use.
function ios(c, positionals) {
  if (positionals[0] === "team") return iosTeam(c, positionals.slice(1));
  if (positionals[0] !== "apps")
    throw new Usage("Say: ios apps on|off, or ios team <TEAM_ID>|off");
  const wanted = onOff(positionals.slice(1));
  const config = readConfig(c.home);
  if (!config) {
    c.err(`${NOT_PAIRED}\n`);
    return EXIT.failed;
  }
  writeConfig(c.home, { ...config, simulatorApps: wanted });
  c.out(
    wanted
      ? `AgentPier may install apps and copy files onto this Mac's iOS Simulators. Apps run as your user on this Mac. Turn it off with: ${BRIDGE_COMMAND} ios apps off\n`
      : `AgentPier no longer installs apps or copies files onto this Mac's iOS Simulators (installed apps still open). Turn it on again with: ${BRIDGE_COMMAND} ios apps on\n`,
  );
  return EXIT.ok;
}

// `ios team <TEAM_ID>|off`: the Apple team the bridge signs its iPhone UI driver
// with (config `iosTeam`, client/ios/iphones.js), also set by AgentPier's team
// select. Only a paid team Xcode lists on this Mac is taken, never a free one.
// Team ids and names are the owner's own and may be printed; nothing else of the
// Xcode accounts is.
async function iosTeam(c, positionals) {
  if (positionals.length !== 1) throw new Usage("Say: ios team <TEAM_ID>|off");
  const wanted = positionals[0] === "off" ? null : positionals[0].toUpperCase();
  if (wanted !== null && !TEAM_ID.test(wanted))
    throw new Usage(
      "A team ID is 10 letters and digits, as Xcode › Settings › Accounts shows it.",
    );
  if (c.platform !== "darwin") {
    c.err("iPhones are served from a Mac with Xcode only.\n");
    return EXIT.failed;
  }
  const config = readConfig(c.home);
  if (!config) {
    c.err(`${NOT_PAIRED}\n`);
    return EXIT.failed;
  }
  const { iosTeam: _previous, ...rest } = config;
  if (wanted === null) {
    writeConfig(c.home, rest);
    c.out(
      `No Apple team is set: AgentPier cannot use iPhones on this Mac until you set one with: ${BRIDGE_COMMAND} ios team <TEAM_ID>\n`,
    );
    return EXIT.ok;
  }
  // A test's fake Xcode must be named by an absolute path, as for `start`
  // (client/ios/iphones.js); anything else would fall back to this Mac's own.
  const fake = c.env.AGENTPIER_DEVICE_BRIDGE_XCRUN;
  if (fake !== undefined && fake !== "" && !path.isAbsolute(fake)) {
    c.err("AGENTPIER_DEVICE_BRIDGE_XCRUN must be an absolute path.\n");
    return EXIT.failed;
  }
  const teams = await (c.xcodeTeams ?? xcodeTeams)({ env: c.env });
  if (!teams) {
    c.err("Could not read the teams of Xcode's accounts on this Mac. Try again.\n");
    return EXIT.failed;
  }
  const found = teams.find((team) => team.id === wanted);
  const paid = teams.filter((team) => !team.free);
  if (!found || found.free) {
    c.err(
      found
        ? `${wanted} (${found.name}) is a free team. iPhones need a paid Apple Developer team.\n`
        : `Xcode on this Mac does not list team ${wanted}. Sign in to its Apple account in Xcode › Settings › Accounts, then try again.\n`,
    );
    c.err(
      paid.length
        ? `Paid teams Xcode lists: ${paid.map((team) => `${team.id} (${team.name})`).join(", ")}\n`
        : "Xcode lists no paid team on this Mac.\n",
    );
    return EXIT.failed;
  }
  writeConfig(c.home, { ...rest, iosTeam: wanted });
  c.out(
    `AgentPier signs its UI driver for iPhones with team ${wanted} (${found.name}). Turn it off with: ${BRIDGE_COMMAND} ios team off\n`,
  );
  return EXIT.ok;
}

function version(c) {
  const hash = ownHash(c);
  const url = servedBy(c.bakedUrl);
  c.out(`${BRIDGE_COMMAND} ${hash ?? "development build"}\n`);
  if (url) c.out(`Served by ${url}\n`);
  return EXIT.ok;
}

function update(c, positionals, flags) {
  if (positionals.length) throw new Usage("update takes no arguments.");
  return updateCommand(c, flags, { running: ownHash(c), paired });
}

function adb(c, positionals) {
  return adbCommand(c, positionals, { running: runningBridge(c) });
}

const COMMANDS = {
  adb,
  ios,
  pair,
  start,
  status,
  autostart: autostartCommand,
  autoupdate,
  update,
  unpair: unpairCommand,
  version,
};
