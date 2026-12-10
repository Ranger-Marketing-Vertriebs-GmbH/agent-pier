// The consumers of managed SSH keys in vault mode, against the real vault daemon
// (unprivileged, temporary folders): the session agent, the server's own `ssh`, and
// SFTP. The managed key lives only in the vault; its identities folder keeps only the
// public file, so every sign-in here proves no private key file is needed.
import { after, before, describe, test } from "node:test";
import assert from "node:assert/strict";
import { randomBytes, randomUUID } from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import ssh2 from "ssh2";
import { toolError } from "../../server/features/assistants/tool-errors.js";
import { createKeyBackend } from "../../server/features/ssh/key-backend.js";
import { VAULT_PROTOCOL } from "../../server/features/ssh/key-backend-vault.js";
import { vaultUnreachable } from "../../server/features/ssh/ssh-errors.js";
import { WireReader } from "../../server/features/ssh/ssh-agent-protocol.js";
import { SshAccessStore } from "../../server/features/ssh/ssh-access-store.js";
import { SshAgentRegistry } from "../../server/features/ssh/ssh-agent-registry.js";
import { SshCatalog } from "../../server/features/ssh/ssh-catalog.js";
import {
  detectOpenSsh,
  supportsSessionBind,
} from "../../server/features/ssh/ssh-openssh-version.js";
import { runSshCommand } from "../../server/features/ssh/ssh-run.js";
import { SessionSshAgents } from "../../server/features/ssh/ssh-session-agents.js";
import { serverMessages } from "../../server/lib/i18n/de.js";
import { agentSshFixture, hostId } from "../helpers/agent-ssh-fixture.js";
import { AgentClient, generateKey, userauth } from "../helpers/ssh-agent-client.js";
import { sshManagementFixture } from "../helpers/ssh-management.js";
import { exec, openSshFixture } from "../helpers/ssh-openssh-fixture.js";
import { host, launch } from "../helpers/ssh-session-agents-fixture.js";
import { startSftpServer } from "../helpers/sftp-server.js";
import { createVaultDaemonFixture } from "../helpers/vault-daemon-fixture.js";

const openssh = await detectOpenSsh().catch(() => null);
const unsupported = supportsSessionBind(openssh) ? false : "needs OpenSSH 8.9 or newer";

const vault = createVaultDaemonFixture();
after(() => vault.cleanup());

// A running daemon for one instance, and a backend that talks to it.
async function startVault(dataDir) {
  const l = vault.layout([{ instanceId: "a", dataDir }]);
  const daemon = vault.start(l);
  await daemon.ready;
  const { socket, instanceId } = l.entries[0];
  const keyBackend = createKeyBackend({ dataDir, enrollment: { instanceId, socket } });
  return { l, daemon, socket, keyBackend, auditFile: path.join(l.state, "audit.log") };
}

async function stopDaemon(daemon) {
  daemon.child.kill("SIGTERM");
  await daemon.exited;
}

// The audit log's signature records (it also records generate, import and remove).
const auditLines = (file) =>
  fs.existsSync(file)
    ? fs
        .readFileSync(file, "utf8")
        .split("\n")
        .filter(Boolean)
        .filter((line) => JSON.parse(line).action === "sign")
    : [];

const blobOf = (line) => line.trim().split(/\s+/)[1];

