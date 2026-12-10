// Stock OpenSSH sftp and scp from a session's generated ssh_config reach an SFTP access
// whose password the vault holds: the relay block's ProxyCommand runs the helper with
// the server's node, which goes through the server's relay door (ssh-relay-door.js) with
// the session's capability file; ssh signs in with `<accessId>.<revision>` and pins the
// relay's host key.
// The real vault daemon runs unprivileged in temporary folders; the target is the ssh2
// SFTP server of the tests (no unprivileged sshd checks a password).
import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { createHash, randomBytes, randomUUID } from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test, { after } from "node:test";
import { relayHosts } from "../../server/features/ssh/ssh-agent-policy.js";
import {
  relayProxyScript,
  sessionAliases,
  writeSessionFiles,
} from "../../server/features/ssh/ssh-session-config.js";
import { accessForSocket } from "../../server/features/ssh/vault-access.js";
import { VaultClient } from "../../server/features/ssh/vault-client.js";
import { sshRelayDoorSocket } from "../../server/features/ssh/ssh-management-client.js";
import { sshManagementFixture } from "../helpers/ssh-management.js";
import { createVaultDaemonFixture } from "../helpers/vault-daemon-fixture.js";
import { startSftpServer } from "../helpers/sftp-server.js";

const { layout, start, cleanup } = createVaultDaemonFixture();
// Folders with a space, a quote and a percent sign, as a data folder may have.
const root = fs.mkdtempSync(path.join(os.tmpdir(), "ap relay 'q' %d "));
after(() => {
  cleanup();
  fs.rmSync(root, { recursive: true, force: true });
});

const password = `pw "with" %s, \\ spaces and ü ${randomUUID()}`;

// The system's OpenSSH binaries, never a wrapper on PATH (an AgentPier session puts its
// own ssh, sftp and scp first).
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

function run(file, args, { input } = {}) {
  return new Promise((resolve) => {
    const child = execFile(
      file,
      args,
      { timeout: 30_000, encoding: "utf8", env: { HOME: root, PATH: "/usr/bin:/bin" } },
      (error, stdout, stderr) =>
        resolve({
          code: error ? (typeof error.code === "number" ? error.code : -1) : 0,
          stdout,
          stderr,
        }),
    );
    // A child that ends without reading its input (`ssh -V`) may be gone before this
    // write: the EPIPE is not the test's failure, the exit code tells the outcome.
    child.stdin.on("error", () => {});
    if (input === undefined) child.stdin.end();
    else child.stdin.end(input);
  });
}

async function scpMode() {
  const { stderr } = await run(bin("ssh"), ["-V"]);
  const [, major] = /OpenSSH_(\d+)/.exec(stderr) ?? [];
  // Before OpenSSH 9.0 scp speaks the legacy protocol unless told -s.
  return Number(major) < 9 ? ["-s"] : [];
}

const sha256 = (file) => createHash("sha256").update(fs.readFileSync(file)).digest("hex");

