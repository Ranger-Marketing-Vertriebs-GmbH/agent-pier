import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import fs from "node:fs";
import net from "node:net";
import path from "node:path";
import test, { after } from "node:test";
import {
  agentMessage,
  WireReader,
} from "../../server/features/ssh/ssh-agent-protocol.js";
import { relaySocketFor } from "../../server/features/ssh/vault-relay-wire.js";
import { forwarderSocketFor } from "../../server/features/ssh/vault-token-wire.js";
import { exchange, extension, keyedExchange } from "../helpers/vault-agent-client.js";
import { createVaultDaemonFixture } from "../helpers/vault-daemon-fixture.js";
import { keyedTokenPath } from "../../server/features/ssh/vault-access-wire.js";
import {
  forwarderRequest,
  keyForwarder,
  startDestination,
} from "../helpers/vault-forwarder-fixture.js";

const fixture = createVaultDaemonFixture();
const { start, cleanup } = fixture;
after(cleanup);

// A layout whose forwarder sockets forwarderRequest keys with the layout's access key.
function layout(...args) {
  const l = fixture.layout(...args);
  for (const entry of l.entries) {
    const http = forwarderSocketFor(entry.socket);
    if (http) keyForwarder(http, l.accessKey);
    // Another instance's forwarder socket may be this one's agent socket.
    keyForwarder(entry.socket, l.accessKey);
  }
  return l;
}

const secret = `made-up-token-${randomUUID()}`;

async function running(t, l) {
  const d = start(l);
  t.after(async () => {
    if (d.child.exitCode === null) d.child.kill("SIGTERM");
    await d.exited;
  });
  await d.ready;
  return d;
}

async function stop(d) {
  d.child.kill("SIGTERM");
  assert.equal(await d.exited, 0);
}

// The version reply's fields in order, read from the raw frame.
async function versionFields(socket) {
  const { frames } = await exchange(socket, [extension("version@agentpier.dev")]);
  assert.equal(frames[0][0], agentMessage.EXTENSION_RESPONSE);
  const reader = new WireReader(frames[0], 1);
  const values = [
    reader.u32(),
    reader.text(),
    reader.text(),
    reader.u32(),
    reader.text(),
    reader.u32(),
  ];
  // Protocol 9 adds the mail socket and the mail record count, protocol 10 digestKnown,
  // which these tests leave aside.
  assert.notEqual(reader.text(), undefined);
  assert.notEqual(reader.u32(), undefined);
  assert.notEqual(reader.u32(), undefined);
  assert.ok(reader.done, "nothing follows digestKnown");
  return values;
}

const identities = async (socket, key) => {
  const { frames } = await keyedExchange(socket, key, [
    Buffer.from([agentMessage.REQUEST_IDENTITIES]),
  ]);
  return frames[0].readUInt32BE(1);
};

function putToken(http, ref, origin) {
  return forwarderRequest(http, {
    method: "PUT",
    path: `/.vault/tokens/${ref}`,
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({
      kind: "plane",
      origin,
      placement: { in: "header", name: "x-api-key", prefix: "" },
      secret,
    }),
  });
}

const forward = (http, ref) =>
  forwarderRequest(http, {
    path: "/api/v1/me",
    headers: { "AgentPier-Vault-Token": ref },
  });

test("the daemon serves the forwarder socket beside the agent socket, mode 0600", async (t) => {
  const l = layout([{ instanceId: "a" }]);
  const d = await running(t, l);
  const http = forwarderSocketFor(l.entries[0].socket);
  assert.equal(path.dirname(http), l.runDir);
  assert.ok(fs.statSync(http).isSocket());
  assert.equal(fs.statSync(http).mode & 0o777, 0o600);
  const listed = await forwarderRequest(http, { path: "/.vault/tokens" });
  assert.equal(listed.status, 200);
  assert.deepEqual(JSON.parse(listed.body), { tokens: [] });
  await stop(d);
  assert.equal(fs.existsSync(http), false);
});

test("version reports protocol 10, the forwarder socket and the token count", async (t) => {
  const l = layout([{ instanceId: "a" }]);
  await running(t, l);
  const { socket } = l.entries[0];
  const http = forwarderSocketFor(socket);
  const before = await versionFields(socket);
  assert.equal(before[0], 10);
  assert.equal(before[1], relaySocketFor(socket));
  assert.match(before[2], /^ssh-ed25519 /);
  assert.deepEqual(before.slice(3), [0, http, 0]);
  const destination = await startDestination(t);
  assert.equal((await putToken(http, randomUUID(), destination.origin)).status, 201);
  const afterPut = await versionFields(socket);
  assert.deepEqual(afterPut.slice(0, 5), before.slice(0, 5));
  assert.equal(afterPut[5], 1);
});

