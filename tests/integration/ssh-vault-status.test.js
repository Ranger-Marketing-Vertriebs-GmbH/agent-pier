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
      // A test server is no installed service: the owner restarts it.
      setupAndRestartCommand: null,
      exportCommand: "string",
      keysNeedingAttention: 0,
      keysInVault: 0,
      passwordsNeedingAttention: 0,
      passwordsInVault: false,
      sftpPasswordsInVault: 0,
      tokensInVault: 0,
      tokensNeedingAttention: 0,
      tokensLeftAsFiles: 0,
      tokensFileReason: null,
      mailPasswordsInVault: 0,
      vaultProtocol: null,
      accessKeyUnknown: false,
      accessKeyRefused: false,
      accessKeyUnusable: null,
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

// Provider keys in the vault status's token counts (vault-token-wiring.js): a key in the
// vault counts as a token in it; a key on plain HTTP stays a file that no restart moves,
// so it is not "left as files"; a vendor key (Anthropic on Claude) is never counted.
test("provider keys count in the vault, plain-HTTP and vendor keys never as files", async (t) => {
  const { default: fs } = await import("node:fs");
  const { default: os } = await import("node:os");
  const { default: path } = await import("node:path");
  const { createVaultBackend } =
    await import("../../server/features/ssh/key-backend-vault.js");
  const { wireSshVault } = await import("../../server/features/ssh/vault-status.js");
  const { wireVaultTokens } =
    await import("../../server/application/vault-token-wiring.js");
  const { AccountStore } =
    await import("../../server/features/accounts/account-store.js");
  const { ProviderConnections } =
    await import("../../server/features/providers/provider-connections.js");
  const { TicketStore } = await import("../../server/features/tickets/ticket-store.js");
  const { createVaultDaemonFixture } = await import("../helpers/vault-daemon-fixture.js");
  const { startTokenVault } = await import("../helpers/vault-token-backend-fixture.js");
  const { startDestination } = await import("../helpers/vault-forwarder-fixture.js");
  const vault = createVaultDaemonFixture();
  t.after(() => vault.cleanup());
  const v = await startTokenVault(t, vault);
  const destination = await startDestination(t);
  const root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "ap-svt-")));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const dataDir = path.join(root, "data");
  fs.mkdirSync(dataDir, { mode: 0o700 });
  const connections = new ProviderConnections({ dataDir });
  const router = connections.create({
    providerId: "openrouter",
    name: "OR",
    apiKey: "sk-or-fixture-status-1",
  });
  const plain = connections.create({
    providerId: "endpoint",
    name: "GPU",
    apiKey: "sk-gpu-fixture-status-1",
    endpoint: {
      preset: "custom",
      openaiBaseUrl: "http://127.0.0.1:11434/v1",
      anthropicBaseUrl: null,
      protocols: { messages: false, responses: false, chatCompletions: true },
      authHeader: null,
      models: [
        {
          modelId: "qwen3",
          label: "qwen3",
          contextTokens: 32768,
          outputTokens: null,
          source: "detected",
          contextEdited: false,
        },
      ],
      lastTest: null,
    },
  });
  const accounts = new AccountStore({
    dataDir,
    home: dataDir,
    providerConnections: connections,
  });
  const vendor = accounts.create({
    name: "k",
    tool: "claude",
    apiKey: "sk-ant-fixture-status-1",
  });
  const keyBackend = Object.assign(createVaultBackend({ socket: v.agentSocket }), {
    enrollment: { socket: v.agentSocket, passwordlessSudo: false },
  });
  const log = { warn() {}, info() {}, error() {} };
  const services = {
    config: { dataDir },
    live: { invalidate() {} },
    providerConnections: connections,
    accounts,
  };
  services.sshVault = await wireSshVault(
    { dataDir },
    { store: { keyBackend, keyStore: { raw: () => [] } } },
    () => services.live,
    { log },
  );
  services.ticketStore = new TicketStore({
    dataDir,
    tokens: services.sshVault.tokenBackend,
  });
  await wireVaultTokens(services, { log, originFor: () => destination.origin });
  const value = await services.sshVault.read();
  assert.equal(value.mode, "vault");
  assert.deepEqual(
    {
      inVault: value.tokensInVault,
      needingAttention: value.tokensNeedingAttention,
      leftAsFiles: value.tokensLeftAsFiles,
      reason: value.tokensFileReason,
    },
    { inVault: 1, needingAttention: 0, leftAsFiles: 0, reason: null },
  );
  // The records say the same: the plain-HTTP key is a file with its reason, the vendor
  // key has no line.
  assert.equal(connections.get(router.id).keyStorage, "vault");
  assert.equal(connections.get(plain.id).keyStorage, "file");
  assert.equal(connections.get(plain.id).keyFileReason, "plain-http");
  assert.equal(accounts.get(vendor.id).keyStorage, null);
});

// A real protocol-10 daemon whose enrollment lacks this installation's digest, or holds
// another key's: the status names each state and signals the topic; neither falls back.
async function vaultStatusOf(t, entry) {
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
  const layout = vault.layout([{ instanceId: "a", ...entry }]);
  const daemon = vault.start(layout);
  t.after(async () => {
    if (daemon.child.exitCode === null) daemon.child.kill("SIGTERM");
    await daemon.exited;
  });
  await daemon.ready;
  const root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "ap-svk-")));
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
  return { status, keyBackend, invalidated };
}

test("a vault without this installation's digest asks for install, not an update", async (t) => {
  const { status, keyBackend, invalidated } = await vaultStatusOf(t, {
    accessDigest: null,
  });
  const value = await status.read();
  assert.deepEqual(
    [value.mode, value.reachable, value.updateNeeded, value.accessKeyUnknown],
    ["vault", true, false, true],
  );
  assert.equal(value.accessKeyRefused, false);
  assert.ok(invalidated.includes("ssh.vault"));
  // No fallback: a key operation is refused, not served from a file.
  await assert.rejects(keyBackend.generate(), { code: "SSH_VAULT_ACCESS_DENIED" });
});

test("a vault that holds another key's digest says the key is refused", async (t) => {
  const { randomBytes } = await import("node:crypto");
  const { accessDigest } = await import("../../server/features/ssh/vault-access-wire.js");
  const { status, keyBackend, invalidated } = await vaultStatusOf(t, {
    accessDigest: accessDigest(randomBytes(32).toString("base64url")),
  });
  invalidated.length = 0;
  await assert.rejects(keyBackend.generate(), { code: "SSH_VAULT_ACCESS_DENIED" });
  assert.ok(invalidated.includes("ssh.vault"), "the refusal is pushed");
  const value = await status.read();
  assert.deepEqual(
    [value.updateNeeded, value.accessKeyUnknown, value.accessKeyRefused],
    [false, false, true],
  );
});
