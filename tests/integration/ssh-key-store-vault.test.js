// Creating, importing, deleting and downloading managed SSH keys in vault mode, against
// the real vault daemon (unprivileged, temporary folders): no private key reaches the
// data directory, and the vault holds exactly the keys the catalog names.
import { after, before, test } from "node:test";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import ssh2 from "ssh2";
import { createKeyBackend } from "../../server/features/ssh/key-backend.js";
import { WireReader } from "../../server/features/ssh/ssh-agent-protocol.js";
import { publicKeyBlob } from "../../server/features/ssh/ssh-agent-keys.js";
import { SshAccessStore } from "../../server/features/ssh/ssh-access-store.js";
import { SshCatalog } from "../../server/features/ssh/ssh-catalog.js";
import { accessForSocket } from "../../server/features/ssh/vault-access.js";
import { VaultClient } from "../../server/features/ssh/vault-client.js";
import { serverMessages } from "../../server/lib/i18n/de.js";
import { sshManagementFixture } from "../helpers/ssh-management.js";
import { createVaultDaemonFixture } from "../helpers/vault-daemon-fixture.js";

const vault = createVaultDaemonFixture();
let daemon;
let socket;
let layout;
before(async () => {
  layout = vault.layout([{ instanceId: "a" }]);
  daemon = vault.start(layout);
  await daemon.ready;
  socket = layout.entries[0].socket;
});
after(() => vault.cleanup());

function fixture(t) {
  const root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "ap-ksv-")));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const dataDir = path.join(root, "data");
  fs.mkdirSync(dataDir, { mode: 0o700 });
  const keyBackend = createKeyBackend({
    dataDir,
    enrollment: { instanceId: "a", socket },
  });
  const catalog = new SshCatalog({ dataDir });
  catalog.migrate();
  const store = new SshAccessStore({ dataDir, catalog, keyBackend });
  return { root, dataDir, catalog, store, keys: store.keyStore, keyBackend };
}

/** A key pair outside the data directory, as a user would import it. */
function keyFile(root, name, passphrase = "") {
  const file = path.join(root, name);
  execFileSync("ssh-keygen", ["-q", "-t", "ed25519", "-N", passphrase, "-f", file]);
  return {
    privateKey: fs.readFileSync(file, "utf8"),
    publicKey: fs
      .readFileSync(`${file}.pub`, "utf8")
      .trim()
      .split(" ")
      .slice(0, 2)
      .join(" "),
  };
}

const vaultBlobs = async () =>
  new VaultClient({ socket, access: accessForSocket(socket) }).identities();
const inVault = async (publicKey) =>
  (await vaultBlobs()).some((blob) => blob.equals(publicKeyBlob(publicKey)));

function filesUnder(directory) {
  return fs.readdirSync(directory, { withFileTypes: true }).flatMap((entry) => {
    const file = path.join(directory, entry.name);
    return entry.isDirectory() ? filesUnder(file) : [file];
  });
}

const privateFiles = (dataDir) =>
  filesUnder(dataDir).filter((file) =>
    fs.readFileSync(file, "utf8").includes("PRIVATE KEY"),
  );

async function assertSigns(backend, key) {
  const data = Buffer.from(`sign as ${key.id}`);
  const reply = new WireReader(await backend.sign(key, data, 0));
  assert.equal(reply.text(), "ssh-ed25519");
  assert.equal(ssh2.utils.parseKey(key.publicKey).verify(data, reply.string()), true);
}

test("a generated key leaves no private file anywhere under the data directory", async (t) => {
  const f = fixture(t);
  const key = await f.keys.create({ name: "Generated" });
  t.after(() => f.keyBackend.remove(key));
  assert.deepEqual(privateFiles(f.dataDir), []);
  const folder = path.join(f.dataDir, "ssh", "identities", key.id);
  assert.deepEqual(fs.readdirSync(folder), [".catalog-owned", "identity.pub"]);
  assert.equal(fs.statSync(path.join(folder, "identity.pub")).mode & 0o777, 0o600);
  assert.equal(
    fs.readFileSync(path.join(folder, "identity.pub"), "utf8"),
    `${key.publicKey}\n`,
  );
  assert.match(key.fingerprint, /^SHA256:/);
  assert.equal(await inVault(key.publicKey), true);
  await assertSigns(f.keyBackend, key);
});

