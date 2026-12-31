import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { randomBytes } from "node:crypto";
import { execFile } from "node:child_process";
import { promisify } from "node:util";
import { createApplication } from "../../server/app.js";
import { tmuxSocketPath } from "../../server/features/sessions/tmux-naming.js";
import { writeAssistantFeature } from "../../server/features/assistants/assistant-feature.js";
// Also when a file runs without the test runner: its tmux servers never outlive it.
// An app writes Composer orders under the writer lock: never the live one.
import "./composer-writes.js";
import "./tmux-reaper.js";

const execute = promisify(execFile);
const authenticatedOrigins = new Map();
// Explicit authenticated client for suites that exercise raw fetch options.
export function fixtureFetch(input, options = {}) {
  const cookie = authenticatedOrigins.get(new URL(input).origin);
  if (!cookie) throw new Error("No authenticated fixture owns this origin");
  return fetch(input, { ...options, headers: { cookie, ...options.headers } });
}

/** Fixture options for suites that exercise assistants, which are opt-in. */
export const enabledAssistants = {
  prepareDataDir: (dataDir) => writeAssistantFeature(dataDir, { enabled: true }),
};

/**
 * Stands in for running a coding CLI's MCP status command: Codex answers with no
 * servers. A suite opts into running the detected binary (a fake one first on PATH,
 * never the real CLI) with `realCliOAuthStatus: true`.
 */
export const fakeCliOAuthRun = async () => ({ stdout: "[]" });
/** Fixtures never run the real Tailscale CLI (session previews' Serve registrations). */
export const refuseTailscale = () => {
  throw new Error("Fixtures do not run tailscale.");
};
/** Fixtures never run the macOS keychain tool (managed Claude Code logins). */
export const refuseKeychain = async () => {
  throw new Error("Fixtures do not read the keychain.");
};
/** Fixtures never fetch scrcpy's server for phones (phone-kit.js) unless a suite gives a fetch. */
export const refuseKitDownload = async () => {
  throw new Error("Fixtures do not download the phone kit.");
};
/** Brokered CLI logins never start a CLI in a fixture unless a suite opts in as above. */
export const refuseCliLogin = () => {
  throw new Error("Fixtures do not start coding CLI logins.");
};

/**
 * Awaits one fixture step. A step still pending after `slowStepMs` is named on stderr,
 * so a test that times out in its fixture says what the fixture was waiting on.
 */
export const slowStepMs = 30000;
export async function fixtureStep(label, action, { after = slowStepMs } = {}) {
  const started = Date.now();
  const timer = setInterval(() => {
    const seconds = Math.round((Date.now() - started) / 1000);
    console.error(`applicationFixture: still waiting on ${label} after ${seconds} s`);
  }, after);
  timer.unref();
  try {
    return await action();
  } finally {
    clearInterval(timer);
  }
}

/** Owns one temporary app, its private tmux socket and every fixture it launches. */
const unreachableNodePin = {
  version: "0.0.1",
  baseUrl: "http://127.0.0.1:9/no-node-in-tests",
  checksums: Object.fromEntries(
    ["darwin-arm64", "darwin-x64", "linux-arm64", "linux-x64"].map((p) => [
      p,
      "0".repeat(64),
    ]),
  ),
};

