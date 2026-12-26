// The server's relay door joins a session's ProxyCommand to the vault's SFTP relay only
// for an assigned password SFTP access whose password the vault holds, and closes every
// other connection without writing a byte. The vault's relay is a fake that records
// what it receives.
import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { randomUUID } from "node:crypto";
import fs from "node:fs";
import net from "node:net";
import path from "node:path";
import test from "node:test";
import { sshManagementFixture } from "../helpers/ssh-management.js";
import { sshRelayDoorSocket } from "../../server/features/ssh/ssh-management-client.js";
import {
  DOOR_LINE_MAX,
  DOOR_PER_SESSION,
  doorLine,
  parseDoorLine,
} from "../../server/features/ssh/ssh-relay-door-wire.js";
import { relayProxyScript } from "../../server/features/ssh/ssh-session-config.js";
import { sshKeyPair } from "../helpers/sftp-server.js";

const publicLine = () => sshKeyPair().public.split(/\s+/).slice(0, 2).join(" ");

// A fake vault relay: each connection's received bytes, and a greeting written back.
async function fakeRelay(t) {
  const dir = fs.mkdtempSync("/tmp/apv-");
  const socket = path.join(dir, "a.relay.sock");
  const connections = [];
  const server = net.createServer((peer) => {
    const entry = { peer, received: Buffer.alloc(0), closed: false };
    entry.done = new Promise((resolve) => peer.once("close", resolve));
    peer.on("data", (chunk) => {
      entry.received = Buffer.concat([entry.received, chunk]);
    });
    peer.on("error", () => {});
    peer.once("close", () => (entry.closed = true));
    connections.push(entry);
    peer.write("from-relay");
  });
  await new Promise((resolve) => server.listen(socket, resolve));
  t.after(async () => {
    for (const entry of connections) entry.peer.destroy();
    await new Promise((resolve) => server.close(resolve));
    fs.rmSync(dir, { recursive: true, force: true });
  });
  return { socket, connections };
}

async function until(condition) {
  for (let i = 0; i < 400 && !condition(); i += 1)
    await new Promise((resolve) => setTimeout(resolve, 10));
  assert.ok(condition(), "condition reached");
}

// A client of the door: what it received and when it closed.
function client(socketPath, ...writes) {
  const peer = net.connect(socketPath);
  const state = { peer, received: Buffer.alloc(0) };
  peer.on("data", (chunk) => {
    state.received = Buffer.concat([state.received, chunk]);
  });
  peer.on("error", () => {});
  state.closed = new Promise((resolve) => peer.once("close", resolve));
  peer.once("connect", () => {
    for (const data of writes) peer.write(data);
  });
  return state;
}

async function doorFixture(t, relayDoor = {}) {
  const events = [];
  const f = await sshManagementFixture(t, {
    audit: { append: (event) => events.push(event) },
    relayDoor,
  });
  const relay = await fakeRelay(t);
  const one = await f.session("one");
  const two = await f.session("two");
  const { store, grants } = f.management;
  const base = {
    host: "sftp.example.test",
    port: 22,
    username: "deploy",
    hostKey: publicLine(),
  };
  const create = (fields) => store.create({ ...base, type: "sftp", ...fields });
  const password = await create({
    name: "Password webspace",
    auth: "password",
    password: randomUUID(),
  });
  const other = await create({
    name: "Unassigned",
    auth: "password",
    password: randomUUID(),
  });
  const keyHost = await create({ name: "Key webspace", auth: "key" });
  const backend = {
    mode: "vault",
    location: () => "vault",
    relay: { socket: relay.socket, hostKey: publicLine() },
  };
  store.passwordBackend = backend;
  await grants.set(one.record, [password.id, keyHost.id]);
  await grants.set(two.record, [password.id]);
  const door = sshRelayDoorSocket(f.dataDir);
  const line = (session, accessId) => doorLine(session.capability, accessId);
  // A refused connection: closed, nothing written to it, the relay never reached.
  const refused = async (state) => {
    await state.closed;
    assert.equal(state.received.length, 0);
    assert.equal(relay.connections.length, 0);
  };
  return {
    f,
    one,
    two,
    store,
    grants,
    backend,
    relay,
    door,
    events,
    password,
    other,
    keyHost,
    line,
    refused,
  };
}