describe("vault keys with real OpenSSH", { skip: unsupported }, () => {
  let f;
  let v;
  const savedSock = process.env.SSH_AUTH_SOCK;
  before(async () => {
    delete process.env.SSH_AUTH_SOCK;
    const dataDir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "ap-vc-")));
    v = await startVault(dataDir);
    f = await openSshFixture({ openssh, keyBackend: v.keyBackend });
  });
  after(async () => {
    if (savedSock !== undefined) process.env.SSH_AUTH_SOCK = savedSock;
    await f?.close();
  });

  const identityFolder = () => path.join(f.dataDir, "ssh", "identities", f.key.id);

  test("the managed key exists only in the vault", () => {
    const names = fs.readdirSync(identityFolder());
    assert.ok(names.includes("identity.pub"));
    assert.equal(names.includes("identity"), false);
  });

  test("a session signs in through the session agent with a vault key", async (t) => {
    const s = await f.session(t);
    const before = auditLines(v.auditFile).length;
    const { stdout } = await exec("ssh", [s.alias, "echo", "vault-agent"], {
      env: s.env,
    });
    assert.equal(stdout.trim(), "vault-agent");
    assert.equal(auditLines(v.auditFile).length, before + 1);
    assert.equal(s.audit().filter((row) => row.action === "ssh.connected").length, 1);
  });

  test("the server's own ssh signs through its call agent, never the vault socket", async (t) => {
    const before = auditLines(v.auditFile).length;
    assert.deepEqual(await f.store.test(f.host.id), { ok: true });
    assert.equal(auditLines(v.auditFile).length, before + 1);
    const connection = await f.store.connection(f.host.id);
    t.after(() => connection.cleanup());
    const options = connection.args.filter(
      (_, index) => connection.args[index - 1] === "-o",
    );
    const agent = options.find((option) => option.startsWith("IdentityAgent="));
    const socket = agent.slice("IdentityAgent=".length);
    assert.ok(socket.startsWith(path.join(f.home, ".agentpier-ssh") + path.sep));
    assert.equal(
      connection.args.some((arg) => arg.includes(v.socket)),
      false,
    );
    assert.ok(options.includes("IdentitiesOnly=yes"));
    assert.equal(
      connection.args[connection.args.indexOf("-i") + 1],
      `../../identities/${f.key.id}/identity.pub`,
    );
    const result = await runSshCommand(connection, "echo own-ssh", { timeoutMs: 20_000 });
    assert.equal(result.stdout.trim(), "own-ssh");
    assert.equal(result.exitCode, 0);
  });

  test("SFTP signs in with the vault key and offers only that key", async (t) => {
    // The vault holds three keys; only the host's own is ever offered.
    const others = [await v.keyBackend.generate(), await v.keyBackend.generate()];
    t.after(async () => {
      for (const other of others) await v.keyBackend.remove(other);
    });
    const users = { deploy: { publicKey: f.key.publicKey } };
    const server = await startSftpServer({ users });
    t.after(() => server.close());
    const sftp = await f.store.create({
      name: "Vault files",
      host: server.host,
      port: server.port,
      username: "deploy",
      hostKey: server.hostKey,
      type: "sftp",
      auth: "key",
      keyId: f.key.id,
    });
    const connection = f.store.sftpConnection(sftp.id);
    assert.equal(connection.privateKey, undefined);
    const { probe, sign, ...agent } = connection.agent;
    assert.deepEqual(agent, { publicKey: f.key.publicKey });
    assert.equal(typeof sign, "function");
    // The pre-check asks through the key backend, so its answer reaches the status.
    const seen = [];
    f.store.keyBackend.onReachability = (reachable) => seen.push(reachable);
    // The daemon speaks protocol 10, which requires the access key.
    assert.equal(await probe(), 10);
    assert.ok(VAULT_PROTOCOL <= 10);
    // The reachability check and the check that the vault holds the key.
    assert.deepEqual(seen, [true, true]);
    f.store.keyBackend.onReachability = null;
    assert.deepEqual(await f.store.test(sftp.id), { ok: true });
    assert.ok(server.offeredKeys().length > 0);
    assert.deepEqual(new Set(server.offeredKeys()), new Set([blobOf(f.key.publicKey)]));

    // A key the vault does not hold fails as a missing key, without asking the host.
    const gone = await f.store.keyStore.create({ name: "Not in the vault" });
    await v.keyBackend.remove(gone);
    const missing = await f.store.create({
      name: "Missing key",
      host: server.host,
      port: server.port,
      username: "deploy",
      hostKey: server.hostKey,
      type: "sftp",
      auth: "key",
      keyId: gone.id,
    });
    const offered = server.offeredKeys().length;
    await assert.rejects(f.store.test(missing.id), {
      status: 409,
      code: "SSH_KEY_NOT_FOUND",
      message: serverMessages.ssh.keyNotFound,
    });
    assert.equal(server.offeredKeys().length, offered);
  });

  test("a stopped vault fails ssh with vaultUnreachable; a restarted one works without a new session", async (t) => {
    const s = await f.session(t);
    const server = await startSftpServer({
      users: { deploy: { publicKey: f.key.publicKey } },
    });
    t.after(() => server.close());
    const sftp = await f.store.create({
      name: "Vault files 2",
      host: server.host,
      port: server.port,
      username: "deploy",
      hostKey: server.hostKey,
      type: "sftp",
      auth: "key",
      keyId: f.key.id,
    });
    await stopDaemon(v.daemon);
    try {
      await assert.rejects(exec("ssh", [s.alias, "true"], { env: s.env }));
      assert.ok(
        s
          .audit()
          .some(
            (row) =>
              row.action === "ssh.denied" && row.details.code === "SSH_VAULT_UNREACHABLE",
          ),
      );
      const unreachable = {
        status: 503,
        code: "SSH_VAULT_UNREACHABLE",
        message: serverMessages.ssh.vaultUnreachable,
      };
      await assert.rejects(f.store.test(f.host.id), unreachable);
      await assert.rejects(f.store.test(sftp.id), unreachable);
      assert.equal(server.offeredKeys().length, 0);
    } finally {
      v.daemon = vault.start(v.l);
      await v.daemon.ready;
    }
    const { stdout } = await exec("ssh", [s.alias, "echo", "back"], { env: s.env });
    assert.equal(stdout.trim(), "back");
    assert.deepEqual(await f.store.test(f.host.id), { ok: true });
    assert.deepEqual(await f.store.test(sftp.id), { ok: true });
  });
});

