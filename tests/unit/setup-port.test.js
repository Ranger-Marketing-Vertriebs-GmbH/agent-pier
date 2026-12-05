import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import {
  identifyListener,
  savePort,
  savedPort,
  settlePort,
} from "../../scripts/setup-port.mjs";

const taken =
  (...ports) =>
  async (port) =>
    ports.includes(port);
const foreignAgentPier = async () => ({ agentpier: true, own: false });
const silent = () => {};

function answers(...lines) {
  const asked = [];
  return {
    asked,
    ask: async (question) => {
      asked.push(question);
      return lines.shift() ?? null;
    },
  };
}

test("a free port is used without asking", async () => {
  const port = await settlePort({
    inUse: taken(),
    ask: () => assert.fail("asked"),
    notify: silent,
  });
  assert.equal(port, 4380);
});

test("a requested port is checked instead of the default", async () => {
  assert.equal(await settlePort({ requested: 5000, inUse: taken(4380) }), 5000);
});

test("non-interactive: names the other user's AgentPier and a free --port", async () => {
  await assert.rejects(
    settlePort({
      inUse: taken(4380, 4381),
      identify: foreignAgentPier,
      interactive: false,
    }),
    (error) => {
      assert.equal(
        error.message,
        "Port 4380 is in use by another user's AgentPier. AgentPier does not choose another port on its own. Rerun the installer with --port 4382 to use a free port.",
      );
      return true;
    },
  );
});

test("non-interactive: an unknown holder is another process", async () => {
  await assert.rejects(
    settlePort({
      inUse: taken(4380),
      identify: async () => ({ agentpier: false, own: false }),
      interactive: false,
    }),
    /in use by another process\. .*--port 4381/,
  );
});

test("interactive: Enter takes the first free port that was offered", async () => {
  const notes = [];
  const a = answers("");
  const port = await settlePort({
    inUse: taken(4380, 4382),
    identify: foreignAgentPier,
    interactive: true,
    ask: a.ask,
    notify: (text) => notes.push(text),
  });
  assert.equal(port, 4381);
  assert.deepEqual(notes, [
    "Port 4380 is in use by another user's AgentPier. Free ports: 4381, 4383, 4384.",
  ]);
  assert.deepEqual(a.asked, ["Port for AgentPier [4381]: "]);
});

test("interactive: a typed port is validated and must be free", async () => {
  const notes = [];
  const a = answers("80", "abc", "4382", " 4390 ");
  const port = await settlePort({
    inUse: taken(4380, 4382),
    identify: foreignAgentPier,
    interactive: true,
    ask: a.ask,
    notify: (text) => notes.push(text),
  });
  assert.equal(port, 4390);
  assert.deepEqual(notes.slice(1), [
    "Enter a port number from 1024 to 65535.",
    "Enter a port number from 1024 to 65535.",
    "Port 4382 is in use as well.",
  ]);
});

test("interactive without a terminal answer fails with the --port hint", async () => {
  await assert.rejects(
    settlePort({
      inUse: taken(4380),
      identify: foreignAgentPier,
      interactive: true,
      ask: async () => null,
      notify: silent,
    }),
    /--port 4381/,
  );
});

test("the user's own AgentPier is left to the service inspection on rerun", async () => {
  const own = async () => ({ agentpier: true, own: true });
  assert.equal(
    await settlePort({ inUse: taken(4380), identify: own, ownAgentPier: "keep" }),
    4380,
  );
  await assert.rejects(
    settlePort({ inUse: taken(4380), identify: own, interactive: false }),
    /another AgentPier installation of yours/,
  );
});

test("the chosen port is kept in config.json and read on the next run", (t) => {
  const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), "ap-port-"));
  t.after(() => fs.rmSync(dataDir, { recursive: true, force: true }));
  const file = path.join(dataDir, "config.json");
  fs.writeFileSync(file, JSON.stringify({ remoteUrl: "https://x" }));
  assert.equal(savedPort(dataDir), 4380);
  savePort(dataDir, 4381);
  assert.deepEqual(JSON.parse(fs.readFileSync(file, "utf8")), {
    remoteUrl: "https://x",
    port: 4381,
  });
  assert.equal(savedPort(dataDir), 4381);
  savePort(dataDir, 4380);
  assert.deepEqual(JSON.parse(fs.readFileSync(file, "utf8")), { remoteUrl: "https://x" });
});

test("a saved port is checked when none is requested", async (t) => {
  const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), "ap-port-"));
  t.after(() => fs.rmSync(dataDir, { recursive: true, force: true }));
  savePort(dataDir, 4390);
  assert.equal(await settlePort({ dataDir, inUse: taken(4380) }), 4390);
});

test("Linux listeners are told apart by the socket owner's uid", async (t) => {
  const procRoot = fs.mkdtempSync(path.join(os.tmpdir(), "ap-proc-"));
  t.after(() => fs.rmSync(procRoot, { recursive: true, force: true }));
  fs.mkdirSync(path.join(procRoot, "net"));
  const header =
    "  sl  local_address rem_address   st tx_queue rx_queue tr tm->when retrnsmt   uid  timeout inode";
  const row = (uid) =>
    `   0: 0100007F:111C 00000000:0000 0A 00000000:00000000 00:00000000 00000000  ${uid}        0 12345 1`;
  const fetchImpl = async () => ({ json: async () => ({ application: "agentpier" }) });
  fs.writeFileSync(path.join(procRoot, "net/tcp"), `${header}\n${row(1001)}\n`);
  assert.deepEqual(
    await identifyListener(4380, { platform: "linux", uid: 1000, procRoot, fetchImpl }),
    { agentpier: true, own: false },
  );
  assert.deepEqual(
    await identifyListener(4380, { platform: "linux", uid: 1001, procRoot, fetchImpl }),
    { agentpier: true, own: true },
  );
});