test("the door line round-trips and refuses other shapes", () => {
  const capability = { sessionId: "one", token: "a".repeat(64) };
  const accessId = randomUUID();
  const line = doorLine(capability, accessId);
  assert.equal(line, `one.${"a".repeat(64)} ${accessId}\n`);
  assert.deepEqual(parseDoorLine(line.slice(0, -1)), { ...capability, accessId });
  for (const text of [
    line,
    `one.${"a".repeat(63)} ${accessId}`,
    `one.${"A".repeat(64)} ${accessId}`,
    `-one.${"a".repeat(64)} ${accessId}`,
    `one.${"a".repeat(64)}  ${accessId}`,
    `one.${"a".repeat(64)} ${accessId.toUpperCase()}`,
    `${"o".repeat(81)}.${"a".repeat(64)} ${accessId}`,
    null,
  ])
    assert.equal(parseDoorLine(text), null, String(text));
});

test("joins an assigned vault password host", async (t) => {
  const { f, one, relay, door, password, line } = await doorFixture(t);
  const state = client(door, `${line(one, password.id)}SSH-2.0-test\r\n`);
  await until(() => relay.connections[0]?.received.length >= 14);
  state.peer.write("more bytes");
  await until(() => relay.connections[0].received.length >= 24);
  await until(() => state.received.length >= 10);
  assert.equal(relay.connections[0].received.toString(), "SSH-2.0-test\r\nmore bytes");
  assert.equal(state.received.toString(), "from-relay");
  assert.equal(f.management.door.connections("one"), 1);
  assert.equal(
    (fs.statSync(door).mode & 0o777).toString(8),
    "600",
    "the door socket is private",
  );
  state.peer.end();
  await state.closed;
  await relay.connections[0].done;
});

test("refuses a forged token", async (t) => {
  const { one, door, password, refused } = await doorFixture(t);
  const forged = { ...one.capability, token: "0".repeat(64) };
  await refused(client(door, doorLine(forged, password.id), "SSH-2.0-test\r\n"));
});

test("refuses session A's token with session B's id", async (t) => {
  const { one, door, password, refused } = await doorFixture(t);
  const mixed = { sessionId: "two", token: one.capability.token };
  await refused(client(door, doorLine(mixed, password.id), "SSH-2.0-test\r\n"));
});

test("refuses an unassigned access", async (t) => {
  const { one, door, other, line, refused, events } = await doorFixture(t);
  await refused(client(door, line(one, other.id), "SSH-2.0-test\r\n"));
  assert.deepEqual(events, [
    {
      action: "sftp.denied",
      resourceType: "ssh",
      resourceId: other.id,
      sessionId: "one",
      source: "relay-door",
      outcome: "failure",
    },
  ]);
  assert.ok(!JSON.stringify(events).includes(one.capability.token));
});

test("refuses a key host", async (t) => {
  const { one, door, keyHost, line, refused, events } = await doorFixture(t);
  await refused(client(door, line(one, keyHost.id)));
  assert.deepEqual(events, []);
});

test("refuses a file-mode password", async (t) => {
  const { one, door, password, line, refused, backend } = await doorFixture(t);
  backend.location = () => "file";
  await refused(client(door, line(one, password.id)));
  backend.location = () => "vault";
  backend.mode = "file";
  await refused(client(door, line(one, password.id)));
});

test("refuses a line over 256 bytes", async (t) => {
  const { one, door, password, line, refused } = await doorFixture(t);
  const padded = line(one, password.id).replace(" ", " ".repeat(DOOR_LINE_MAX));
  await refused(client(door, padded));
  await refused(client(door, "x".repeat(DOOR_LINE_MAX * 4)));
});

test("closes an idle connection after 5 s", async (t) => {
  const { door, refused } = await doorFixture(t, { firstLineMs: 50 });
  await refused(client(door));
  await refused(client(door, "one.partial"));
});

test("caps one session at 4 connections", async (t) => {
  const { f, one, two, relay, door, password, line } = await doorFixture(t);
  const joined = [];
  for (let i = 0; i < DOOR_PER_SESSION; i += 1) {
    joined.push(client(door, line(one, password.id)));
    await until(() => relay.connections.length === i + 1);
  }
  assert.equal(f.management.door.connections("one"), DOOR_PER_SESSION);
  const fifth = client(door, line(one, password.id));
  await fifth.closed;
  assert.equal(fifth.received.length, 0);
  assert.equal(relay.connections.length, DOOR_PER_SESSION);
  const other = client(door, line(two, password.id));
  await until(() => relay.connections.length === DOOR_PER_SESSION + 1);
  await until(() => other.received.length > 0);
  // A closed connection frees its slot.
  joined[0].peer.destroy();
  await relay.connections[0].done;
  await until(() => f.management.door.connections("one") === DOOR_PER_SESSION - 1);
  client(door, line(one, password.id));
  await until(() => relay.connections.length === DOOR_PER_SESSION + 2);
});