test("a token put over the socket is used for a forwarded request and survives a restart", async (t) => {
  const l = layout([{ instanceId: "a" }]);
  const d = await running(t, l);
  const http = forwarderSocketFor(l.entries[0].socket);
  const destination = await startDestination(t);
  const ref = randomUUID();
  assert.equal((await putToken(http, ref, destination.origin)).status, 201);
  const first = await forward(http, ref);
  assert.equal(first.status, 200);
  assert.equal(first.body.toString(), "ok");
  assert.equal(destination.requests[0].headers["x-api-key"], secret);
  await stop(d);
  const again = await running(t, l);
  const second = await forward(http, ref);
  assert.equal(second.status, 200);
  assert.equal(destination.requests[1].headers["x-api-key"], secret);
  assert.ok(!again.stderr().includes(secret));
  assert.ok(!d.stderr().includes(secret));
});

test("the daemon renews and keeps the rotated record across a restart", async (t) => {
  const firstAccess = "plain-words-first-access";
  const secondAccess = "plain-words-second-access";
  const firstRenewal = "plain-words-first-renewal";
  const nextRenewal = "plain-words-next-renewal";
  const l = layout([{ instanceId: "a" }]);
  const d = await running(t, l);
  const http = forwarderSocketFor(l.entries[0].socket);
  const mcp = await startDestination(t);
  const endpoint = await startDestination(t, (_req, res) => {
    const body = JSON.stringify({
      access_token: secondAccess,
      refresh_token: nextRenewal,
      expires_in: 7200,
    });
    res.writeHead(200, { "Content-Type": "application/json" });
    res.end(body);
  });
  const ref = randomUUID();
  const put = await forwarderRequest(http, {
    method: "PUT",
    path: `/.vault/tokens/${ref}`,
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({
      kind: "oauth",
      origin: mcp.origin,
      tokenEndpoint: `${endpoint.origin}/oauth/token`,
      clientId: "agentpier-test-client",
      access: firstAccess,
      refresh: firstRenewal,
      expiresAt: Date.now() + 30_000,
    }),
  });
  assert.equal(put.status, 201);
  const first = await forward(http, ref);
  assert.equal(first.status, 200);
  assert.equal(first.headers["agentpier-vault-generation"], "2");
  assert.equal(endpoint.requests.length, 1);
  assert.equal(mcp.requests[0].headers.authorization, `Bearer ${secondAccess}`);
  await stop(d);
  const again = await running(t, l);
  const second = await forward(http, ref);
  assert.equal(second.status, 200);
  assert.equal(second.headers["agentpier-vault-generation"], "2");
  assert.equal(endpoint.requests.length, 1, "the rotated record is not renewed again");
  assert.equal(mcp.requests[1].headers.authorization, `Bearer ${secondAccess}`);
  const listed = JSON.parse(
    (await forwarderRequest(http, { path: "/.vault/tokens" })).body,
  );
  assert.equal(listed.tokens[0].generation, 2);
  const audit = fs.readFileSync(path.join(l.state, "audit.log"), "utf8");
  for (const text of [d.stderr(), again.stderr(), audit, JSON.stringify(listed)]) {
    for (const token of [firstAccess, secondAccess, firstRenewal, nextRenewal])
      assert.ok(!text.includes(token));
  }
});

test("records are files 0600 below <state>/<uid>/<instanceId>/tokens", async (t) => {
  const l = layout([{ instanceId: "a" }]);
  await running(t, l);
  const http = forwarderSocketFor(l.entries[0].socket);
  const destination = await startDestination(t);
  const ref = randomUUID();
  assert.equal((await putToken(http, ref, destination.origin)).status, 201);
  const folder = path.join(l.state, "501", "a", "tokens");
  assert.equal(fs.statSync(folder).mode & 0o777, 0o700);
  assert.deepEqual(fs.readdirSync(folder), [`${ref}.json`]);
  const file = path.join(folder, `${ref}.json`);
  assert.equal(fs.statSync(file).mode & 0o777, 0o600);
  assert.equal(JSON.parse(fs.readFileSync(file, "utf8")).secret, secret);
  // The audit line names the ref, never the secret.
  const audit = fs.readFileSync(path.join(l.state, "audit.log"), "utf8");
  assert.ok(audit.includes(ref));
  assert.ok(!audit.includes(secret));
});

test("the agent socket knows no token extension", async (t) => {
  const l = layout([{ instanceId: "a" }]);
  await running(t, l);
  const ref = randomUUID();
  for (const name of [
    "token-put@agentpier.dev",
    "token-list@agentpier.dev",
    "token-remove@agentpier.dev",
  ]) {
    const { frames } = await keyedExchange(l.entries[0].socket, l.accessKey, [
      extension(name, ref),
    ]);
    assert.deepEqual([...frames[0]], [agentMessage.FAILURE], name);
  }
});

