import assert from "node:assert/strict";
import { randomBytes } from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import test from "node:test";
import { agentHosts } from "../../server/features/ssh/ssh-agent-policy.js";
import {
  agentMessage,
  wireString,
} from "../../server/features/ssh/ssh-agent-protocol.js";
import { signUserauth } from "../../server/features/ssh/ssh-agent-keys.js";
import {
  accessCallAgent,
  CALL_AGENT_OWNER,
  MAX_CALL_AGENTS,
  openCallAgent,
} from "../../server/features/ssh/ssh-call-agent.js";
import { agentSocketLocation } from "../../server/features/ssh/ssh-agent-socket.js";
import {
  AgentClient,
  generateKey,
  userauth,
  verifyWithPublic,
} from "../helpers/ssh-agent-client.js";

// A short stand-in home under /tmp (sun_path); never the real home.
const home = fs.realpathSync(fs.mkdtempSync("/tmp/apv-"));
process.on("exit", () => fs.rmSync(home, { recursive: true, force: true }));
const dataDir = path.join(home, "data");
fs.mkdirSync(dataDir, { mode: 0o700 });

const userKey = generateKey(home, "user");
const hostKey = generateKey(home, "host");
const otherHostKey = generateKey(home, "other-host");
const keyId = "0123abcd-1111-2222-3333-444444444444";

const row = {
  id: "access-a",
  name: "Box",
  host: "10.0.0.2",
  port: 22,
  username: "deploy",
  keyId,
  publicKey: userKey.publicLine,
  hostKey: hostKey.publicLine,
  type: "ssh",
  legacyAlgorithms: false,
  interactiveShell: true,
  createdAt: "2026-12-10T00:00:00.000Z",
};
const [access] = agentHosts([row], [row.id], { interactiveHosts: true });

// A vault-mode key backend that signs with the test key and records what it was asked.
function backend() {
  const calls = [];
  return {
    calls,
    mode: "vault",
    agentSocket: "/nonexistent/vault.sock",
    async sign(key, data, flags, options) {
      calls.push(key);
      return signUserauth(userKey.privateText, data, flags, options);
    },
  };
}

async function open(t, keyBackend = backend(), options = {}) {
  const agent = await openCallAgent({ dataDir, home, access, keyBackend, ...options });
  t.after(() => agent.close());
  return agent;
}

const sid = () => randomBytes(32);

// OpenSSH 8.9 added the session-bind; the call agent follows the installed client.
const modern = { openssh: { major: 10, minor: 2 } };
const old = { openssh: { major: 8, minor: 4 } };

// A publickey-hostbound userauth request naming `hostKeyBlob`.
function hostbound({ sessionId, keyBlob, hostKeyBlob }) {
  return Buffer.concat([
    wireString(sessionId),
    Buffer.from([50]),
    wireString("deploy"),
    wireString("ssh-connection"),
    wireString("publickey-hostbound-v00@openssh.com"),
    Buffer.from([1]),
    wireString("ssh-ed25519"),
    wireString(keyBlob),
    wireString(hostKeyBlob),
  ]);
}

test("the call agent lives in the home layout, owner-only, and lists one key", async (t) => {
  const agent = await open(t);
  assert.ok(agent.socketPath.startsWith(path.join(home, ".agentpier-ssh") + path.sep));
  assert.ok(Buffer.byteLength(agent.socketPath) <= 100);
  assert.equal(fs.statSync(path.dirname(agent.socketPath)).mode & 0o777, 0o700);
  const client = await AgentClient.connect(agent.socketPath);
  t.after(() => client.close());
  const listed = await client.identities();
  assert.equal(listed.length, 1);
  assert.ok(listed[0].keyBlob.equals(userKey.blob));
});

test("signs a bound request for its host, through the key backend", async (t) => {
  const keyBackend = backend();
  const agent = await open(t, keyBackend);
  const client = await AgentClient.connect(agent.socketPath);
  t.after(() => client.close());
  const sessionId = sid();
  assert.equal(await client.bind({ hostKey, sessionId }), agentMessage.SUCCESS);
  const data = userauth({ sessionId, keyBlob: userKey.blob });
  const blob = await client.sign(userKey.blob, data, 4);
  assert.equal(verifyWithPublic(userKey.publicLine, data, blob), true);
  assert.deepEqual(keyBackend.calls, [{ id: keyId, publicKey: userKey.publicLine }]);
});

