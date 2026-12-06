import test from "node:test";
import assert from "node:assert/strict";
import { applicationFixture } from "../helpers/application.js";
import { openLive } from "../helpers/live-socket.js";

// GET /api/ssh-vault and the live topic `ssh.vault`, in file mode (the fixture has no
// enrollment): nothing to reach, and the topic follows the key catalog.

const frameOf = (frame) => frame.topic === "ssh.vault";

test("the route answers the file-mode value for the owner only", async (t) => {
  const f = await applicationFixture(t);
  assert.equal((await fetch(f.url + "/api/ssh-vault")).status, 401);
  const answer = await f.request("/api/ssh-vault");
  assert.equal(answer.status, 200);
  const value = await answer.json();
  assert.deepEqual(
    {
      ...value,
      setupCommand: typeof value.setupCommand,
      exportCommand: typeof value.exportCommand,
    },
    {
      mode: "file",
      reachable: true,
      updateNeeded: false,
      passwordlessSudo: false,
      setupCommand: "string",
      exportCommand: "string",
      keysNeedingAttention: 0,
      passwordsNeedingAttention: 0,
      passwordsInVault: false,
      tokensInVault: 0,
      tokensNeedingAttention: 0,
      tokensLeftAsFiles: 0,
      tokensFileReason: null,
    },
  );
});

test("the topic is owner only, serves the route's value and follows catalog writes", async (t) => {
  const f = await applicationFixture(t);
  assert.ok(f.application.live.topics.has("ssh.vault"));
  const live = openLive(f);
  await live.next((frame) => frame.type === "hello");
  live.send({ op: "sub", topic: "ssh.vault" });
  const first = await live.next(frameOf, 5000);
  assert.equal(first.type, "snapshot");
  assert.deepEqual(first.data, await (await f.request("/api/ssh-vault")).json());
  // A key written to the catalog invalidates the topic; the value did not change, so
  // the digest holds the revision and nothing is pushed.
  let invalidated = 0;
  const hub = f.application.live;
  const original = hub.invalidate.bind(hub);
  hub.invalidate = (...args) => {
    if (args[0] === "ssh.vault") invalidated += 1;
    return original(...args);
  };
  const created = await f.request("/api/ssh-keys", {
    method: "POST",
    body: { name: "Vault status key" },
  });
  assert.equal(created.status, 201);
  assert.ok(invalidated > 0);
  await assert.rejects(
    live.next((frame) => frameOf(frame) && frame.type !== "same", 500),
  );
  live.ws.close();
});

test("a restricted user does not reach the topic", async (t) => {
  const f = await applicationFixture(t);
  const { liveGate } = await import("../../server/application/live-wiring.js");
  assert.equal(liveGate({ role: "user" }, "ssh.vault"), false);
  assert.equal(liveGate({ role: "owner" }, "ssh.vault"), true);
  assert.equal(f.application.live.resolve({ role: "user" }, "ssh.vault"), null);
});

test("the topic is signalled after a password moved", async (t) => {
  const { default: fs } = await import("node:fs");
  const { default: os } = await import("node:os");
  const { default: path } = await import("node:path");
  const { createKeyBackend } = await import("../../server/features/ssh/key-backend.js");
  const { SshAccessStore } =
    await import("../../server/features/ssh/ssh-access-store.js");
  const { SshCatalog } = await import("../../server/features/ssh/ssh-catalog.js");
  const { wireSshVault } = await import("../../server/features/ssh/vault-status.js");
  const { sshKeyPair } = await import("../helpers/sftp-server.js");
  const { createVaultDaemonFixture } = await import("../helpers/vault-daemon-fixture.js");
  const vault = createVaultDaemonFixture();
  t.after(() => vault.cleanup());
  const layout = vault.layout([{ instanceId: "a" }]);
  await vault.start(layout).ready;
  const root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "ap-svt-")));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const dataDir = path.join(root, "data");
  fs.mkdirSync(dataDir, { mode: 0o700 });
  const fileCatalog = new SshCatalog({ dataDir });
  fileCatalog.migrate();
  await new SshAccessStore({ dataDir, catalog: fileCatalog }).create({
    name: "Site",
    host: "sftp.example.test",
    port: 22,
    username: "deploy",
    hostKey: sshKeyPair().public.split(/\s+/).slice(0, 2).join(" "),
    type: "sftp",
    auth: "password",
    password: "pw-secret",
  });
  const catalog = new SshCatalog({ dataDir });
  catalog.migrate();
  const keyBackend = createKeyBackend({
    dataDir,
    enrollment: { instanceId: "a", socket: layout.entries[0].socket },
  });
  const store = new SshAccessStore({ dataDir, catalog, keyBackend });
  const invalidated = [];
  const status = await wireSshVault(
    { dataDir },
    { store },
    () => ({ invalidate: (topic) => invalidated.push(topic) }),
    { log: { warn() {} } },
  );
  assert.deepEqual(fs.readdirSync(path.join(dataDir, "ssh", "passwords")), []);
  assert.ok(invalidated.includes("ssh.vault"));
  // The move changes the marks of the access list's problems as well.
  assert.ok(invalidated.includes("connections.problems"));
  const value = await status.read();
  assert.equal(value.mode, "vault");
  assert.equal(value.passwordsNeedingAttention, 0);
});

test("a password operation against a stopped vault flips the status and signals the topic", async (t) => {
  const { default: fs } = await import("node:fs");
  const { default: os } = await import("node:os");
  const { default: path } = await import("node:path");
  const { createKeyBackend } = await import("../../server/features/ssh/key-backend.js");
  const { SshAccessStore } =
    await import("../../server/features/ssh/ssh-access-store.js");
  const { SshCatalog } = await import("../../server/features/ssh/ssh-catalog.js");
  const { wireSshVault } = await import("../../server/features/ssh/vault-status.js");
  const { createVaultDaemonFixture } = await import("../helpers/vault-daemon-fixture.js");
  const vault = createVaultDaemonFixture();
  t.after(() => vault.cleanup());
  const layout = vault.layout([{ instanceId: "a" }]);
  const daemon = vault.start(layout);
  t.after(async () => {
    if (daemon.child.exitCode === null) daemon.child.kill("SIGTERM");
    await daemon.exited;
  });
  await daemon.ready;
  const root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "ap-svt-")));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const dataDir = path.join(root, "data");
  fs.mkdirSync(dataDir, { mode: 0o700 });
  const catalog = new SshCatalog({ dataDir });
  catalog.migrate();
  const keyBackend = createKeyBackend({
    dataDir,
    enrollment: { instanceId: "a", socket: layout.entries[0].socket },
  });
  const store = new SshAccessStore({ dataDir, catalog, keyBackend });
  const invalidated = [];
  const status = await wireSshVault(
    { dataDir },
    { store },
    () => ({ invalidate: (topic) => invalidated.push(topic) }),
    { log: { warn() {}, info() {} } },
  );
  assert.equal((await status.read()).reachable, true);
  invalidated.length = 0;
  daemon.child.kill("SIGTERM");
  await daemon.exited;
  // Only the password backend asks the vault; no key operation and no status read.
  await assert.rejects(store.passwordBackend.probe(), { code: "SSH_VAULT_UNREACHABLE" });
  assert.deepEqual(invalidated, ["ssh.vault"]);
  // A relay that went changes where passwords are, and so the access list's marks.
  invalidated.length = 0;
  store.passwordBackend.onRelayChange(null);
  assert.deepEqual(invalidated.toSorted(), ["connections.problems", "ssh.vault"]);
});
