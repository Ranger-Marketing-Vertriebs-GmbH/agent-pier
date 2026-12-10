import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { createHash, randomBytes, randomUUID } from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import test, { after } from "node:test";
import { agentMessage } from "../../server/features/ssh/ssh-agent-protocol.js";
import { accessForSocket } from "../../server/features/ssh/vault-access.js";
import { VaultClient } from "../../server/features/ssh/vault-client.js";
import { relaySocketFor } from "../../server/features/ssh/vault-relay-wire.js";
import { extension, keyedExchange } from "../helpers/vault-agent-client.js";
import { createVaultDaemonFixture } from "../helpers/vault-daemon-fixture.js";
import { startSftpServer } from "../helpers/sftp-server.js";

const { layout, start, cleanup } = createVaultDaemonFixture();
after(cleanup);

// Straight to the daemon's relay: the server's door is covered by ssh-relay-door.test.js.
const helper = path.resolve("tests/helpers/relay-direct-proxy.js");
const password = `pw "with" %s, \\ spaces and ü ${randomUUID()}`;

// The system's OpenSSH binaries, never a wrapper on PATH (an AgentPier session puts its
// own ssh, sftp and scp first, bound to the user's config).
function bin(name) {
  for (const dir of ["/usr/bin", "/usr/local/bin", "/opt/homebrew/bin"]) {
    const file = path.join(dir, name);
    try {
      fs.accessSync(file, fs.constants.X_OK);
      return file;
    } catch {
      // Next folder.
    }
  }
  return null;
}
const missing = (...names) => {
  const gone = names.filter((name) => !bin(name));
  return gone.length > 0 ? `OpenSSH ${gone.join(", ")} is not installed` : false;
};

function run(file, args, { timeout = 30_000 } = {}) {
  return new Promise((resolve) => {
    execFile(file, args, { timeout, encoding: "utf8" }, (error, stdout, stderr) =>
      resolve({
        code: error ? (typeof error.code === "number" ? error.code : -1) : 0,
        stdout,
        stderr,
      }),
    );
  });
}

const identities = async (socket, key) => {
  const { frames } = await keyedExchange(socket, key, [
    Buffer.from([agentMessage.REQUEST_IDENTITIES]),
  ]);
  return frames[0].readUInt32BE(1);
};

// A test-local ssh_config: nothing from ~/.ssh, no agent, no identity, only auth none.
// The helper writes the relay's first line, `<lineLogin> <key>`, before SSH.
function writeConfig(dir, { login, relaySocket, relayHostKey, lineLogin, key }) {
  const knownHosts = path.join(dir, "known_hosts");
  fs.writeFileSync(knownHosts, `t ${relayHostKey}\n`);
  const config = path.join(dir, "ssh_config");
  fs.writeFileSync(
    config,
    [
      "Host t",
      `  User ${login}`,
      "  HostKeyAlias t",
      `  ProxyCommand "${process.execPath}" "${helper}" "${relaySocket}" ${lineLogin} ${key}`,
      `  UserKnownHostsFile "${knownHosts}"`,
      "  GlobalKnownHostsFile /dev/null",
      "  StrictHostKeyChecking yes",
      "  UpdateHostKeys no",
      "  PreferredAuthentications none",
      "  BatchMode yes",
      "  IdentityAgent none",
      "  IdentitiesOnly yes",
      "  IdentityFile none",
      "  ControlMaster no",
      "  ControlPath none",
      "  IgnoreUnknown WarnWeakCrypto",
      "  WarnWeakCrypto no-pq-kex",
      "",
    ].join("\n"),
  );
  return config;
}

// One daemon with the given instances, an ssh2 SFTP target with user "deploy", and a
// record for it stored in the first instance.
async function setUp(t, { instances = [{ instanceId: "a" }], targetPassword } = {}) {
  const l = layout(instances);
  const d = start(l);
  t.after(async () => {
    if (d.child.exitCode === null) d.child.kill("SIGTERM");
    await d.exited;
  });
  await d.ready;
  const target = await startSftpServer({
    users: { deploy: { password: targetPassword ?? password } },
  });
  t.after(() => target.close());
  const clients = l.entries.map(
    (entry) =>
      new VaultClient({ socket: entry.socket, access: accessForSocket(entry.socket) }),
  );
  const accessId = randomUUID();
  const revision = randomUUID();
  await clients[0].putPassword(
    {
      accessId,
      revision,
      host: target.host,
      port: target.port,
      username: "deploy",
      hostKey: target.hostKey,
    },
    password,
  );
  const infos = await Promise.all(clients.map((client) => client.versionInfo()));
  // The first line names `lineLogin`: the record's login unless given.
  const configFor = (
    index,
    login = `${accessId}.${revision}`,
    { lineLogin = `${accessId}.${revision}`, key = l.accessKey } = {},
  ) =>
    writeConfig(fs.mkdtempSync(path.join(l.dir, "c-")), {
      login,
      relaySocket: infos[index].relaySocket,
      relayHostKey: infos[index].relayHostKey,
      lineLogin,
      key,
    });
  return { l, d, target, clients, infos, configFor, accessId, revision };
}