test("refuses a bound request whose host key differs", async (t) => {
  const keyBackend = backend();
  const agent = await open(t, keyBackend);
  const client = await AgentClient.connect(agent.socketPath);
  t.after(() => client.close());
  const sessionId = sid();
  await client.bind({ hostKey: otherHostKey, sessionId });
  const data = userauth({ sessionId, keyBlob: userKey.blob });
  assert.equal(await client.signRaw(userKey.blob, data, 4), agentMessage.FAILURE);
  assert.deepEqual(keyBackend.calls, []);
});

test("with a bind-capable OpenSSH a request without a bind is refused", async (t) => {
  const keyBackend = backend();
  const agent = await open(t, keyBackend, modern);
  const client = await AgentClient.connect(agent.socketPath);
  t.after(() => client.close());
  const data = userauth({ sessionId: sid(), keyBlob: userKey.blob });
  assert.equal(await client.signRaw(userKey.blob, data, 4), agentMessage.FAILURE);
  assert.deepEqual(keyBackend.calls, []);
});

test("an unknown OpenSSH version counts as one without a bind, as for session agents", async (t) => {
  const agent = await open(t, backend(), { openssh: null });
  const client = await AgentClient.connect(agent.socketPath);
  t.after(() => client.close());
  const data = userauth({ sessionId: sid(), keyBlob: userKey.blob });
  const blob = await client.sign(userKey.blob, data, 4);
  assert.equal(verifyWithPublic(userKey.publicLine, data, blob), true);
});

test("without a bind (OpenSSH before 8.9) it signs for the host's user and key only", async (t) => {
  const keyBackend = backend();
  const agent = await open(t, keyBackend, old);
  const client = await AgentClient.connect(agent.socketPath);
  t.after(() => client.close());
  const data = userauth({ sessionId: sid(), keyBlob: userKey.blob });
  const blob = await client.sign(userKey.blob, data, 4);
  assert.equal(verifyWithPublic(userKey.publicLine, data, blob), true);
  const other = userauth({ sessionId: sid(), user: "root", keyBlob: userKey.blob });
  assert.equal(await client.signRaw(userKey.blob, other, 4), agentMessage.FAILURE);
  // Another key blob, in the request or in the userauth data.
  const otherKey = generateKey(home, `other-user-${randomBytes(4).toString("hex")}`);
  const foreign = userauth({ sessionId: sid(), keyBlob: otherKey.blob });
  assert.equal(await client.signRaw(otherKey.blob, foreign, 4), agentMessage.FAILURE);
  assert.equal(await client.signRaw(userKey.blob, foreign, 4), agentMessage.FAILURE);
  // A hostbound request for another host key; the pinned one signs.
  const elsewhere = hostbound({
    sessionId: sid(),
    keyBlob: userKey.blob,
    hostKeyBlob: otherHostKey.blob,
  });
  assert.equal(await client.signRaw(userKey.blob, elsewhere, 4), agentMessage.FAILURE);
  assert.equal(keyBackend.calls.length, 1);
  const pinned = hostbound({
    sessionId: sid(),
    keyBlob: userKey.blob,
    hostKeyBlob: hostKey.blob,
  });
  await client.sign(userKey.blob, pinned, 4);
  assert.equal(keyBackend.calls.length, 2);
});

test("an SSH access without Legacy refuses a SHA-1 RSA signature, bound or not", async (t) => {
  const rsa = generateKey(home, `user-rsa-${randomBytes(4).toString("hex")}`, "rsa");
  const [rsaAccess] = agentHosts([{ ...row, publicKey: rsa.publicLine }], [row.id], {
    interactiveHosts: true,
  });
  for (const options of [modern, old]) {
    const calls = [];
    const keyBackend = {
      mode: "vault",
      async sign(key, data, flags, signOptions) {
        calls.push(key);
        return signUserauth(rsa.privateText, data, flags, signOptions);
      },
    };
    const agent = await open(t, keyBackend, { ...options, access: rsaAccess });
    const client = await AgentClient.connect(agent.socketPath);
    t.after(() => client.close());
    const sessionId = sid();
    if (options === modern) await client.bind({ hostKey, sessionId });
    const data = userauth({ sessionId, keyBlob: rsa.blob, algorithm: "ssh-rsa" });
    assert.equal(await client.signRaw(rsa.blob, data, 0), agentMessage.FAILURE);
    assert.deepEqual(calls, []);
  }
});

test("refuses a second connection", async (t) => {
  const agent = await open(t);
  const first = await AgentClient.connect(agent.socketPath);
  t.after(() => first.close());
  await first.identities();
  await assert.rejects(AgentClient.connect(agent.socketPath));
  assert.equal((await first.identities()).length, 1);
});