export async function applicationFixture(t, overrides = {}) {
  const {
    authenticateFixture = true,
    listenPort = 0,
    prepareDataDir,
    realCliOAuthStatus = false,
    requestTimeoutMs = 10000,
    ...configuration
  } = overrides;
  if (!realCliOAuthStatus) {
    configuration.cliOAuthRun ??= fakeCliOAuthRun;
    configuration.cliLoginSpawn ??= refuseCliLogin;
  }
  // Fixtures never ask a release channel on their own; a test may switch it on.
  configuration.updateCheck ??= false;
  // Nor ask the developer's own CLIs for their plan limits.
  configuration.planLimits ??= false;
  configuration.tailscaleRun ??= refuseTailscale;
  configuration.keychainRun ??= refuseKeychain;
  configuration.deviceBridges = {
    ...configuration.deviceBridges,
    kit: { fetchImpl: refuseKitDownload, ...configuration.deviceBridges?.kit },
    // A bridge's own Node never comes from nodejs.org in a test: one that runs the
    // served install.sh passes a local stand-in (fake-node-dist.js).
    node: configuration.deviceBridges?.node ?? unreachableNodePin,
  };
  let cookie = "";
  const root = await fs.realpath(
    await fs.mkdtemp(path.join(os.tmpdir(), "agentpier-blackbox-")),
  );
  const dataDir = path.join(root, "data");
  // A short home under /tmp: session SSH agent sockets live below it and must fit the
  // socket path limit (104 bytes on macOS), where os.tmpdir() is too long.
  const home = await fs.realpath(await fs.mkdtemp("/tmp/aph-"));
  // The home folder stands for no project, so sessions that need one use this folder.
  const project = path.join(root, "fixture-project");
  await fs.mkdir(project, { mode: 0o700 });
  let application;
  let listOwnedSessions;
  let url;
  let disposed = false;
  let starting;
  const expectedSocket = tmuxSocketPath(dataDir);

  async function start() {
    if (disposed) throw new Error("The test ended before its application started.");
    application = await fixtureStep("createApplication", () =>
      createApplication({ ...configuration, dataDir, home, port: listenPort }),
    );
    listOwnedSessions = application.sessions.list.bind(application.sessions);
    if (application.sessions.socketPath !== expectedSocket) {
      await application.close();
      throw new Error("Fixture refuses a tmux socket outside its unique data directory.");
    }
    await fixtureStep(
      "the HTTP server to listen",
      () =>
        new Promise((resolve, reject) => {
          application.server.once("error", reject);
          application.server.listen(listenPort, "127.0.0.1", () => {
            application.server.removeListener("error", reject);
            resolve();
          });
        }),
    );
    url = `http://127.0.0.1:${application.server.address().port}`;
    if (authenticateFixture) {
      if (!application.login.configured) {
        const token = await application.login.setup({
          username: "fixture",
          password: randomBytes(24).toString("hex"),
        });
        cookie = `agentpier_session=${token}`;
      }
      authenticatedOrigins.set(url, cookie);
    }
  }

  async function dispose() {
    if (disposed) return;
    disposed = true;
    // A test that times out ends while its application still starts: started after
    // this, it would never be closed and keep the test process alive.
    await starting?.catch(() => {});
    authenticatedOrigins.delete(url);
    // Local brokers keep their sockets in /tmp folders hashed from this data directory;
    // closing removes only the socket, so the fixture removes the folders too.
    const socketFolders = [
      application?.requests?.socketPath,
      application?.sessionMcp?.socketPath,
      application?.sshManagement?.broker?.socketPath,
      application?.memoryIntegration?.broker?.socketPath,
      application?.agentbus?.broker?.transport?.socketPath,
    ]
      .filter(
        (socket) => typeof socket === "string" && socket.startsWith("/tmp/agentpier-"),
      )
      .map((socket) => path.dirname(socket));
    try {
      if (application) {
        try {
          const sessions = await fixtureStep("the session list", listOwnedSessions);
          for (const session of sessions) {
            if (session.status === "running")
              await fixtureStep(`session ${session.id} to stop`, () =>
                application.sessions.stop(session.id),
              );
          }
        } finally {
          await fixtureStep("application.close()", () => application.close());
        }
      }
    } finally {
      // Never use the default tmux server or a socket discovered outside this fixture.
      if (application?.sessions.socketPath === expectedSocket) {
        await fixtureStep("tmux kill-server", () =>
          execute(application.sessions.tmuxPath, ["-S", expectedSocket, "kill-server"], {
            timeout: 3000,
          }).catch(() => {}),
        );
        await fs.rm(path.dirname(expectedSocket), {
          recursive: true,
          force: true,
        });
      }
      await fixtureStep("the removal of the fixture folders", async () => {
        for (const folder of socketFolders)
          await fs.rm(folder, { recursive: true, force: true }).catch(() => {});
        await fs.rm(root, {
          recursive: true,
          force: true,
          maxRetries: 5,
          retryDelay: 100,
        });
        await fs.rm(home, {
          recursive: true,
          force: true,
          maxRetries: 5,
          retryDelay: 100,
        });
      });
    }
  }

  t.after(dispose);
  // A test that timed out during the steps above has run its hooks already.
  if (t.signal?.aborted) {
    await dispose();
    throw new Error("The test ended before its application started.");
  }
  try {
    // Seeds the disposable data directory before the first start, e.g. feature state.
    starting = (async () => {
      await prepareDataDir?.(dataDir);
      await start();
    })();
    await starting;
  } catch (error) {
    await dispose();
    throw error;
  }

  return {
    root,
    dataDir,
    home,
    project,
    get application() {
      return application;
    },
    get cookie() {
      return cookie;
    },
    get url() {
      return url;
    },
    async request(
      endpoint,
      { method = "GET", body, origin = url, headers = {}, ...options } = {},
    ) {
      const target = new URL(endpoint, url);
      if (target.origin !== url || target.username || target.password) {
        throw new Error("Fixture requests must target their own application origin.");
      }
      return fetch(target, {
        signal: AbortSignal.timeout(requestTimeoutMs),
        ...options,
        method,
        headers: {
          ...(cookie ? { cookie } : {}),
          ...(origin === null ? {} : { origin }),
          ...(body === undefined ? {} : { "content-type": "application/json" }),
          ...headers,
        },
        ...(body === undefined ? {} : { body: JSON.stringify(body) }),
      });
    },
    async restart() {
      authenticatedOrigins.delete(url);
      await application.close();
      await (starting = start());
    },
    dispose,
  };
}
