import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { randomUUID } from "node:crypto";
import { sshManagementFixture } from "../helpers/ssh-management.js";
import { sessionFolder } from "../../server/features/ssh/ssh-session-config.js";
import { writePrivate } from "../../server/lib/storage.js";
import ssh2 from "ssh2";
import { publicKeyBlob } from "../../server/features/ssh/ssh-agent-keys.js";
import { WireReader, wireString } from "../../server/features/ssh/ssh-agent-protocol.js";
import { sshKeyPair } from "../helpers/sftp-server.js";
import { generateKey } from "../helpers/ssh-agent-client.js";
import { serverMessages } from "../../server/lib/i18n/de.js";
import net from "node:net";
import {
  sshManagementClient,
  sshManagementSocket,
  sshRelayDoorSocket,
} from "../../server/features/ssh/ssh-management-client.js";
import { relayLogin } from "../../server/features/ssh/vault-relay-wire.js";

/** A management fixture whose store holds `hosts` (metadata only) and session "one". */
// Stand-ins for secret fields, made at run time: none may reach an answer.
const hiddenKey = randomUUID();
const hiddenPassword = randomUUID();

async function hostsFixture(t, hosts) {
  const f = await sshManagementFixture(t);
  const one = await f.session("one");
  const rows = [
    { id: "host", name: "Synthetic", host: "example.invalid", privateKey: hiddenKey },
    { id: "other", host: "other.invalid", password: hiddenPassword },
    ...hosts,
  ];
  f.management.store.list = () => rows;
  f.management.store.get = (id) => rows.find((row) => row.id === id);
  const grant = (ids, session = one) => f.management.grants.set(session.record, ids);
  await grant(["host"]);
  const aliases = (map, id = "one") => {
    const folder = sessionFolder(f.dataDir, id);
    fs.mkdirSync(folder, { recursive: true });
    fs.writeFileSync(path.join(folder, "aliases.json"), JSON.stringify(map));
  };
  const listed = async (session = one) => (await session.call("list_hosts", {})).hosts;
  const byId = async (session = one) =>
    Object.fromEntries((await listed(session)).map((host) => [host.accessId, host]));
  return { f, one, rows, grant, aliases, listed, byId };
}

test("session answers the validated launch folder", async (t) => {
  const f = await sshManagementFixture(t);
  const one = await f.session("one");
  assert.deepEqual(await one.call("session", {}), {
    sessionId: "one",
    generation: one.capability.generation,
    projectId: one.project.projectId,
    launchPath: fs.realpathSync(one.record.cwd),
  });
  await assert.rejects(one.call("session", { sessionId: "two" }), {
    code: "SSH_INVALID_ARGUMENT",
  });
});

test("a stopped session is refused", async (t) => {
  const f = await sshManagementFixture(t);
  const one = await f.session("one");
  writePrivate(path.join(f.dataDir, "sessions", "one.json"), {
    ...one.record,
    status: "stopped",
  });
  for (const name of ["session", "list_hosts"])
    await assert.rejects(one.call(name, {}), {
      status: 403,
      message: "SSH capability revoked or session unavailable.",
    });
  await assert.rejects(
    f.management.call({ ...one.capability, token: "0".repeat(64) }, "session", {}),
    { status: 403 },
  );
});

test("list_hosts lists assigned and inherited hosts with their use", async (t) => {
  const { f, one, rows, grant, listed, byId } = await hostsFixture(t, []);
  const own = one.project.projectId;
  rows.push(
    { id: "mine", name: "Project host", host: "mine.invalid", projectId: own },
    { id: "theirs", name: "Foreign host", host: "theirs.invalid", projectId: "other" },
  );
  const hosts = await byId();
  assert.deepEqual(Object.keys(hosts).sort(), ["host", "mine"]);
  assert.deepEqual(hosts.host.assignment, { project: false, explicit: true });
  assert.deepEqual(hosts.mine.assignment, { project: true, explicit: false });
  assert.equal(JSON.stringify(hosts).includes(hiddenKey), false);
  assert.equal(JSON.stringify(hosts).includes(hiddenPassword), false);
  // Another session of another project sees neither this grant nor this project.
  const two = await f.session("two");
  assert.deepEqual(await listed(two), []);
  rows.pop();
  rows.pop();
  await grant([]);
  assert.deepEqual(await listed(), []);
});