test("instances cannot use each other's tokens", async (t) => {
  const l = layout([{ instanceId: "a" }, { instanceId: "b" }]);
  await running(t, l);
  const [a, b] = l.entries.map((entry) => forwarderSocketFor(entry.socket));
  const destination = await startDestination(t);
  const ref = randomUUID();
  assert.equal((await putToken(a, ref, destination.origin)).status, 201);
  const refused = await forward(b, ref);
  assert.equal(refused.status, 404);
  assert.equal(refused.headers["agentpier-vault-error"], "unknown-token");
  assert.equal(destination.requests.length, 0);
  assert.deepEqual(
    JSON.parse((await forwarderRequest(b, { path: "/.vault/tokens" })).body),
    { tokens: [] },
  );
});

test("without a usable token folder the instance serves keys and no forwarder", async (t) => {
  const l = layout([{ instanceId: "a" }]);
  fs.mkdirSync(path.join(l.state, "501", "a"), { recursive: true });
  fs.writeFileSync(path.join(l.state, "501", "a", "tokens"), "not a folder");
  const d = await running(t, l);
  const { socket } = l.entries[0];
  const fields = await versionFields(socket);
  assert.equal(fields[0], 10);
  assert.equal(fields[1], relaySocketFor(socket), "the relay is still served");
  assert.deepEqual(fields.slice(4), ["", 0]);
  assert.equal(await identities(socket, l.accessKey), 0);
  assert.match(d.stderr(), /instance a: no forwarder, /);
  assert.equal(d.stderr().match(/no forwarder/g).length, 1);
  assert.equal(fs.existsSync(forwarderSocketFor(socket)), false);
});

test("a forwarder socket path that is too long is not served", async (t) => {
  const l = layout([{ instanceId: "a" }]);
  const prefix = `${l.runDir}/501-`;
  const socket = `${prefix}${"a".repeat(103 - prefix.length - ".sock".length)}.sock`;
  assert.equal(Buffer.byteLength(socket), 103);
  const entry = { ...l.entries[0], socket };
  fs.writeFileSync(l.enrollment, JSON.stringify({ version: 1, instances: [entry] }));
  const d = await running(t, l);
  assert.equal(forwarderSocketFor(socket), null);
  const http = `${socket.slice(0, -".sock".length)}.http.sock`;
  assert.equal(fs.existsSync(http), false);
  const fields = await versionFields(socket);
  assert.equal(fields[0], 10);
  assert.deepEqual(fields.slice(4), ["", 0]);
  assert.equal(await identities(socket, l.accessKey), 0);
  assert.match(d.stderr(), /instance a: no forwarder, the socket path is too long/);
});

test("an instance id whose agent socket is another instance's forwarder socket", async (t) => {
  // "a.http" first: its agent socket takes the path, so "a" serves no forwarder.
  const first = layout([{ instanceId: "a.http" }, { instanceId: "a" }]);
  const d1 = await running(t, first);
  const [dotted, plain] = first.entries.map((entry) => entry.socket);
  assert.equal(forwarderSocketFor(plain), dotted);
  assert.match(d1.stderr(), /instance a: no forwarder, its socket path is taken\n/);
  assert.doesNotMatch(d1.stderr(), /cannot bind/);
  assert.equal(
    await identities(dotted, first.accessKey),
    0,
    "the path is the agent socket of a.http",
  );
  assert.deepEqual((await versionFields(plain)).slice(4), ["", 0]);
  assert.deepEqual((await versionFields(dotted)).slice(4), [
    forwarderSocketFor(dotted),
    0,
  ]);
  assert.match(d1.stderr(), /serving 2 instance\(s\)/);
  await stop(d1);

  // "a" first: its forwarder takes the path, so "a.http" is skipped.
  const second = layout([{ instanceId: "a" }, { instanceId: "a.http" }]);
  const d2 = await running(t, second);
  const [a, taken] = second.entries.map((entry) => entry.socket);
  assert.equal(forwarderSocketFor(a), taken);
  assert.match(d2.stderr(), /skipping instance 1: invalid duplicate socket/);
  assert.doesNotMatch(d2.stderr(), /cannot bind/);
  assert.deepEqual((await versionFields(a)).slice(4), [taken, 0]);
  const listed = await forwarderRequest(taken, { path: "/.vault/tokens" });
  assert.equal(listed.status, 200, "the path is the forwarder of a");
  assert.match(d2.stderr(), /serving 1 instance\(s\)/);
});