function sftp(config, commands) {
  const batch = path.join(path.dirname(config), `batch-${randomUUID()}`);
  fs.writeFileSync(batch, `${commands.join("\n")}\n`);
  return run(bin("sftp"), ["-F", config, "-S", bin("ssh"), "-b", batch, "t"]);
}

async function scpArgs() {
  const { stderr } = await run(bin("ssh"), ["-V"]);
  const [, major] = /OpenSSH_(\d+)/.exec(stderr) ?? [];
  // Before OpenSSH 9.0 scp speaks the legacy protocol unless told -s.
  return Number(major) < 9 ? ["-s"] : [];
}

const sha256 = (file) => createHash("sha256").update(fs.readFileSync(file)).digest("hex");

test("the daemon binds a 0600 relay socket per instance and names it in the version reply", async (t) => {
  const { l, d, infos } = await setUp(t, {
    instances: [{ instanceId: "a" }, { instanceId: "b" }],
  });
  for (const [index, entry] of l.entries.entries()) {
    const relay = relaySocketFor(entry.socket);
    assert.equal(fs.statSync(relay).mode & 0o777, 0o600);
    assert.ok(fs.statSync(relay).isSocket());
    assert.equal(infos[index].version, 10);
    assert.equal(infos[index].relaySocket, relay);
    assert.ok(infos[index].relayHostKey.startsWith("ssh-ed25519 "));
    assert.equal(infos[index].relayHostKey.split(" ").length, 2);
  }
  assert.notEqual(infos[0].relayHostKey, infos[1].relayHostKey);
  d.child.kill("SIGTERM");
  assert.equal(await d.exited, 0);
  for (const entry of l.entries)
    assert.equal(fs.existsSync(relaySocketFor(entry.socket)), false);
});

test("the relay host key survives a restart and is never listed as a key", async (t) => {
  const { l, d, infos } = await setUp(t);
  const socket = l.entries[0].socket;
  assert.equal(await identities(socket, l.accessKey), 0);
  const folder = path.join(l.state, "501", "a", "relay");
  assert.equal(fs.statSync(folder).mode & 0o777, 0o700);
  assert.equal(fs.statSync(path.join(folder, "host_ed25519")).mode & 0o777, 0o600);
  d.child.kill("SIGTERM");
  assert.equal(await d.exited, 0);
  const again = start(l);
  t.after(async () => {
    if (again.child.exitCode === null) again.child.kill("SIGTERM");
    await again.exited;
  });
  await again.ready;
  const info = await new VaultClient({
    socket,
    access: accessForSocket(socket),
  }).versionInfo();
  assert.equal(info.relayHostKey, infos[0].relayHostKey);
  assert.equal(info.passwords, 1);
  assert.equal(await identities(socket, l.accessKey), 0);
});

test("an unparsable relay host key is replaced", async (t) => {
  const { l, d, infos } = await setUp(t);
  d.child.kill("SIGTERM");
  assert.equal(await d.exited, 0);
  fs.writeFileSync(path.join(l.state, "501", "a", "relay", "host_ed25519"), "broken");
  const again = start(l);
  t.after(async () => {
    if (again.child.exitCode === null) again.child.kill("SIGTERM");
    await again.exited;
  });
  await again.ready;
  const info = await new VaultClient({
    socket: l.entries[0].socket,
    access: accessForSocket(l.entries[0].socket),
  }).versionInfo();
  assert.ok(info.relayHostKey.startsWith("ssh-ed25519 "));
  assert.notEqual(info.relayHostKey, infos[0].relayHostKey);
  assert.match(again.stderr(), /instance a: the relay host key was unparsable; replaced/);
});