// One daemon, one ssh2 SFTP target, one password record, the server's door, and a
// session folder whose config has a block for that access only.
async function setUp(t, { proxy } = {}) {
  const l = layout([{ instanceId: "a" }]);
  const d = start(l);
  t.after(async () => {
    if (d.child.exitCode === null) d.child.kill("SIGTERM");
    await d.exited;
  });
  await d.ready;
  const target = await startSftpServer({ users: { deploy: { password } } });
  t.after(() => target.close());
  // The access row the door checks, its password put into the vault under its revision.
  const f = await sshManagementFixture(t);
  const one = await f.session("one");
  const { store, grants } = f.management;
  const access = await store.create({
    name: "Webspace",
    host: target.host,
    port: target.port,
    username: "deploy",
    hostKey: target.hostKey,
    type: "sftp",
    auth: "password",
    password: randomUUID(),
  });
  const { id: accessId, credentialRevision: revision } = store.row(access.id);
  const client = new VaultClient({
    socket: l.entries[0].socket,
    access: accessForSocket(l.entries[0].socket),
  });
  await client.putPassword(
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
  const info = await client.versionInfo();
  const relay = { socket: info.relaySocket, hostKey: info.relayHostKey };
  store.passwordBackend = { mode: "vault", relay, location: () => "vault" };
  await grants.set(one.record, [accessId]);
  const row = store.get(accessId);
  const hosts = relayHosts([row], [accessId], {
    logins: new Map([[accessId, `${accessId}.${revision}`]]),
    relay,
    door: { socket: sshRelayDoorSocket(f.dataDir), capabilityFile: one.credentialFile },
  });
  const folder = path.join(fs.mkdtempSync(path.join(root, "agents ")), "session");
  const { skipped } = writeSessionFiles(folder, {
    hosts,
    aliases: sessionAliases(hosts),
    socketPath: path.join(folder, "agent.sock"),
    binaries: {},
    ...(proxy ? { proxy } : {}),
  });
  assert.deepEqual(skipped, []);
  const revoke = () => grants.set(one.record, []);
  return {
    l,
    target,
    client,
    config: path.join(folder, "ssh_config"),
    folder,
    revoke,
  };
}

const sftp = (config, commands, options = []) =>
  run(bin("sftp"), ["-F", config, "-S", bin("ssh"), ...options, "-b", "-", "webspace"], {
    input: `${commands.join("\n")}\n`,
  });

test(
  "stock sftp through a session's config reaches a vault password access",
  { skip: missing("sftp", "ssh") },
  async (t) => {
    const { l, target, config } = await setUp(t);
    const local = path.join(l.dir, "data.bin");
    fs.writeFileSync(local, randomBytes(1024 * 1024));
    const back = path.join(l.dir, "back.bin");
    const result = await sftp(config, [
      `put "${local}" /up.bin`,
      `get /up.bin "${back}"`,
    ]);
    assert.equal(result.code, 0, result.stderr);
    assert.equal(sha256(path.join(target.root, "up.bin")), sha256(local));
    assert.equal(sha256(back), sha256(local));
    // LogLevel ERROR keeps OpenSSH 10.1+ from warning about the relay's key exchange.
    assert.doesNotMatch(result.stderr, /post-quantum|WARNING/);
  },
);

test(
  "stock scp through a session's config copies both ways",
  { skip: missing("scp", "ssh") },
  async (t) => {
    const { l, target, config } = await setUp(t);
    const local = path.join(l.dir, "scp.bin");
    fs.writeFileSync(local, randomBytes(256 * 1024));
    const mode = await scpMode();
    const scp = (...args) =>
      run(bin("scp"), ["-F", config, "-S", bin("ssh"), ...mode, ...args]);
    const up = await scp(local, "webspace:/scp.bin");
    assert.equal(up.code, 0, up.stderr);
    assert.equal(sha256(path.join(target.root, "scp.bin")), sha256(local));
    const down = path.join(l.dir, "scp-back.bin");
    const got = await scp("webspace:/scp.bin", down);
    assert.equal(got.code, 0, got.stderr);
    assert.equal(sha256(down), sha256(local));
    assert.doesNotMatch(up.stderr + got.stderr, /post-quantum|WARNING/);
  },
);

test(
  "the relay block works from a helper path with spaces, quotes and percent signs",
  { skip: missing("sftp", "ssh") },
  async (t) => {
    const odd = path.join(fs.mkdtempSync(path.join(root, "helper ")), `it's "50%" %h`);
    fs.mkdirSync(odd);
    const script = path.join(odd, "proxy %p.js");
    fs.copyFileSync(relayProxyScript, script);
    const { config } = await setUp(t, { proxy: { node: process.execPath, script } });
    const result = await sftp(config, ["ls /"]);
    assert.equal(result.code, 0, result.stderr);
  },
);

test(
  "a session config included from the user's config reaches the access",
  { skip: missing("sftp", "ssh") },
  async (t) => {
    const { config, folder } = await setUp(t);
    // As the ~/.ssh/config dispatcher does (ssh-user-config.js): Include under a Match.
    const user = path.join(folder, "user_config");
    fs.writeFileSync(
      user,
      `Match exec "true"\n  Include "${config.replaceAll("%", "%%")}"\nHost *\n  User someone\n`,
    );
    const result = await sftp(user, ["ls /"]);
    assert.equal(result.code, 0, result.stderr);
  },
);

test(
  "a shell over the relay alias is refused with the SFTP-only line",
  { skip: missing("ssh") },
  async (t) => {
    const { config } = await setUp(t);
    const result = await run(bin("ssh"), ["-F", config, "webspace", "true"]);
    assert.notEqual(result.code, 0);
    assert.match(result.stderr, /carries SFTP only: use sftp, or scp -s/);
  },
);

test(
  "the door refuses a session whose assignment was revoked",
  { skip: missing("sftp", "ssh") },
  async (t) => {
    const { config, revoke } = await setUp(t);
    assert.equal((await sftp(config, ["ls /"])).code, 0);
    await revoke();
    const result = await sftp(config, ["ls /"]);
    assert.notEqual(result.code, 0);
  },
);

test(
  "a session admitted for one access that signs in as another is refused by the relay",
  { skip: missing("sftp", "ssh") },
  async (t) => {
    const { target, client, config } = await setUp(t);
    // Another access's password in the same vault, for the same target; the session
    // knows its id and revision but is not assigned to it.
    const other = { accessId: randomUUID(), revision: randomUUID() };
    await client.putPassword(
      {
        ...other,
        host: target.host,
        port: target.port,
        username: "deploy",
        hostKey: target.hostKey,
      },
      password,
    );
    const result = await sftp(
      config,
      ["ls /"],
      ["-o", `User=${other.accessId}.${other.revision}`],
    );
    assert.notEqual(result.code, 0);
    assert.match(result.stderr, /Permission denied/);
    assert.equal(target.authAttempts(), 0);
    // The session's own login still works.
    assert.equal((await sftp(config, ["ls /"])).code, 0);
  },
);