// Connects to the forwarder socket as soon as it exists, before the daemon serves it if
// the race allows (the relay's host key is made in between), and sends one request.
// The socket file appears a moment before the daemon listens on it: with `retry` a
// connection refused in that gap is tried again.
async function earlyRequest(d, socket, key, { retry = false } = {}) {
  while (!fs.existsSync(socket)) {
    if (d.child.exitCode !== null) throw new Error("the daemon exited");
    await new Promise(setImmediate);
  }
  for (;;) {
    const result = await new Promise((resolve) => {
      const client = net.connect(socket);
      const answer = { held: false, data: "" };
      client.on("connect", () => {
        answer.held = !/serving/.test(d.stderr());
        client.write(
          `GET ${keyedTokenPath(key, "/.vault/tokens")} HTTP/1.1\r\nHost: v\r\n\r\n`,
        );
      });
      client.on("data", (chunk) => (answer.data += chunk));
      client.on("error", (error) => resolve({ ...answer, error: error.code }));
      client.on("close", () => resolve(answer));
    });
    const refused = result.error === "ECONNREFUSED" && result.data === "";
    if (!retry || !refused || d.child.exitCode !== null) return result;
    await new Promise(setImmediate);
  }
}

test("a forwarder connection made before serving is answered once it is served", async (t) => {
  const l = layout([{ instanceId: "a" }]);
  const d = start(l);
  t.after(async () => {
    if (d.child.exitCode === null) d.child.kill("SIGTERM");
    await d.exited;
  });
  const result = await earlyRequest(
    d,
    forwarderSocketFor(l.entries[0].socket),
    l.accessKey,
    {
      retry: true,
    },
  );
  t.diagnostic(`connected before serving: ${result.held}`);
  assert.equal(result.error, undefined);
  assert.match(result.data, /^HTTP\/1\.1 200 /);
});

test("a forwarder connection held for a forwarder that fails is closed, not left open", async (t) => {
  const l = layout([{ instanceId: "a" }]);
  fs.mkdirSync(path.join(l.state, "501", "a"), { recursive: true });
  fs.writeFileSync(path.join(l.state, "501", "a", "tokens"), "not a folder");
  const d = start(l);
  t.after(async () => {
    if (d.child.exitCode === null) d.child.kill("SIGTERM");
    await d.exited;
  });
  const result = await earlyRequest(
    d,
    forwarderSocketFor(l.entries[0].socket),
    l.accessKey,
  );
  t.diagnostic(`connected before serving: ${result.held}`);
  // Destroyed while held, or (lost race) the socket was already gone.
  assert.equal(result.data, "");
  if (result.error) assert.match(result.error, /^(ENOENT|ECONNREFUSED|ECONNRESET)$/);
  await d.ready;
  assert.match(d.stderr(), /instance a: no forwarder, the token folder cannot be used/);
  assert.equal(await identities(l.entries[0].socket, l.accessKey), 0);
});

test(
  "connections held for an instance whose key folder fails are closed",
  {
    timeout: 20_000,
  },
  async (t) => {
    // "b" comes first: while its relay host key is made, the connection to "a" is
    // accepted and held; then a's key folder (a file here) cannot be used.
    const l = layout([{ instanceId: "b" }, { instanceId: "a" }]);
    fs.mkdirSync(path.join(l.state, "501"), { recursive: true });
    fs.writeFileSync(path.join(l.state, "501", "a"), "not a folder");
    const d = start(l);
    t.after(async () => {
      if (d.child.exitCode === null) d.child.kill("SIGTERM");
      await d.exited;
    });
    const http = forwarderSocketFor(l.entries[1].socket);
    const result = await earlyRequest(d, http, l.accessKey);
    t.diagnostic(`connected before serving: ${result.held}`);
    assert.equal(result.data, "");
    if (result.error) assert.match(result.error, /^(ENOENT|ECONNREFUSED|ECONNRESET)$/);
    await d.ready;
    assert.match(d.stderr(), /cannot use the key folder of instance a/);
    assert.match(d.stderr(), /serving 1 instance\(s\)/);
    assert.equal(fs.existsSync(http), false);
  },
);

test("the daemon's forwarder refuses a request without the access key", async (t) => {
  const l = layout([{ instanceId: "a" }]);
  await running(t, l);
  const http = forwarderSocketFor(l.entries[0].socket);
  const destination = await startDestination(t);
  const ref = randomUUID();
  assert.equal((await putToken(http, ref, destination.origin)).status, 201);
  for (const request of [
    { path: "/.vault/tokens", keyed: false },
    { path: "/api/v1/me", headers: { "AgentPier-Vault-Token": ref }, keyed: false },
  ]) {
    const res = await forwarderRequest(http, request);
    assert.equal(res.status, 403);
    assert.equal(res.headers["agentpier-vault-error"], "access-denied");
  }
  assert.equal(destination.requests.length, 0);
  const audit = fs.readFileSync(path.join(l.state, "audit.log"), "utf8");
  assert.match(audit, /"action":"access-denied".*"kind":"forwarder"/);
  assert.equal(audit.includes(l.accessKey), false);
  // The keyed request still goes through.
  assert.equal((await forward(http, ref)).status, 200);
});