test("list_hosts excludes explicit grants revoked during project validation", async (t) => {
  const { f, listed } = await hostsFixture(t, []);
  const grants = f.management.grants;
  const inherited = grants.inherited.bind(grants);
  grants.inherited = async (...args) => {
    const ids = await inherited(...args);
    grants.discard("one");
    return ids;
  };
  assert.deepEqual(await listed(), []);
});

test("list_hosts excludes project hosts reassigned during validation", async (t) => {
  const { f, one, rows, listed } = await hostsFixture(t, []);
  const grants = f.management.grants;
  grants.discard("one");
  rows[0].projectId = one.project.projectId;
  const inherited = grants.inherited.bind(grants);
  grants.inherited = async (...args) => {
    const ids = await inherited(...args);
    rows[0].projectId = "other-project";
    return ids;
  };
  assert.deepEqual(await listed(), []);
});

test("list_hosts reports the host type and keeps SSH hosts typed ssh", async (t) => {
  const { listed } = await hostsFixture(t, []);
  const [host] = await listed();
  assert.equal(host.type, "ssh");
  assert.equal(host.remoteRoot, null);
});

test("list_hosts returns the alias from the session's aliases.json", async (t) => {
  const files = { id: "files", name: "Files", host: "files.invalid", type: "sftp" };
  const { grant, aliases, listed } = await hostsFixture(t, [files]);
  await grant(["host", "files"]);
  // Without an agent folder no host has an alias.
  assert.deepEqual(
    (await listed()).map((host) => host.alias),
    [undefined, undefined],
  );
  aliases({ host: "proxmox-2", files: "files", other: "other" });
  const result = await listed();
  assert.equal(result.find((host) => host.accessId === "host").alias, "proxmox-2");
  assert.deepEqual(result.find((host) => host.accessId === "host").use, {
    via: "ssh",
    command: "ssh proxmox-2",
  });
  // A row without auth "key" is not a native SFTP host: no alias, sftp_* tools.
  assert.equal(result.find((host) => host.accessId === "files").alias, undefined);
  assert.deepEqual(result.find((host) => host.accessId === "files").use, {
    via: "sftp_tools",
  });
  assert.equal(result.length, 2);
});

test("list_hosts says per host which way applies", async (t) => {
  const sftp = { type: "sftp", host: "files.invalid" };
  const { grant, aliases, byId } = await hostsFixture(t, [
    { id: "device", name: "Switch", host: "switch.invalid", interactiveShell: true },
    { id: "keyfiles", name: "Key files", ...sftp, auth: "key", remoteRoot: null },
    { id: "pwfiles", name: "Password files", ...sftp, auth: "password" },
    { id: "rooted", name: "Rooted", ...sftp, auth: "key", remoteRoot: "/www" },
    { id: "plain", name: "Plain", host: "plain.invalid" },
  ]);
  await grant(["host", "device", "keyfiles", "pwfiles", "rooted", "plain"]);
  aliases({ host: "synthetic", keyfiles: "key-files" });
  const hosts = await byId();
  assert.deepEqual(hosts.host.use, { via: "ssh", command: "ssh synthetic" });
  assert.equal(hosts.keyfiles.alias, "key-files");
  assert.deepEqual(hosts.keyfiles.use, { via: "sftp", command: "sftp key-files" });
  assert.deepEqual(hosts.pwfiles.use, { via: "sftp_tools" });
  assert.deepEqual(hosts.rooted.use, { via: "sftp_tools" });
  assert.equal(hosts.device.use.via, "helper");
  assert.match(
    hosts.device.use.command,
    /'--session' 'one' '--access' 'device' -- <remote command>$/,
  );
  assert.equal(hosts.device.alias, undefined);
  // An SSH host without an alias (no agent yet) says so instead of guessing.
  assert.equal(hosts.plain.use.via, "unavailable");
  assert.equal(hosts.plain.alias, undefined);
});

