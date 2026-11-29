import path from "node:path";
import { adbChannels } from "./adb-channels.js";
import {
  AdbServer,
  adbEnvironment,
  adbHome,
  adbPort,
  adbTools,
  runFile,
} from "./adb-tools.js";
import { PhoneTracker } from "./adb-tracker.js";
import { BlobCache } from "./blob-cache.js";
import { readConfig } from "./bridge-home.js";

/*
 * The Android side of a running device bridge (`start`, main.js): adb found or
 * fetched (adb-tools.js), the bridge's own adb server, the phones it finds
 * (adb-tracker.js) and the channels AgentPier opens to them (adb-channels.js).
 *
 * - `capabilities()` is the hello's `{ android: { adb, problem } }`: `adb` is
 *   `{ version, origin }` while the server runs, `problem` why phones cannot be
 *   served (ADB_* of adb-tools.js). It resolves at once when the pinned tools must
 *   be downloaded first (`ADB_DOWNLOADING`), so the link connects meanwhile;
 *   every later change is sent on the current link as `{ t: "capabilities",
 *   capabilities }`.
 * - A failure to set up (a folder that cannot be made, a full disk) is a problem
 *   (ADB_SETUP_FAILED), never a crash of `start`.
 * - `welcomed(link)` sends the phones and the capabilities on that link now, and
 *   the phones at every change while it lives (`{ t: "phones", list }`).
 * - A server that ends by itself is started again after `restartMs`.
 * - `stop()` ends a download, the tracker and the server; `stopNow()` signals the
 *   server at the process's exit.
 * - `cache` and `uploads` are the bridge's blob cache and its uploads
 *   (blob-uploads.js) when start-command.js shares them with the simulators.
 */
export async function startAndroid({
  home,
  env = process.env,
  config,
  platform,
  arch,
  fetch,
  manifest,
  spawn,
  run,
  log = () => {},
  restartMs = 5000,
  cache: sharedCache = null,
  uploads = null,
}) {
  const port = adbPort(env);
  const adbEnv = adbEnvironment({ base: env, home: adbHome(home), port });
  const aborted = new AbortController();
  let tools = null;
  let problem = null;
  let server = null;
  let tracker = null;
  let channels = null;
  let link = null;
  let stopped = false;
  let restart = null;
  const capabilities = () => ({
    android: {
      adb: problem || !tools ? null : { version: tools.version, origin: tools.origin },
      problem: problem ?? (tools ? null : "ADB_DOWNLOADING"),
    },
  });
  const send = (list) => {
    if (link && !link.mux.closed) link.mux.send({ t: "phones", list });
  };
  const tell = () => {
    if (link && !link.mux.closed)
      link.mux.send({ t: "capabilities", capabilities: capabilities() });
  };
  let downloading;
  const started = new Promise((resolve) => (downloading = resolve));
  const setup = (async () => {
    const found = await adbTools({
      home,
      env,
      platform,
      arch,
      manifest,
      fetch,
      run,
      acceptTerms: config?.androidTerms === true,
      log,
      signal: aborted.signal,
      onDownload: () => downloading("ADB_DOWNLOADING"),
    });
    if (found.problem) {
      problem = found.problem;
      log(`Phones cannot be served here (${problem}).`);
      return;
    }
    if (stopped) return;
    server = new AdbServer({ adb: found.adb, port, env: adbEnv, spawn, log });
    try {
      await server.start();
      log(`adb ${found.version} (${found.origin}) serves phones on port ${port}.`);
    } catch (error) {
      server = null;
      problem =
        error?.code === "ADB_PORT_IN_USE" ? "ADB_PORT_IN_USE" : "ADB_SERVER_FAILED";
      log(
        problem === "ADB_PORT_IN_USE"
          ? `Another program holds the bridge's adb port ${port}; set AGENTPIER_DEVICE_BRIDGE_ADB_PORT to a free one.`
          : `The bridge's adb server did not start on port ${port}.`,
      );
      return;
    }
    const current = server;
    current.onExit = () => {
      if (stopped) return;
      restart = setTimeout(() => {
        restart = null;
        if (!stopped)
          current.start().catch(() => log("The adb server did not start again."));
      }, restartMs);
      restart.unref?.();
    };
    const cache = sharedCache ?? new BlobCache({ dir: path.join(home.cache, "blobs") });
    tracker = new PhoneTracker({
      open: (requests) => current.open(requests),
      exec: (serial, args) =>
        runFile(found.adb, ["-s", serial, ...args], { env: adbEnv }),
      onChange: send,
      log,
    });
    channels = adbChannels({
      adb: found.adb,
      env: adbEnv,
      server: current,
      cache,
      tracker,
      ...(spawn && { spawn }),
      ...(uploads && { uploads }),
      log,
    });
    tools = found;
    if (stopped) return;
    tracker.start();
  })()
    .catch(async (error) => {
      problem = "ADB_SETUP_FAILED";
      tracker?.stop();
      tracker = channels = null;
      await server?.stop();
      server = null;
      log(`Could not set up adb for phones (${error?.code || error?.name || "error"}).`);
    })
    .then(() => {
      if (!tools && !problem) problem = "ADB_SETUP_FAILED";
      tell();
    });
  // Wait for the setup unless the pinned tools are being downloaded.
  await Promise.race([setup, started]);
  return {
    capabilities,
    /** Settles when adb is set up (or could not be). */
    ready: setup,
    open: (channel, message) => {
      if (!channels)
        throw Object.assign(new Error(problem ?? "starting"), {
          code: "DEVICE_BRIDGE_ADB_UNAVAILABLE",
        });
      return channels.open(channel, message);
    },
    messages: {
      "blob.has": (message) => channels?.blobHas(message) ?? { has: false },
    },
    welcomed(current) {
      link = current;
      current.ended.then(() => link === current && (link = null));
      tell();
      if (tracker) send(tracker.list());
    },
    async stop() {
      stopped = true;
      aborted.abort();
      clearTimeout(restart);
      await setup;
      tracker?.stop();
      await server?.stop();
    },
    stopNow() {
      stopped = true;
      aborted.abort();
      server?.stopNow();
    },
  };
}