// The session agent at the protocol level: a legacy host lets an RSA key sign with
// SHA-1 through the vault; a normal host refuses that request before the vault sees it.
test("a legacy RSA host signs with SHA-1, a normal host refuses before the vault", async (t) => {
  const dataDir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "ap-vl-")));
  const home = fs.realpathSync(fs.mkdtempSync("/tmp/aph-"));
  t.after(() => {
    fs.rmSync(dataDir, { recursive: true, force: true });
    fs.rmSync(home, { recursive: true, force: true });
  });
  fs.mkdirSync(path.join(dataDir, "sessions"), { recursive: true, mode: 0o700 });
  const v = await startVault(dataDir);
  t.after(() => stopDaemon(v.daemon));
  const rsa = generateKey(dataDir, "user-rsa", "rsa");
  const hostKey = generateKey(dataDir, "host");
  await v.keyBackend.import(rsa.privateText);
  fs.rmSync(rsa.file);
  const keyId = randomUUID();
  const extra = { keyId, publicKey: rsa.publicLine, hostKey: hostKey.publicLine };
  const accesses = [
    host("access-legacy", "Old switch", {
      ...extra,
      username: "legacy",
      legacyAlgorithms: true,
    }),
    host("access-modern", "New box", { ...extra, username: "deploy" }),
  ];
  const assigned = new Map();
  const records = new Map();
  const audit = [];
  const log = { warn: () => {}, error: () => {} };
  const registry = new SshAgentRegistry({
    dataDir,
    audit: { append: (row) => audit.push(row) },
    openssh: { major: 10, minor: 2 },
    home,
    log,
    keyBackend: v.keyBackend,
  });
  const agents = new SessionSshAgents({
    dataDir,
    store: { list: () => accesses },
    grants: {
      effective: async (session) => [...(assigned.get(session.id) ?? [])],
      set: async (session, ids) => assigned.set(session.id, ids),
    },
    sessions: { list: async () => [...records.values()] },
    log,
    registry,
  });
  const f = {
    agents,
    ids: [],
    save(record) {
      records.set(record.id, record);
      fs.writeFileSync(
        path.join(dataDir, "sessions", `${record.id}.json`),
        JSON.stringify(record),
      );
    },
  };
  t.after(async () => {
    for (const id of f.ids) await agents.discard(id);
    await agents.close();
    await registry.close();
  });
  const { id, record } = await launch(f);
  assigned.set(
    record.id,
    accesses.map((access) => access.id),
  );
  await agents.sync(record);
  const socketPath = agents.launchDetails(id).socketPath;

  async function signAs(user, algorithm, flags) {
    const client = await AgentClient.connect(socketPath);
    try {
      const sessionId = randomBytes(32);
      assert.equal(await client.bind({ hostKey, sessionId }), 6);
      const data = userauth({ sessionId, user, keyBlob: rsa.blob, algorithm });
      const reply = await client.signReply(rsa.blob, data, flags);
      return { reply, data };
    } finally {
      await client.close();
    }
  }

  const legacy = await signAs("legacy", "ssh-rsa", 0);
  assert.equal(legacy.reply[0], 14);
  const signature = new WireReader(new WireReader(legacy.reply, 1).string());
  assert.equal(signature.text(), "ssh-rsa");
  assert.equal(
    ssh2.utils.parseKey(rsa.publicLine).verify(legacy.data, signature.string(), "sha1"),
    true,
  );
  assert.equal(auditLines(v.auditFile).length, 1);

  const refused = await signAs("deploy", "ssh-rsa", 0);
  assert.equal(refused.reply[0], 5);
  assert.equal(auditLines(v.auditFile).length, 1);
  assert.ok(
    audit.some(
      (row) => row.action === "ssh.denied" && row.details.code === "SSH_AGENT_LEGACY",
    ),
  );

  const modern = await signAs("deploy", "rsa-sha2-512", 4);
  assert.equal(modern.reply[0], 14);
  assert.equal(auditLines(v.auditFile).length, 2);
});