test("list_hosts keeps the helper for an interactive-shell host the agent signs for", async (t) => {
  const { grant, aliases, byId } = await hostsFixture(t, [
    { id: "device", name: "Switch", host: "switch.invalid", interactiveShell: true },
  ]);
  await grant(["host", "device"]);
  // The session agent now signs for the device too; even a stale alias for it in the
  // agent's files does not turn it into a plain ssh host.
  aliases({ host: "synthetic", device: "switch" });
  const hosts = await byId();
  assert.equal(hosts.device.interactiveShell, true);
  assert.equal(hosts.device.use.via, "helper");
  assert.match(
    hosts.device.use.command,
    /'--session' 'one' '--access' 'device' -- <remote command>$/,
  );
  assert.equal(hosts.device.alias, undefined);
  assert.deepEqual(hosts.host.use, { via: "ssh", command: "ssh synthetic" });
});

test("list_hosts reports a relayed password host as sftp with its alias", async (t) => {
  const sftp = { type: "sftp", host: "files.invalid", auth: "password" };
  const { grant, aliases, byId } = await hostsFixture(t, [
    { id: "relayed", name: "Webspace", ...sftp, remoteRoot: null },
    { id: "rooted", name: "Rooted", ...sftp, remoteRoot: "/www" },
    { id: "filed", name: "Filed", ...sftp, remoteRoot: null },
  ]);
  await grant(["relayed", "rooted", "filed"]);
  // The session config renders only relayed passwords (in the vault, with a relay); a
  // folder-restricted one never gets an alias, and one still in a file has none.
  aliases({ relayed: "webspace", rooted: "rooted" });
  const hosts = await byId();
  assert.equal(hosts.relayed.alias, "webspace");
  assert.deepEqual(hosts.relayed.use, { via: "sftp", command: "sftp webspace" });
  assert.deepEqual(hosts.rooted.use, { via: "sftp_tools" });
  assert.equal(hosts.rooted.alias, undefined);
  assert.deepEqual(hosts.filed.use, { via: "sftp_tools" });
  assert.equal(hosts.filed.alias, undefined);
});

test("one session cannot exhaust the budget", async (t) => {
  const f = await sshManagementFixture(t);
  const a = await f.session("a"),
    b = await f.session("b");
  let release;
  const gate = new Promise((resolve) => (release = resolve));
  const context = f.management.context.bind(f.management);
  f.management.context = async (capability, signal) => {
    if (capability.sessionId === "a") await gate;
    return context(capability, signal);
  };
  const slow = Array.from({ length: 8 }, () => a.call("session", {}));
  await assert.rejects(a.call("session", {}), { code: "SSH_BUSY" });
  assert.equal((await b.call("session", {})).sessionId, "b");
  release();
  for (const answer of await Promise.all(slow)) assert.equal(answer.sessionId, "a");
  // The budget frees again once the calls are done.
  assert.equal((await a.call("session", {})).sessionId, "a");
  assert.equal(f.management.sessionPending.size, 0);
});

test("one session's idle connections do not keep another session's authorize out", async (t) => {
  const f = await sshManagementFixture(t);
  const two = await f.session("two");
  const host = await f.management.store.create({
    name: "Webspace",
    host: "sftp.example.test",
    port: 22,
    username: "deploy",
    hostKey: hostKeyLine(),
    type: "sftp",
    auth: "key",
  });
  await f.management.grants.set(two.record, [host.id]);
  const socket = sshManagementSocket(f.dataDir);
  // Another session's process opens 64 connections and never sends a request line.
  const idle = await Promise.all(
    Array.from(
      { length: 64 },
      () =>
        new Promise((resolve, reject) => {
          const connection = net.connect(socket, () => resolve(connection));
          connection.once("error", reject);
        }),
    ),
  );
  t.after(() => idle.forEach((connection) => connection.destroy()));
  const manage = sshManagementClient(socket, two.capability);
  const { revision } = await manage("sftp_connection", { accessId: host.id });
  const started = Date.now();
  assert.deepEqual(await manage("authorize", { accessId: host.id, revision }), {
    allowed: true,
  });
  assert.ok(Date.now() - started < 5000);
});

const hostKeyLine = () => sshKeyPair().public.split(/\s+/).slice(0, 2).join(" ");