test(
  "a relay host key that cannot be read is never replaced",
  { skip: process.getuid() === 0 ? "root reads a 0000 file" : false },
  async (t) => {
    const { l, d, infos } = await setUp(t);
    d.child.kill("SIGTERM");
    assert.equal(await d.exited, 0);
    const file = path.join(l.state, "501", "a", "relay", "host_ed25519");
    const before = fs.readFileSync(file, "utf8");
    // A read error other than a missing file (here EACCES; EIO or EMFILE alike).
    fs.chmodSync(file, 0o000);
    const blocked = start(l);
    t.after(async () => {
      if (blocked.child.exitCode === null) blocked.child.kill("SIGTERM");
      await blocked.exited;
    });
    await blocked.ready;
    const socket = l.entries[0].socket;
    assert.match(blocked.stderr(), /cannot serve the relay of instance a: EACCES\n/);
    assert.equal(await identities(socket, l.accessKey), 0, "the keys are still served");
    const without = await new VaultClient({
      socket,
      access: accessForSocket(socket),
    }).versionInfo();
    assert.equal(without.relaySocket, null);
    blocked.child.kill("SIGTERM");
    assert.equal(await blocked.exited, 0);

    fs.chmodSync(file, 0o600);
    assert.equal(fs.readFileSync(file, "utf8"), before, "nothing was replaced");
    const again = start(l);
    t.after(async () => {
      if (again.child.exitCode === null) again.child.kill("SIGTERM");
      await again.exited;
    });
    await again.ready;
    const info = await new VaultClient({
      socket,
      access: accessForSocket(socket),
    }).versionInfo();
    assert.equal(info.relayHostKey, infos[0].relayHostKey);
  },
);

test(
  "stock sftp and scp transfer through the relay",
  { skip: missing("sftp", "scp", "ssh") },
  async (t) => {
    const { l, target, configFor } = await setUp(t);
    const config = configFor(0);
    const local = path.join(l.dir, "data.bin");
    fs.writeFileSync(local, randomBytes(4 * 1024 * 1024));
    const back = path.join(l.dir, "back.bin");
    const put = await sftp(config, [`put "${local}" /up.bin`, `get /up.bin "${back}"`]);
    assert.equal(put.code, 0, put.stderr);
    assert.equal(sha256(path.join(target.root, "up.bin")), sha256(local));
    assert.equal(sha256(back), sha256(local));

    const mode = await scpArgs();
    const scp = (...args) =>
      run(bin("scp"), ["-F", config, "-S", bin("ssh"), ...mode, ...args]);
    const up = await scp(local, "t:/scp.bin");
    assert.equal(up.code, 0, up.stderr);
    assert.equal(sha256(path.join(target.root, "scp.bin")), sha256(local));
    const down = path.join(l.dir, "scp-back.bin");
    const got = await scp("t:/scp.bin", down);
    assert.equal(got.code, 0, got.stderr);
    assert.equal(sha256(down), sha256(local));
  },
);

test(
  "stock sftp shows the relay's reason for a wrong password",
  { skip: missing("sftp", "ssh") },
  async (t) => {
    const { configFor } = await setUp(t, { targetPassword: "another-password" });
    const result = await sftp(configFor(0), ["ls /"]);
    assert.notEqual(result.code, 0);
    assert.match(result.stderr, /agentpier-vault: SFTP_AUTH_FAILED/);
  },
);

test(
  "an unknown login fails with Permission denied",
  { skip: missing("sftp", "ssh") },
  async (t) => {
    const { configFor } = await setUp(t);
    const result = await sftp(configFor(0, `${randomUUID()}.${randomUUID()}`), ["ls /"]);
    assert.notEqual(result.code, 0);
    assert.match(result.stderr, /Permission denied/);
  },
);

test(
  "ssh t true gets the scp -s line and no shell",
  { skip: missing("ssh") },
  async (t) => {
    const { configFor, target } = await setUp(t);
    const result = await run(bin("ssh"), ["-F", configFor(0), "t", "true"]);
    assert.equal(result.code, 1);
    assert.equal(result.stdout, "");
    assert.match(
      result.stderr,
      /carries SFTP only: use sftp, or scp -s with OpenSSH before 9\.0\. Remote commands, shells and rsync are not available\./,
    );
    assert.equal(target.authAttempts(), 0);
  },
);

test(
  "the post-quantum warning of OpenSSH 10.1+ does not appear on the local leg",
  { skip: missing("sftp", "ssh") },
  async (t) => {
    const { configFor } = await setUp(t);
    const result = await sftp(configFor(0), ["ls /"]);
    assert.equal(result.code, 0, result.stderr);
    assert.doesNotMatch(result.stderr, /post-quantum/i);
  },
);

