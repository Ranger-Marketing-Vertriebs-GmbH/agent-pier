// test-runner-timeout-ms: 300000
// Starts real sandboxes: its own timeout class under load (scripts/test-runner.mjs).
import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import http from "node:http";
import os from "node:os";
import path from "node:path";
import { spawn } from "node:child_process";
import {
  wrapWithNono,
  INSTALLATION_ROOT,
} from "../../server/features/nono/nono-launch.js";
import { cliDriver } from "../../server/features/clis/drivers.js";
import { SessionToolsDoor } from "../../server/features/session-tools-door/session-tools-door.js";

function nonoExecutable() {
  for (const directory of (process.env.PATH || "").split(path.delimiter).filter(Boolean))
    try {
      const candidate = path.join(directory, "nono");
      fs.accessSync(candidate, fs.constants.X_OK);
      if (fs.statSync(candidate).isFile()) return candidate;
    } catch {}
  return null;
}
const executable = nonoExecutable();
// --open-port under a blocking profile is verified on macOS only (facts R1b).
const options = !executable
  ? { skip: "nono is not installed" }
  : process.platform !== "darwin"
    ? { skip: "--open-port under a blocking profile is unverified on Linux (facts R1b)" }
    : {};

const bearer = `fixture-session.${"ab".repeat(32)}`;
// A sandboxed process asks the door like a CLI does and prints the status it got.
const probe = `fetch(process.argv[1], {
  method: "POST",
  headers: { authorization: "Bearer ${bearer}", "content-type": "application/json" },
  body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "ping" }),
}).then((r) => console.log("status", r.status), (e) => console.log("failed", e.cause?.code || e.message));`;

async function setup(t) {
  // Scratch under the repo's .cache: nono refuses grants overlapping its state root.
  const scratch = path.join(INSTALLATION_ROOT, ".cache");
  fs.mkdirSync(scratch, { recursive: true });
  const root = fs.mkdtempSync(path.join(scratch, "nono-door-"));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  fs.mkdirSync(path.join(root, "work"));
  fs.mkdirSync(path.join(root, "data"));
  const profile = path.join(root, "profile.json");
  fs.writeFileSync(
    profile,
    JSON.stringify({
      meta: { name: "agentpier-door-loopback" },
      groups: { include: ["system_read_macos", "system_read_linux_core"], exclude: [] },
      workdir: { access: "readwrite" },
      filesystem: { allow: [], read: [], write: [], deny: [] },
      network: { block: true },
    }),
  );
  // The session socket the door forwards to lies outside the sandbox.
  const sockets = fs.mkdtempSync(path.join(os.tmpdir(), "apd-"));
  t.after(() => fs.rmSync(sockets, { recursive: true, force: true }));
  const socketPath = path.join(sockets, "s.sock");
  const backend = http.createServer((req, res) => {
    req.resume();
    req.on("end", () =>
      res
        .writeHead(200, { "content-type": "application/json" })
        .end('{"jsonrpc":"2.0","id":1,"result":{}}'),
    );
  });
  await new Promise((resolve) => backend.listen(socketPath, resolve));
  t.after(() => new Promise((resolve) => backend.close(resolve)));
  const door = new SessionToolsDoor({
    dataDir: path.join(root, "data"),
    sockets: { agentbus: () => null, memory: () => null, session: () => socketPath },
    log: { warn: () => {} },
  });
  await door.start();
  t.after(() => door.close());
  return { root, profile, door };
}

/**
 * Runs the probe in the sandbox with the launch the door admits (its certificate in
 * NODE_EXTRA_CA_CERTS, the open port, the read grant), changed by `change`.
 */
function runSandboxed({ root, profile, door }, change = (launch) => launch) {
  const work = path.join(root, "work");
  const admitted = door.admit(
    {
      command: process.execPath,
      args: ["-e", probe, door.url("session")],
      env: { PATH: process.env.PATH, HOME: root },
    },
    cliDriver("claude"),
  );
  const wrapped = wrapWithNono({
    executable,
    profile,
    cwd: work,
    launch: change(admitted),
  });
  const child = spawn(wrapped.command, wrapped.args, {
    cwd: work,
    env: wrapped.env,
    stdio: ["ignore", "pipe", "pipe"],
  });
  let output = "";
  child.stdout.on("data", (chunk) => (output += chunk));
  child.stderr.on("data", (chunk) => (output += chunk));
  const timer = setTimeout(() => child.kill("SIGKILL"), 60_000);
  return new Promise((resolve) =>
    child.on("close", () => {
      clearTimeout(timer);
      resolve(output);
    }),
  );
}

test(
  "a network-blocking sandbox reaches the session tools door only through its open port and certificate grant",
  options,
  async (t) => {
    const f = await setup(t);
    const open = await runSandboxed(f);
    const closed = await runSandboxed(f, (launch) => ({ ...launch, openPorts: [] }));
    // Without the read grant the CLI cannot load the door's certificate and refuses it.
    const unread = await runSandboxed(f, (launch) => ({
      ...launch,
      sandboxGrants: launch.sandboxGrants.filter(
        (grant) => grant.path !== f.door.certFile,
      ),
    }));
    const outcome = (text) => text.match(/^(status|failed) .*$/m)?.[0];
    t.diagnostic(
      `admitted: ${outcome(open)}; no port: ${outcome(closed)}; no grant: ${outcome(unread)}`,
    );
    assert.match(open, /status 200/);
    assert.doesNotMatch(closed, /status 200/);
    assert.doesNotMatch(unread, /status 200/);
  },
);