/** A publickey userauth request (RFC 4252 7) as an SSH client signs it. */
function userauthData(publicKey, { user = "deploy", hostKey = null } = {}) {
  const keyBlob = publicKeyBlob(publicKey);
  const algorithm = new WireReader(keyBlob).text();
  return Buffer.concat([
    wireString(Buffer.alloc(32, 7)),
    Buffer.from([50]),
    wireString(user),
    wireString("ssh-connection"),
    wireString(hostKey ? "publickey-hostbound-v00@openssh.com" : "publickey"),
    Buffer.from([1]),
    wireString(algorithm),
    wireString(keyBlob),
    ...(hostKey ? [wireString(publicKeyBlob(hostKey))] : []),
  ]);
}

/**
 * Session "one" assigned a key SFTP host, an SSH host and a password SFTP host; none
 * belongs to a project, so only the explicit assignment grants them.
 */
async function signFixture(t) {
  const f = await sshManagementFixture(t);
  const one = await f.session("one");
  const two = await f.session("two");
  const { store, grants } = f.management;
  const hostKey = hostKeyLine();
  const base = { host: "sftp.example.test", port: 22, username: "deploy", hostKey };
  const keyHost = await store.create({
    ...base,
    name: "Key webspace",
    type: "sftp",
    auth: "key",
  });
  const sshHost = await store.create({
    ...base,
    name: "Shell",
    keyId: keyHost.keyId,
  });
  const passwordHost = await store.create({
    ...base,
    name: "Password webspace",
    type: "sftp",
    auth: "password",
    password: randomUUID(),
  });
  await grants.set(one.record, [keyHost.id, sshHost.id, passwordHost.id]);
  const request = (session, accessId, data, flags = 0) =>
    session.call("sign", { accessId, data: data.toString("base64"), flags });
  return { f, one, two, keyHost, sshHost, passwordHost, hostKey, request };
}

test("sign signs an assigned key SFTP host's userauth with its key", async (t) => {
  const { one, keyHost, hostKey, request } = await signFixture(t);
  for (const data of [
    userauthData(keyHost.publicKey),
    userauthData(keyHost.publicKey, { hostKey }),
  ]) {
    const answer = await request(one, keyHost.id, data);
    assert.deepEqual(Object.keys(answer), ["signature"]);
    assert.ok(!JSON.stringify(answer).includes(keyHost.keyId));
    const reader = new WireReader(Buffer.from(answer.signature, "base64"));
    assert.equal(reader.text(), "ssh-ed25519");
    const signature = reader.string();
    assert.equal(ssh2.utils.parseKey(keyHost.publicKey).verify(data, signature), true);
  }
});

// SFTP accesses have no Legacy switch: the built-in client signs with SHA-1 when the
// server asks for it, as before the management socket (sftp-host-access.js).
test("sign and the SFTP connection sign an RSA key with SHA-1 when asked", async (t) => {
  const { f, one, hostKey, request } = await signFixture(t);
  const { store, grants } = f.management;
  const rsa = generateKey(f.root, "user-rsa", "rsa");
  const key = await store.keyStore.create({ name: "RSA", privateKey: rsa.privateText });
  const rsaHost = await store.create({
    host: "sftp.example.test",
    port: 22,
    username: "deploy",
    hostKey,
    name: "Old webspace",
    type: "sftp",
    auth: "key",
    keyId: key.id,
  });
  await grants.set(one.record, [rsaHost.id]);
  const data = userauthData(rsa.publicLine);
  const verify = (blob) => {
    const reader = new WireReader(Buffer.from(blob));
    assert.equal(reader.text(), "ssh-rsa");
    const signature = reader.string();
    assert.equal(
      ssh2.utils.parseKey(rsa.publicLine).verify(data, signature, "sha1"),
      true,
    );
  };
  verify(Buffer.from((await request(one, rsaHost.id, data, 0)).signature, "base64"));
  verify(await store.sftpConnection(rsaHost.id).agent.sign(data, 0));
});