test("an imported key is signable and its staging folder holds no private file", async (t) => {
  const f = fixture(t);
  const source = keyFile(f.root, "import");
  const prepared = await f.keys.prepare({
    name: "Imported",
    privateKey: source.privateKey.replace(/\n/g, "\r\n").trimEnd(),
  });
  assert.equal(prepared.publicKey, source.publicKey);
  assert.deepEqual(fs.readdirSync(path.join(f.dataDir, "ssh", "staging", prepared.id)), [
    ".catalog-owned",
    "identity.pub",
  ]);
  assert.deepEqual(privateFiles(f.dataDir), []);
  const key = await f.keys.publish(prepared);
  await prepared.cleanup();
  t.after(() => f.keyBackend.remove(key));
  assert.deepEqual(privateFiles(f.dataDir), []);
  assert.equal(await inVault(source.publicKey), true);
  await assertSigns(f.keyBackend, key);
});

test("an abandoned preparation removes the key from the vault", async (t) => {
  const f = fixture(t);
  const generated = await f.keys.prepare({ name: "Abandoned" });
  assert.equal(await inVault(generated.publicKey), true);
  await generated.cleanup();
  assert.equal(await inVault(generated.publicKey), false);
  const source = keyFile(f.root, "abandoned");
  const imported = await f.keys.prepare({
    name: "Imported",
    privateKey: source.privateKey,
  });
  assert.equal(await inVault(source.publicKey), true);
  await imported.cleanup();
  assert.equal(await inVault(source.publicKey), false);
  assert.deepEqual(fs.readdirSync(path.join(f.dataDir, "ssh", "staging")), []);
});

test("removing a key removes it from the vault", async (t) => {
  const f = fixture(t);
  const key = await f.keys.create({ name: "Removed" });
  assert.equal(await inVault(key.publicKey), true);
  await f.keys.remove(key.id);
  assert.equal(await inVault(key.publicKey), false);
  assert.equal(fs.existsSync(path.join(f.dataDir, "ssh", "identities", key.id)), false);
  assert.deepEqual(f.keys.list(), []);
});

test("a vault key another catalog key still names stays in the vault", async (t) => {
  const f = fixture(t);
  const source = keyFile(f.root, "shared");
  const first = await f.keys.create({ name: "First", privateKey: source.privateKey });
  const second = await f.keys.create({ name: "Second", privateKey: source.privateKey });
  t.after(() => f.keyBackend.remove(second));
  await f.keys.remove(first.id);
  assert.equal(await inVault(source.publicKey), true);
  await assertSigns(f.keyBackend, second);
});

test("download answers 409 SSH_KEY_IN_VAULT", async (t) => {
  const f = fixture(t);
  const key = await f.keys.create({ name: "Download" });
  t.after(() => f.keyBackend.remove(key));
  assert.throws(() => f.keys.openPrivate(key.id), {
    status: 409,
    code: "SSH_KEY_IN_VAULT",
    message: serverMessages.ssh.keyInVault,
  });
});

test("an encrypted key fails as unusable and leaves nothing in the vault or on disk", async (t) => {
  const f = fixture(t);
  const before = (await vaultBlobs()).length;
  const source = keyFile(f.root, "encrypted", "secret passphrase");
  await assert.rejects(
    f.keys.prepare({ name: "Encrypted", privateKey: source.privateKey }),
    { status: 400, message: serverMessages.ssh.keyPreparationFailed },
  );
  assert.equal((await vaultBlobs()).length, before);
  assert.equal(await inVault(source.publicKey), false);
  assert.deepEqual(fs.readdirSync(path.join(f.dataDir, "ssh", "staging")), []);
  assert.deepEqual(privateFiles(f.dataDir), []);
});