test("counts one session's cap at admit, so concurrent lines never open more", async (t) => {
  let opened = 0;
  const { f, one, relay, door, password, line } = await doorFixture(t, {
    // Slow enough that every line is admitted before the first vault side exists.
    connectVault: async () => {
      opened += 1;
      await new Promise((resolve) => setTimeout(resolve, 100));
      return net.connect(relay.socket);
    },
  });
  const all = Array.from({ length: DOOR_PER_SESSION + 2 }, () =>
    client(door, line(one, password.id)),
  );
  await until(() => relay.connections.length === DOOR_PER_SESSION);
  await Promise.race(all.map((state) => state.closed));
  await new Promise((resolve) => setTimeout(resolve, 200));
  assert.equal(opened, DOOR_PER_SESSION);
  assert.equal(relay.connections.length, DOOR_PER_SESSION);
  assert.equal(f.management.door.connections("one"), DOOR_PER_SESSION);
});

test("closes a joined connection when the assignment is revoked", async (t) => {
  const { one, grants, relay, door, password, line } = await doorFixture(t, {
    authorizeEveryMs: 50,
  });
  const state = client(door, line(one, password.id));
  await until(() => relay.connections.length === 1);
  await grants.set(one.record, []);
  await Promise.all([state.closed, relay.connections[0].done]);
});

test("closes a joined connection when the password changes", async (t) => {
  const { one, store, relay, door, password, line } = await doorFixture(t, {
    authorizeEveryMs: 50,
  });
  const state = client(door, line(one, password.id));
  await until(() => relay.connections.length === 1);
  const rows = store
    .raw()
    .map((row) =>
      row.id === password.id ? { ...row, credentialRevision: randomUUID() } : row,
    );
  store.raw = () => rows;
  await Promise.all([state.closed, relay.connections[0].done]);
});

function proxy(args, input = "") {
  return new Promise((resolve) => {
    const child = execFile(
      process.execPath,
      [relayProxyScript, ...args],
      { timeout: 10_000, encoding: "utf8" },
      (error, stdout, stderr) =>
        resolve({ code: error ? error.code : 0, stdout, stderr }),
    );
    // A helper that refuses its arguments ends without reading its input and may be
    // gone before this write on a busy host: the EPIPE is not the test's failure, the
    // exit code and what the relay received tell the outcome.
    child.stdin.on("error", () => {});
    child.stdin.end(input);
  });
}

test("the proxy helper writes the door line and joins ssh to the door", async (t) => {
  const { one, relay, door, password } = await doorFixture(t);
  const result = await proxy([door, one.credentialFile, password.id], "SSH-2.0-test\r\n");
  assert.equal(result.code, 0, result.stderr);
  assert.equal(result.stdout, "from-relay");
  await relay.connections[0].done;
  assert.equal(relay.connections[0].received.toString(), "SSH-2.0-test\r\n");
});

test("the proxy helper refuses bad arguments or capability files and names a door that does not answer", async (t) => {
  const { one, door, password } = await doorFixture(t);
  const dir = fs.mkdtempSync("/tmp/apv-");
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const file = (name, text) => {
    fs.writeFileSync(path.join(dir, name), text);
    return path.join(dir, name);
  };
  const link = path.join(dir, "link.json");
  fs.symlinkSync(one.credentialFile, link);
  const capability = JSON.parse(fs.readFileSync(one.credentialFile, "utf8"));
  for (const args of [
    [],
    [door, one.credentialFile],
    [door, one.credentialFile, "not-an-id"],
    [`/tmp/${"x".repeat(100)}.sock`, one.credentialFile, password.id],
    [door, one.credentialFile, password.id, "extra"],
    [door, path.join(dir, "missing.json"), password.id],
    [door, link, password.id],
    [door, dir, password.id],
    [door, file("big.json", " ".repeat(5000)), password.id],
    [door, file("bad.json", "{"), password.id],
    [
      door,
      file("token.json", JSON.stringify({ ...capability, token: "x" })),
      password.id,
    ],
    [
      door,
      file("id.json", JSON.stringify({ ...capability, sessionId: "-a" })),
      password.id,
    ],
  ]) {
    const result = await proxy(args);
    assert.equal(result.code, 2, JSON.stringify(args));
    assert.ok(!result.stderr.includes(capability.token));
  }
  const gone = await proxy([
    path.join(dir, "missing.sock"),
    one.credentialFile,
    password.id,
  ]);
  assert.equal(gone.code, 1);
  assert.equal(gone.stderr, "agentpier: the SFTP relay does not answer (ENOENT)\n");
});