test("sign refuses whatever is not a sign-in of an assigned key SFTP host", async (t) => {
  const { f, one, two, keyHost, sshHost, passwordHost, request } = await signFixture(t);
  const refused = { code: "SSH_SIGN_REFUSED", status: 403 };
  const data = userauthData(keyHost.publicKey);
  const unassigned = await f.management.store.create({
    name: "Unassigned",
    host: "other.example.test",
    port: 22,
    username: "deploy",
    hostKey: hostKeyLine(),
    type: "sftp",
    auth: "key",
  });
  await assert.rejects(
    request(one, unassigned.id, userauthData(unassigned.publicKey)),
    refused,
  );
  await assert.rejects(request(one, sshHost.id, data), refused);
  await assert.rejects(request(one, passwordHost.id, data), refused);
  await assert.rejects(request(one, "missing", data), refused);
  await assert.rejects(
    request(one, keyHost.id, userauthData(keyHost.publicKey, { user: "root" })),
    refused,
  );
  await assert.rejects(
    request(one, keyHost.id, userauthData(keyHost.publicKey, { hostKey: hostKeyLine() })),
    refused,
  );
  await assert.rejects(request(two, keyHost.id, data), refused);
  for (const input of [
    { accessId: keyHost.id, data: "", flags: 0 },
    { accessId: keyHost.id, data: "not base64!", flags: 0 },
    { accessId: keyHost.id, data: Buffer.alloc(8193).toString("base64"), flags: 0 },
    { accessId: keyHost.id, data: data.toString("base64"), flags: -1 },
    { accessId: keyHost.id, data: data.toString("base64"), flags: 1.5 },
  ])
    await assert.rejects(one.call("sign", input), { code: "SSH_INVALID_ARGUMENT" });
});

test("sign stops once the access is revoked", async (t) => {
  const { f, one, keyHost, request } = await signFixture(t);
  const data = userauthData(keyHost.publicKey);
  await request(one, keyHost.id, data);
  await f.management.grants.set(one.record, []);
  await assert.rejects(request(one, keyHost.id, data), {
    code: "SSH_SIGN_REFUSED",
    status: 403,
  });
});

test("sign checks the assignment again after the project lookup", async (t) => {
  const { f, one, keyHost, request } = await signFixture(t);
  const data = userauthData(keyHost.publicKey);
  const context = f.management.context.bind(f.management);
  // The session stops during the lookup; the record the lookup read is still running
  // and its stored grant still names the host.
  f.management.context = async (capability, signal) => {
    const answer = await context(capability, signal);
    writePrivate(path.join(f.dataDir, "sessions", "one.json"), {
      ...one.record,
      status: "stopped",
    });
    return answer;
  };
  await assert.rejects(request(one, keyHost.id, data), { status: 403 });
});

test("authorize, sftp_connection and sign look the project up once", async (t) => {
  const { f, one, keyHost, request } = await signFixture(t);
  f.management.grants.inherited = async () => {
    throw new Error("a second project lookup");
  };
  const { revision } = await one.call("sftp_connection", { accessId: keyHost.id });
  assert.deepEqual(await one.call("authorize", { accessId: keyHost.id, revision }), {
    allowed: true,
  });
  await request(one, keyHost.id, userauthData(keyHost.publicKey));
});

test("sign passes a vault that does not answer through", async (t) => {
  const { f, one, keyHost, request } = await signFixture(t);
  f.management.store.keyBackend.sign = async () => {
    throw Object.assign(new Error("down"), { code: "SSH_VAULT_UNREACHABLE" });
  };
  await assert.rejects(request(one, keyHost.id, userauthData(keyHost.publicKey)), {
    code: "SSH_VAULT_UNREACHABLE",
    status: 503,
  });
});

test("sign passes a vault that refuses the access key through, without a key in it", async (t) => {
  const { f, one, keyHost, request } = await signFixture(t);
  f.management.store.keyBackend.sign = async () => {
    throw Object.assign(new Error("refused"), { code: "SSH_VAULT_ACCESS_DENIED" });
  };
  await assert.rejects(request(one, keyHost.id, userauthData(keyHost.publicKey)), {
    code: "SSH_VAULT_ACCESS_DENIED",
    status: 503,
  });
});

/** A password backend in vault mode that holds every password and names `relay`. */
function vaultPasswords(store, relay) {
  store.passwordBackend = {
    mode: "vault",
    relay,
    location: () => "vault",
    probe: async () => ({ relay }),
  };
  store.passwords.read = () => {
    throw new Error("a password in the vault is never read from a file");
  };
}

test("sftp_connection answers a key host with its public key to sign with", async (t) => {
  const { f, one, keyHost, hostKey } = await signFixture(t);
  const answer = await one.call("sftp_connection", { accessId: keyHost.id });
  assert.deepEqual(answer, {
    revision: f.management.store.revision(keyHost.id),
    host: "sftp.example.test",
    port: 22,
    username: "deploy",
    hostKey,
    remoteRoot: null,
    auth: "sign",
    publicKey: keyHost.publicKey,
  });
  const text = JSON.stringify(answer);
  assert.equal(text.includes(keyHost.keyId), false);
  assert.equal(text.includes("identities/"), false);
  assert.equal(text.includes("PRIVATE KEY"), false);
});