test("close() removes the socket folder and the marker", async (t) => {
  const agent = await open(t);
  const folder = path.dirname(agent.socketPath);
  const markers = path.join(dataDir, "ssh", "call-agents");
  assert.deepEqual(fs.readdirSync(markers), [path.basename(folder)]);
  await agent.close();
  assert.equal(fs.existsSync(folder), false);
  assert.deepEqual(fs.readdirSync(markers), []);
});

test("the agent closes once its one connection ends", async (t) => {
  const agent = await open(t);
  const folder = path.dirname(agent.socketPath);
  const client = await AgentClient.connect(agent.socketPath);
  await client.identities();
  await client.close();
  const end = Date.now() + 5000;
  while (fs.existsSync(folder) && Date.now() < end)
    await new Promise((resolve) => setTimeout(resolve, 10));
  assert.equal(fs.existsSync(folder), false);
});

test("an access with a missing key is SSH_KEY_NOT_FOUND; other failures log their code", async () => {
  const warnings = [];
  const store = {
    dataDir,
    agentHome: home,
    keyBackend: backend(),
    log: { warn: (...args) => warnings.push(args.join(" ")) },
  };
  await assert.rejects(accessCallAgent(store, { ...row, keyMissing: true }), {
    code: "SSH_KEY_NOT_FOUND",
    status: 409,
  });
  assert.deepEqual(warnings, []);
  // No pinned host key: the agent cannot serve the row.
  await assert.rejects(accessCallAgent(store, { ...row, hostKey: "" }), {
    code: "SSH_CALL_AGENT_FAILED",
    status: 503,
  });
  assert.deepEqual(warnings, ["SSH call agent could not open: SSH_CALL_AGENT_FAILED"]);
});

test("the agent closes itself after its lifetime", async (t) => {
  const agent = await open(t, backend(), { lifetimeMs: 50 });
  const folder = path.dirname(agent.socketPath);
  const end = Date.now() + 5000;
  while (fs.existsSync(folder) && Date.now() < end)
    await new Promise((resolve) => setTimeout(resolve, 10));
  assert.equal(fs.existsSync(folder), false);
});

test("at most MAX_CALL_AGENTS are open at once", async (t) => {
  const agents = [];
  t.after(() => Promise.all(agents.map((agent) => agent.close())));
  for (let i = 0; i < MAX_CALL_AGENTS; i += 1) agents.push(await open(t));
  await assert.rejects(open(t), { code: "SSH_CALL_AGENT_BUSY" });
  await agents.pop().close();
  agents.push(await open(t));
});

test("a fresh data dir sweeps call agent folders an earlier process left", async (t) => {
  const stale = path.join(home, "stale-data");
  fs.mkdirSync(stale, { mode: 0o700 });
  const token = "ab".repeat(16);
  const left = agentSocketLocation(stale, CALL_AGENT_OWNER, token, { home });
  fs.mkdirSync(path.dirname(left.socketPath), { recursive: true, mode: 0o700 });
  fs.writeFileSync(left.socketPath, "");
  const markers = path.join(stale, "ssh", "call-agents");
  fs.mkdirSync(markers, { recursive: true, mode: 0o700 });
  fs.writeFileSync(path.join(markers, token), "");
  const agent = await openCallAgent({
    dataDir: stale,
    home,
    access,
    keyBackend: backend(),
  });
  t.after(() => agent.close());
  assert.equal(fs.existsSync(path.dirname(left.socketPath)), false);
  assert.deepEqual(fs.readdirSync(markers), [
    path.basename(path.dirname(agent.socketPath)),
  ]);
});

// Every server file that builds OpenSSH options or an agent environment: none of them
// may reach for the vault's agent socket (key-backend.js `agentSocket`).
test("no server file hands the vault's agent socket to OpenSSH", () => {
  const server = fileURLToPath(new URL("../../server", import.meta.url));
  const builders = fs
    .readdirSync(server, { recursive: true })
    .filter((name) => /\.(m?js)$/.test(name))
    .map((name) => path.join(server, name))
    .filter((file) =>
      /sshClientArgs\(|IdentityAgent|SSH_AUTH_SOCK/.test(fs.readFileSync(file, "utf8")),
    );
  assert.ok(builders.some((file) => file.endsWith("ssh-access-store.js")));
  for (const file of builders)
    assert.doesNotMatch(fs.readFileSync(file, "utf8"), /agentSocket/, file);
});