// What `agentpier-device-bridge adb` may run on the bridge's own adb server: pairing
// and connecting a phone for wireless debugging, and the list of its phones.
const ADB_VERBS = {
  pair: [2, 2],
  connect: [1, 1],
  disconnect: [0, 1],
  devices: [0, 0],
};
const ADDRESS = /^[\w.:[\]-]{1,100}$/;

/**
 * `agentpier-device-bridge adb pair <host:port> <code> | connect <host:port> |
 * disconnect [<host:port>] | devices`: the bridge's adb (its own keys, server and
 * port), so a phone paired for wireless debugging here is the bridge's phone. The
 * bridge must run (its server holds the phones). Resolves the exit code.
 */
export async function adbCommand(c, positionals, { running, run = runFile } = {}) {
  const [verb, ...rest] = positionals;
  const arity = ADB_VERBS[verb];
  if (
    !arity ||
    rest.length < arity[0] ||
    rest.length > arity[1] ||
    !rest.every((word) => ADDRESS.test(word))
  ) {
    c.err(
      "Usage: agentpier-device-bridge adb pair <host:port> <code> | connect <host:port> | disconnect [<host:port>] | devices\n",
    );
    return 2;
  }
  if (!running) {
    c.err("The bridge is not running. Start it first: agentpier-device-bridge start\n");
    return 1;
  }
  const config = readConfig(c.home);
  const tools = await adbTools({
    home: c.home,
    env: c.env,
    platform: c.platform,
    fetch: c.fetch,
    acceptTerms: config?.androidTerms === true,
  });
  if (tools.problem) {
    c.err(`adb is not usable here (${tools.problem}).\n`);
    return 1;
  }
  const port = adbPort(c.env);
  const env = adbEnvironment({ base: c.env, home: adbHome(c.home), port });
  const answer = await run(tools.adb, ["-P", String(port), verb, ...rest], {
    env,
    timeoutMs: 60_000,
  });
  if (answer.stdout) c.out(answer.stdout);
  if (answer.stderr) c.err(answer.stderr);
  return answer.code === 0 ? 0 : 1;
}