test("sftp_connection hands out a file-mode password only for an assigned host", async (t) => {
  const { f, one, two, passwordHost, sshHost } = await signFixture(t);
  const password = f.management.store.passwords.read(
    passwordHost.id,
    f.management.store.row(passwordHost.id).credentialRevision,
  );
  const answer = await one.call("sftp_connection", { accessId: passwordHost.id });
  assert.equal(answer.auth, "password");
  assert.equal(answer.password, password);
  assert.equal(Object.hasOwn(answer, "door"), false);
  const notBound = { status: 403, message: serverMessages.ssh.accessNotBound };
  await assert.rejects(
    two.call("sftp_connection", { accessId: passwordHost.id }),
    notBound,
  );
  await assert.rejects(one.call("sftp_connection", { accessId: "missing" }), notBound);
  await assert.rejects(one.call("sftp_connection", { accessId: sshHost.id }), {
    code: "SSH_HOST_TYPE",
  });
  await f.management.grants.set(one.record, [sshHost.id]);
  await assert.rejects(
    one.call("sftp_connection", { accessId: passwordHost.id }),
    notBound,
  );
});

test("sftp_connection sends a vault password host through the door", async (t) => {
  const { f, one, two, passwordHost } = await signFixture(t);
  const { store } = f.management;
  const relay = { socket: "/tmp/apv-relay.sock", hostKey: hostKeyLine() };
  vaultPasswords(store, relay);
  const answer = await one.call("sftp_connection", { accessId: passwordHost.id });
  assert.equal(answer.auth, "door");
  assert.deepEqual(answer.door, {
    socket: sshRelayDoorSocket(f.dataDir),
    hostKey: relay.hostKey,
  });
  assert.equal(
    answer.login,
    relayLogin(passwordHost.id, store.row(passwordHost.id).credentialRevision),
  );
  assert.equal(Object.hasOwn(answer, "password"), false);
  // The vault relay's own socket stays with the server.
  assert.equal(JSON.stringify(answer).includes(relay.socket), false);
  await assert.rejects(two.call("sftp_connection", { accessId: passwordHost.id }), {
    status: 403,
    message: serverMessages.ssh.accessNotBound,
  });
  vaultPasswords(store, null);
  await assert.rejects(one.call("sftp_connection", { accessId: passwordHost.id }), {
    code: "SSH_VAULT_NO_RELAY",
  });
});

test("authorize follows the assignment and the access revision", async (t) => {
  const { f, one, two, keyHost } = await signFixture(t);
  const { store, grants } = f.management;
  const { revision } = await one.call("sftp_connection", { accessId: keyHost.id });
  const ask = (session, input) => session.call("authorize", input);
  assert.deepEqual(await ask(one, { accessId: keyHost.id, revision }), { allowed: true });
  assert.deepEqual(await ask(two, { accessId: keyHost.id, revision }), {
    allowed: false,
  });
  assert.deepEqual(await ask(one, { accessId: "missing", revision }), {
    allowed: false,
  });
  // Another revision than the one the connection was made with.
  assert.deepEqual(await ask(one, { accessId: keyHost.id, revision: "other" }), {
    allowed: false,
  });
  const revisionOf = store.revision.bind(store);
  store.revision = (id) => `${revisionOf(id)}-changed`;
  assert.deepEqual(await ask(one, { accessId: keyHost.id, revision }), {
    allowed: false,
  });
  store.revision = revisionOf;
  assert.deepEqual(await ask(one, { accessId: keyHost.id, revision }), { allowed: true });
  await grants.set(one.record, []);
  assert.deepEqual(await ask(one, { accessId: keyHost.id, revision }), {
    allowed: false,
  });
  // A revoked capability is the 403 problem, which the session reads as not allowed.
  await assert.rejects(
    f.management.call({ ...one.capability, token: "0".repeat(64) }, "authorize", {
      accessId: keyHost.id,
      revision,
    }),
    { status: 403 },
  );
});
