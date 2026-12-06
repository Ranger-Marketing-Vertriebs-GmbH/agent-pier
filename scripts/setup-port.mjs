import fs from "node:fs";
import net from "node:net";
import path from "node:path";
import { execFile } from "node:child_process";
import { promisify } from "node:util";
import { readJSON, writePrivate } from "../server/lib/storage.js";
import { openTerminal } from "./vault-offer.mjs";

// The web port of an installation. AgentPier never moves to another port on its own:
// a taken port is reported, and only the person installing chooses a different one,
// on the terminal or with --port. The chosen port is kept in the data directory's
// config.json, where the server reads it.

const execute = promisify(execFile);
export const DEFAULT_PORT = 4380;
const ATTEMPTS = 5;

export function validPort(value) {
  const port = typeof value === "number" ? value : Number(String(value ?? "").trim());
  return Number.isInteger(port) && port >= 1024 && port <= 65535 ? port : null;
}

/** The port in the data directory's config.json, or the default. */
export function savedPort(dataDir) {
  const saved = readJSON(path.join(dataDir, "config.json"), {});
  return validPort(saved.port) ?? DEFAULT_PORT;
}

/** Writes `port` into config.json, keeping every other setting; the default is left out. */
export function savePort(dataDir, port) {
  const file = path.join(dataDir, "config.json");
  const saved = readJSON(file, {});
  if (saved.port === port || (port === DEFAULT_PORT && saved.port === undefined)) return;
  const next = { ...saved, port };
  if (port === DEFAULT_PORT) delete next.port;
  writePrivate(file, next);
}

const connects = (port) =>
  new Promise((resolve) => {
    const socket = net.connect({ host: "127.0.0.1", port });
    const done = (value) => {
      socket.destroy();
      resolve(value);
    };
    socket.setTimeout(1000, () => done(false));
    socket.once("connect", () => done(true));
    socket.once("error", () => done(false));
  });

const bindable = (port) =>
  new Promise((resolve) => {
    const server = net.createServer();
    server.once("error", () => resolve(false));
    server.listen({ host: "127.0.0.1", port, exclusive: true }, () =>
      server.close(() => resolve(true)),
    );
  });

/** Whether something already listens on (or holds) the loopback port. */
export async function portInUse(port) {
  return (await connects(port)) || !(await bindable(port));
}

// Linux: the listening sockets' owners from /proc/net/tcp{,6}. macOS: lsof lists only
// the user's own processes without root.
async function ownListener(port, { platform, uid, procRoot, run }) {
  if (platform === "linux") {
    const hex = `:${port.toString(16).toUpperCase().padStart(4, "0")}`;
    const owners = [];
    for (const family of ["tcp", "tcp6"])
      try {
        for (const row of fs
          .readFileSync(path.join(procRoot, "net", family), "utf8")
          .trim()
          .split("\n")
          .slice(1)) {
          const fields = row.trim().split(/\s+/);
          if (fields[1]?.endsWith(hex) && fields[3] === "0A")
            owners.push(Number(fields[7]));
        }
      } catch {
        // No IPv6 table.
      }
    return owners.length > 0 && owners.every((owner) => owner === uid);
  }
  try {
    const { stdout } = await run("lsof", ["-nP", "-t", `-iTCP:${port}`, "-sTCP:LISTEN"], {
      encoding: "utf8",
      timeout: 10000,
    });
    return String(stdout).trim().length > 0;
  } catch {
    return false;
  }
}

async function runsAgentPier(port, fetchImpl) {
  try {
    const response = await fetchImpl(`http://127.0.0.1:${port}/api/health`, {
      signal: AbortSignal.timeout(1500),
      redirect: "error",
    });
    return (await response.json())?.application === "agentpier";
  } catch {
    return false;
  }
}

/** Who holds a taken port: { agentpier, own }. */
export async function identifyListener(
  port,
  {
    platform = process.platform,
    uid = process.getuid?.(),
    procRoot = "/proc",
    run = execute,
    fetchImpl = fetch,
  } = {},
) {
  return {
    agentpier: await runsAgentPier(port, fetchImpl),
    own: await ownListener(port, { platform, uid, procRoot, run }),
  };
}

export function describeListener({ agentpier, own }) {
  if (agentpier && own) return "another AgentPier installation of yours";
  if (agentpier) return "another user's AgentPier";
  return "another process";
}

/** The next `count` free ports after `port`. */
export async function freePorts(port, { inUse = portInUse, count = 3 } = {}) {
  const found = [];
  for (let next = port + 1; next <= 65535 && found.length < count; next++)
    if (next - port > 200) break;
    else if (!(await inUse(next))) found.push(next);
  return found;
}

// Asks on the terminal (stderr side), never on stdout, which carries the JSON result.
export async function askOnTerminal(question) {
  const terminal = openTerminal();
  if (!terminal) return null;
  try {
    terminal.write(question);
    return await terminal.readLine(new AbortController().signal);
  } finally {
    terminal.close();
  }
}

/**
 * Settles the web port before anything is installed. Resolves with the port to use,
 * or throws with a message that names the conflict and a free port for --port.
 * `ownAgentPier: "keep"` leaves the port to a later service inspection when the
 * user's own AgentPier holds it (a rerun of setup finds its running service there).
 */
export async function settlePort({
  requested,
  dataDir,
  ownAgentPier = "conflict",
  interactive = Boolean(process.stdin.isTTY || process.stderr.isTTY),
  inUse = portInUse,
  identify = identifyListener,
  ask = askOnTerminal,
  notify = (text) => console.error(text),
}) {
  const port = requested ?? (dataDir ? savedPort(dataDir) : DEFAULT_PORT);
  if (!(await inUse(port))) return port;
  const listener = await identify(port);
  if (ownAgentPier === "keep" && listener.agentpier && listener.own) return port;
  const holder = describeListener(listener);
  const candidates = await freePorts(port, { inUse });
  if (!candidates.length)
    throw Error(
      `Port ${port} is in use by ${holder}, and no free port follows it. Rerun the installer with --port <port>.`,
    );
  const conflict = `Port ${port} is in use by ${holder}.`;
  if (!interactive)
    throw Error(
      `${conflict} AgentPier does not choose another port on its own. Rerun the installer with --port ${candidates[0]} to use a free port.`,
    );
  notify(`${conflict} Free ports: ${candidates.join(", ")}.`);
  for (let attempt = 0; attempt < ATTEMPTS; attempt++) {
    const answer = await ask(`Port for AgentPier [${candidates[0]}]: `);
    if (answer === null)
      throw Error(`${conflict} Rerun the installer with --port ${candidates[0]}.`);
    if (!answer.trim()) return candidates[0];
    const chosen = validPort(answer);
    if (!chosen) notify("Enter a port number from 1024 to 65535.");
    else if (await inUse(chosen)) notify(`Port ${chosen} is in use as well.`);
    else return chosen;
  }
  throw Error(`${conflict} Rerun the installer with --port ${candidates[0]}.`);
}