// SFTP accesses have no Legacy switch: an RSA key signs with SHA-1 through the vault
// when the server asks for it, as the built-in client always did.
test("an SFTP access signs an RSA key with SHA-1 through the vault", async (t) => {
  const dataDir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "ap-vs-")));
  const home = fs.realpathSync(fs.mkdtempSync("/tmp/aph-"));
  t.after(() => {
    fs.rmSync(dataDir, { recursive: true, force: true });
    fs.rmSync(home, { recursive: true, force: true });
  });
  const v = await startVault(dataDir);
  t.after(() => stopDaemon(v.daemon));
  const catalog = new SshCatalog({ dataDir });
  catalog.migrate();
  const store = new SshAccessStore({
    dataDir,
    catalog,
    agentHome: home,
    keyBackend: v.keyBackend,
  });
  const rsa = generateKey(home, "user-rsa", "rsa");
  const key = await store.keyStore.create({ name: "RSA", privateKey: rsa.privateText });
  const sftp = await store.create({
    name: "Old webspace",
    host: "sftp.example.test",
    port: 22,
    username: "deploy",
    hostKey: generateKey(home, "host").publicLine,
    type: "sftp",
    auth: "key",
    keyId: key.id,
  });
  const data = userauth({
    sessionId: randomBytes(32),
    keyBlob: rsa.blob,
    algorithm: "ssh-rsa",
  });
  const signature = new WireReader(
    await store.sftpConnection(sftp.id).agent.sign(data, 0),
  );
  assert.equal(signature.text(), "ssh-rsa");
  assert.equal(
    ssh2.utils.parseKey(rsa.publicLine).verify(data, signature.string(), "sha1"),
    true,
  );
  assert.equal(auditLines(v.auditFile).length, 1);
});

test("an agent's SSH command on a stopped vault is refused with the vault's code", async (t) => {
  const f = await agentSshFixture(t);
  f.grant([{ accessId: hostId, mode: "trusted" }]);
  f.catalog.assertKeysReachable = async () => {
    throw vaultUnreachable();
  };
  let refusal;
  await f.execute(f.ownTurn(), "process.exit(0)").catch((error) => (refusal = error));
  assert.equal(refusal?.code, "SSH_VAULT_UNREACHABLE");
  assert.equal(refusal.status, 503);
  assert.equal(toolError(refusal).code, "SSH_VAULT_UNREACHABLE");
  assert.deepEqual(
    f.audit.filter((e) => e.action === "ssh.denied").map((e) => e.details.code),
    ["SSH_VAULT_UNREACHABLE"],
  );
  assert.equal(f.catalog.connections, 0);
});

test("the session's ssh_test_host names a stopped vault instead of a failed sign-in", async (t) => {
  const f = await sshManagementFixture(t);
  const origin = await f.session("origin");
  const key = await origin.call("ssh_generate_key", { name: "Box", requestId: "key" });
  const host = await origin.call("ssh_register_host", {
    name: "Box",
    host: "box.invalid",
    port: 22,
    username: "admin",
    keyId: key.id,
    hostKey: key.publicKey,
    trustSource: { kind: "user" },
    requestId: "host",
  });
  const store = f.management.store;
  let ran = 0;
  store.run = async () => {
    ran += 1;
    return { stdout: "", stderr: "" };
  };
  store.keyBackend.probe = async () => {
    throw Object.assign(new Error("down"), { code: "SSH_VAULT_UNREACHABLE" });
  };
  await assert.rejects(origin.call("ssh_test_host", { accessId: host.id }), {
    code: "SSH_VAULT_UNREACHABLE",
  });
  assert.equal(ran, 0);
});