test("an instance whose relay path is too long keeps serving keys without a relay", async (t) => {
  const probe = layout([{ instanceId: "x" }]);
  // An agent socket of 100 bytes fits; its relay socket (6 bytes longer) does not.
  const prefix = Buffer.byteLength(path.join(probe.runDir, "501-"));
  const instanceId = "i".repeat(100 - prefix - ".sock".length);
  const l = layout([{ instanceId }]);
  const socket = l.entries[0].socket;
  assert.ok(Buffer.byteLength(socket) <= 103);
  assert.equal(relaySocketFor(socket), null);
  const d = start(l);
  t.after(async () => {
    if (d.child.exitCode === null) d.child.kill("SIGTERM");
    await d.exited;
  });
  await d.ready;
  assert.match(
    d.stderr(),
    new RegExp(`instance ${instanceId}: no relay, the socket path is too long`),
  );
  const { frames } = await keyedExchange(socket, l.accessKey, [
    extension("generate@agentpier.dev"),
  ]);
  assert.equal(frames[0][0], agentMessage.EXTENSION_RESPONSE);
  assert.equal(await identities(socket, l.accessKey), 1);
  const info = await new VaultClient({
    socket,
    access: accessForSocket(socket),
  }).versionInfo();
  assert.equal(info.relaySocket, null);
  assert.equal(info.relayHostKey, null);
  assert.deepEqual(
    fs.readdirSync(l.runDir).filter((name) => name.includes("relay")),
    [],
  );
});

test(
  "two instances of one uid see only their own records",
  { skip: missing("sftp", "ssh") },
  async (t) => {
    const { infos, configFor } = await setUp(t, {
      instances: [{ instanceId: "a" }, { instanceId: "b" }],
    });
    assert.equal(infos[0].passwords, 1);
    assert.equal(infos[1].passwords, 0);
    const own = await sftp(configFor(0), ["ls /"]);
    assert.equal(own.code, 0, own.stderr);
    const other = await sftp(configFor(1), ["ls /"]);
    assert.notEqual(other.code, 0);
    assert.match(other.stderr, /Permission denied/);
  },
);

test(
  "the daemon log and audit log never contain a password",
  { skip: missing("sftp", "ssh") },
  async (t) => {
    const { l, d, configFor } = await setUp(t);
    const ok = await sftp(configFor(0), ["ls /"]);
    assert.equal(ok.code, 0, ok.stderr);
    const refused = await sftp(configFor(0, `${randomUUID()}.${randomUUID()}`), ["ls /"]);
    assert.notEqual(refused.code, 0);
    d.child.kill("SIGTERM");
    assert.equal(await d.exited, 0);
    const audit = fs.readFileSync(path.join(l.state, "audit.log"), "utf8");
    assert.match(audit, /"action":"relay"[^\n]*"outcome":"ok"/);
    assert.match(audit, /"action":"relay"[^\n]*"outcome":"refused"/);
    for (const text of [audit, d.stderr(), ok.stderr, refused.stderr]) {
      assert.ok(!text.includes(password));
      assert.ok(!text.includes(password.slice(0, 12)));
    }
  },
);

test(
  "stock sftp without the access key, or signed in as another record than the line named, gets nowhere",
  { skip: missing("sftp", "ssh") },
  async (t) => {
    const { l, d, target, clients, configFor, accessId, revision } = await setUp(t);
    // A second record of the same instance, for the same target.
    const other = { accessId: randomUUID(), revision: randomUUID() };
    await clients[0].putPassword(
      {
        ...other,
        host: target.host,
        port: target.port,
        username: "deploy",
        hostKey: target.hostKey,
      },
      password,
    );
    const wrongKey = randomBytes(32).toString("base64url");
    for (const config of [
      configFor(0, undefined, { lineLogin: "", key: "" }),
      configFor(0, undefined, { key: wrongKey }),
    ]) {
      const result = await sftp(config, ["ls /"]);
      assert.notEqual(result.code, 0);
      assert.doesNotMatch(result.stdout, /Connected/);
    }
    // A line for the first record, then ssh signs in as the second one.
    const swapped = await sftp(
      configFor(0, `${other.accessId}.${other.revision}`, {
        lineLogin: `${accessId}.${revision}`,
      }),
      ["ls /"],
    );
    assert.notEqual(swapped.code, 0);
    assert.match(swapped.stderr, /Permission denied/);
    assert.equal(target.authAttempts(), 0);
    d.child.kill("SIGTERM");
    await d.exited;
    const audit = fs.readFileSync(path.join(l.state, "audit.log"), "utf8");
    assert.match(audit, /"action":"access-denied".*"kind":"relay"/);
    for (const text of [audit, d.stderr()]) {
      assert.equal(text.includes(l.accessKey), false);
      assert.equal(text.includes(wrongKey), false);
    }
  },
);