test("importing a key the vault already holds and abandoning it keeps the key signable", async (t) => {
  const f = fixture(t);
  const source = keyFile(f.root, "existing");
  const existing = await f.keys.create({
    name: "Existing",
    privateKey: source.privateKey,
  });
  t.after(() => f.keyBackend.remove(existing));
  const again = await f.keys.prepare({ name: "Again", privateKey: source.privateKey });
  assert.equal(again.publicKey, existing.publicKey);
  await again.cleanup();
  assert.equal(await inVault(source.publicKey), true);
  await assertSigns(f.keyBackend, existing);
});

test("a stopped vault fails key creation as unreachable and keeps removal consistent", async (t) => {
  const f = fixture(t);
  const key = await f.keys.create({ name: "Orphaned" });
  daemon.child.kill("SIGTERM");
  await daemon.exited;
  const warnings = [];
  t.mock.method(console, "warn", (line) => warnings.push(line));
  try {
    await assert.rejects(f.keys.create({ name: "Unreachable" }), {
      status: 503,
      code: "SSH_VAULT_UNREACHABLE",
      message: serverMessages.ssh.vaultUnreachable,
    });
    const source = keyFile(f.root, "offline");
    await assert.rejects(
      f.keys.create({ name: "Offline", privateKey: source.privateKey }),
      {
        status: 503,
        code: "SSH_VAULT_UNREACHABLE",
      },
    );
    assert.deepEqual(fs.readdirSync(path.join(f.dataDir, "ssh", "staging")), []);
    await f.keys.remove(key.id);
    assert.deepEqual(f.keys.list(), []);
    assert.equal(warnings.length, 1);
    assert.match(warnings[0], new RegExp(key.id));
  } finally {
    t.mock.restoreAll();
    daemon = vault.start(layout);
    await daemon.ready;
  }
  // The orphan is harmless; remove it so later tests see a clean vault.
  await f.keyBackend.remove(key);
});

test("a session's generate and import use the vault; a repeated import reuses the key", async (t) => {
  const f = await sshManagementFixture(t);
  const keyBackend = createKeyBackend({
    dataDir: f.dataDir,
    enrollment: { instanceId: "a", socket },
  });
  f.management.store.keyBackend = keyBackend;
  f.management.store.keyStore.keyBackend = keyBackend;
  const one = await f.session("one");
  const generated = await one.call("ssh_generate_key", { name: "Gen", requestId: "gen" });
  t.after(() => keyBackend.remove(generated));
  assert.equal(await inVault(generated.publicKey), true);
  const source = keyFile(f.home, "existing");
  const input = { name: "Imported", sourcePath: path.join(f.home, "existing") };
  const imported = await one.call("ssh_import_key", { ...input, requestId: "one" });
  t.after(() => keyBackend.remove(imported));
  assert.equal(imported.publicKey, source.publicKey);
  const again = await one.call("ssh_import_key", { ...input, requestId: "two" });
  assert.equal(again.id, imported.id);
  assert.equal(again.reused, true);
  assert.equal(await inVault(source.publicKey), true);
  await assertSigns(keyBackend, imported);
  assert.deepEqual(privateFiles(f.dataDir), []);
});

test("a session's key generation names a stopped vault instead of an unusable key", async (t) => {
  const f = await sshManagementFixture(t);
  const down = async () => {
    throw Object.assign(new Error("down"), { code: "SSH_VAULT_UNREACHABLE" });
  };
  f.management.store.keyStore.keyBackend = { mode: "vault", generate: down, has: down };
  const one = await f.session("one");
  await assert.rejects(one.call("ssh_generate_key", { name: "Gen", requestId: "gen" }), {
    code: "SSH_VAULT_UNREACHABLE",
  });
});

test("a session's key generation names a vault that refuses the access key", async (t) => {
  const f = await sshManagementFixture(t);
  const refused = async () => {
    throw Object.assign(new Error("refused"), { code: "SSH_VAULT_ACCESS_DENIED" });
  };
  f.management.store.keyStore.keyBackend = {
    mode: "vault",
    generate: refused,
    has: refused,
  };
  const one = await f.session("one");
  await assert.rejects(one.call("ssh_generate_key", { name: "Gen", requestId: "gen" }), {
    code: "SSH_VAULT_ACCESS_DENIED",
  });
});
