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

/*
 * The Android side of a running device bridge (`start`, main.js): adb found or
 * fetched (adb-tools.js), the bridge's own adb server, the phones it finds
 * (adb-tracker.js) and the channels AgentPier opens to them (adb-channels.js).
 *
 * - `capabilities()` is the hello's `{ android: { adb, problem } }`: `adb` is
 *   `{ version, origin }` while the server runs, `problem` why phones cannot be
 *   served (ADB_* of adb-tools.js).
 * - `welcomed(link)` sends the phones on that link now and at every change while
 *   it lives (`{ t: "phones", list }`).
 * - A server that ends by itself is started again after `restartMs`.
 * - `stop()` ends the tracker and the server; `stopNow()` signals the server at
 *   the process's exit.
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
}) {
  const port = adbPort(env);
  const adbEnv = adbEnvironment({ base: env, home: adbHome(home), port });
  const tools = await adbTools({
    home,
    env,
    platform,
    arch,
    manifest,
    fetch,
    run,
    acceptTerms: config?.androidTerms === true,
    log,
  });
  let problem = tools.problem;
  let server = null;
  let tracker = null;
  let channels = null;
  let link = null;
  let stopped = false;
  let restart = null;
  const send = (list) => {
    if (link && !link.mux.closed) link.mux.send({ t: "phones", list });
  };
  if (!problem) {
    server = new AdbServer({ adb: tools.adb, port, env: adbEnv, spawn, log });
    try {
      await server.start();
      log(`adb ${tools.version} (${tools.origin}) serves phones on port ${port}.`);
    } catch {
      problem = "ADB_SERVER_FAILED";
      log(`The bridge's adb server did not start on port ${port}.`);
    }
  } else log(`Phones cannot be served here (${problem}).`);
  if (!problem) {
    server.onExit = () => {
      if (stopped) return;
      restart = setTimeout(() => {
        restart = null;
        if (!stopped)
          server.start().catch(() => log("The adb server did not start again."));
      }, restartMs);
      restart.unref?.();
    };
    const cache = new BlobCache({ dir: path.join(home.cache, "blobs") });
    const exec = (serial, args) =>
      runFile(tools.adb, ["-s", serial, ...args], { env: adbEnv });
    tracker = new PhoneTracker({
      open: (requests) => server.open(requests),
      exec,
      onChange: send,
      log,
    });
    tracker.start();
    channels = adbChannels({
      adb: tools.adb,
      env: adbEnv,
      server,
      cache,
      tracker,
      ...(spawn && { spawn }),
      log,
    });
  }
  return {
    capabilities: () => ({
      android: {
        adb: problem ? null : { version: tools.version, origin: tools.origin },
        problem: problem ?? null,
      },
    }),
    open: (channel, message) => {
      if (!channels)
        throw Object.assign(new Error(problem), {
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
      if (tracker) send(tracker.list());
    },
    async stop() {
      stopped = true;
      clearTimeout(restart);
      tracker?.stop();
      await server?.stop();
    },
    stopNow() {
      stopped = true;
      server?.stopNow();
    },
  };
}
