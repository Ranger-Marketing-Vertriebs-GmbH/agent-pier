// Moving the key files of an installation that was enrolled later into the vault, at
// the next server start, against the real vault daemon (unprivileged, temporary
// folders). Interruptions are prepared by hand: the vault already holds a key, a row is
// already marked, a file is already gone.
import { after, before, test } from "node:test";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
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
import { moveKeysToVault } from "../../server/features/ssh/vault-move.js";
import { createVaultDaemonFixture } from "../helpers/vault-daemon-fixture.js";

const vault = createVaultDaemonFixture();
let socket;
let keyRoot;
before(async () => {
  const layout = vault.layout([{ instanceId: "a" }]);
  await vault.start(layout).ready;
  socket = layout.entries[0].socket;
  keyRoot = path.join(layout.state, "501", "a");
});

// The vault's own file of a key (vault/key-files.mjs: named by its public blob).
const vaultFile = (publicKey) =>
  path.join(
    keyRoot,
    `${createHash("sha256").update(publicKeyBlob(publicKey)).digest("hex")}.key`,
  );
after(() => vault.cleanup());

const quiet = { warn: () => {} };

/** An installation in file mode; `enroll()` gives the same data in vault mode. */
function fixture(t, { catalog: withCatalog = true } = {}) {
  const root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "ap-vm-")));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const dataDir = path.join(root, "data");
  fs.mkdirSync(dataDir, { mode: 0o700 });
  const open = (enrollment) => {
    const keyBackend = createKeyBackend({ dataDir, enrollment });
    let catalog;
    if (withCatalog) {
      catalog = new SshCatalog({ dataDir });
      catalog.migrate();
    }
    const store = new SshAccessStore({ dataDir, catalog, keyBackend });
    return { catalog, store, keys: store.keyStore, backend: keyBackend };
  };
  const files = open(null);
  const vaultBackend = () => createKeyBackend({ dataDir, enrollment: { socket } });
  const added = new Set();
  t.after(async () => {
    for (const publicKey of added) await vaultBackend().remove({ publicKey });
  });
  return {
    root,
    dataDir,
    ssh: path.join(dataDir, "ssh"),
    files,
    enroll: () => open({ instanceId: "a", socket }),
    // Every key a test puts into the vault is removed again afterwards.
    track: (publicKey) => added.add(publicKey),
  };
}

async function createKeys(f, count) {
  const keys = [];
  for (let index = 0; index < count; index += 1) {
    const key = await f.files.keys.create({ name: `Key ${index}` });
    f.track(key.publicKey);
    keys.push(key);
  }
  return keys;
}

const identity = (f, id) => path.join(f.ssh, "identities", id, "identity");
const vaultBlobs = async () =>
  new VaultClient({ socket, access: accessForSocket(socket) }).identities();
const vaultCount = async (publicKey) =>
  (await vaultBlobs()).filter((blob) => blob.equals(publicKeyBlob(publicKey))).length;

function filesUnder(directory) {
  return fs.readdirSync(directory, { withFileTypes: true }).flatMap((entry) => {
    const file = path.join(directory, entry.name);
    return entry.isDirectory() ? filesUnder(file) : [file];
  });
}

const privateFiles = (dataDir) =>
  filesUnder(dataDir)
    .filter((file) => fs.readFileSync(file, "utf8").includes("PRIVATE KEY"))
    .sort();

async function assertSigns(backend, key) {
  const data = Buffer.from(`sign as ${key.id}`);
  const reply = new WireReader(await backend.sign(key, data, 0));
  assert.equal(reply.text(), "ssh-ed25519");
  assert.equal(ssh2.utils.parseKey(key.publicKey).verify(data, reply.string()), true);
}

function generatedKey(root, name) {
  const file = path.join(root, name);
  execFileSync("ssh-keygen", ["-q", "-t", "ed25519", "-N", "", "-f", file]);
  return {
    file,
    privateKey: fs.readFileSync(file, "utf8"),
    publicKey: fs.readFileSync(`${file}.pub`, "utf8").split(" ").slice(0, 2).join(" "),
  };
}

const row = (keys, id) => keys.raw().find((key) => key.id === id);

/** Counts committed catalog writes. */
function writes(catalog) {
  let count = 0;
  catalog.onPublished(() => (count += 1));
  return () => count;
}

test("every key file moves, signs through the vault afterwards and is gone from disk", async (t) => {
  const f = fixture(t);
  const keys = await createKeys(f, 3);
  const vaultMode = f.enroll();
  let changes = 0;
  const result = await moveKeysToVault({
    keyStore: vaultMode.keys,
    backend: vaultMode.backend,
    log: quiet,
    onChange: () => (changes += 1),
  });
  assert.deepEqual(result.moved.sort(), keys.map((key) => key.id).sort());
  assert.deepEqual(result.kept, []);
  assert.equal(changes, 1);
  assert.deepEqual(privateFiles(f.dataDir), []);
  for (const key of keys) {
    assert.equal(fs.existsSync(identity(f, key.id)), false);
    assert.equal(
      fs.readFileSync(`${identity(f, key.id)}.pub`, "utf8"),
      `${key.publicKey}\n`,
    );
    assert.equal(await vaultCount(key.publicKey), 1);
    await assertSigns(vaultMode.backend, key);
    const listed = vaultMode.keys.get(key.id);
    assert.equal(listed.preVault, true);
    assert.equal(listed.needsAttention, false);
    assert.equal(listed.storage, "vault");
  }
});

test("a second run after a successful one changes nothing", async (t) => {
  const f = fixture(t);
  const keys = await createKeys(f, 2);
  const vaultMode = f.enroll();
  await moveKeysToVault({ keyStore: vaultMode.keys, backend: vaultMode.backend });
  const before = (await vaultBlobs()).length;
  const count = writes(vaultMode.catalog);
  let changes = 0;
  const again = await moveKeysToVault({
    keyStore: vaultMode.keys,
    backend: vaultMode.backend,
    log: quiet,
    onChange: () => (changes += 1),
  });
  assert.deepEqual(again, { moved: [], kept: [] });
  assert.equal(count(), 0);
  assert.equal(changes, 0);
  assert.equal((await vaultBlobs()).length, before);
  for (const key of keys) assert.equal(vaultMode.keys.get(key.id).preVault, true);
});

test("a run killed between import and delete finishes on the next start", async (t) => {
  const f = fixture(t);
  const [imported, marked, halfDeleted] = await createKeys(f, 3);
  // Killed after the import: the vault holds the key, the row is unmarked.
  await new VaultClient({ socket, access: accessForSocket(socket) }).importKey(
    fs.readFileSync(identity(f, imported.id), "utf8"),
  );
  // Killed after the row update: the row is marked, the file is still there.
  const vaultMode = f.enroll();
  await new VaultClient({ socket, access: accessForSocket(socket) }).importKey(
    fs.readFileSync(identity(f, marked.id), "utf8"),
  );
  // Killed after deleting `identity` but before the legacy copy.
  const legacyHost = "11111111-2222-4333-8444-555555555555";
  const legacy = path.join(f.ssh, "keys", legacyHost, "identity");
  fs.mkdirSync(path.dirname(legacy), { recursive: true });
  fs.copyFileSync(identity(f, halfDeleted.id), legacy);
  await new VaultClient({ socket, access: accessForSocket(socket) }).importKey(
    fs.readFileSync(legacy, "utf8"),
  );
  fs.rmSync(identity(f, halfDeleted.id));
  await vaultMode.catalog.run(() =>
    vaultMode.keys.save(
      vaultMode.keys
        .raw()
        .map((key) =>
          key.id === marked.id
            ? { ...key, preVault: true }
            : key.id === halfDeleted.id
              ? { ...key, preVault: true, legacyHostIds: [legacyHost] }
              : key,
        ),
    ),
  );
  const result = await moveKeysToVault({
    keyStore: vaultMode.keys,
    backend: vaultMode.backend,
    log: quiet,
  });
  assert.deepEqual(result.moved.sort(), [imported.id, marked.id, halfDeleted.id].sort());
  assert.deepEqual(result.kept, []);
  assert.deepEqual(privateFiles(f.dataDir), []);
  for (const key of [imported, marked, halfDeleted]) {
    assert.equal(await vaultCount(key.publicKey), 1);
    assert.equal(vaultMode.keys.get(key.id).preVault, true);
    await assertSigns(vaultMode.backend, key);
  }
});

test("a key file that does not match its row stays and is flagged", async (t) => {
  const f = fixture(t);
  const [good, wrong] = await createKeys(f, 2);
  const other = generatedKey(f.root, "other");
  fs.writeFileSync(identity(f, wrong.id), other.privateKey, { mode: 0o600 });
  const before = (await vaultBlobs()).length;
  const vaultMode = f.enroll();
  const result = await moveKeysToVault({
    keyStore: vaultMode.keys,
    backend: vaultMode.backend,
    log: quiet,
  });
  assert.deepEqual(result, { moved: [good.id], kept: [wrong.id] });
  // Only the good key reached the vault; the other one is neither imported nor kept.
  assert.equal((await vaultBlobs()).length, before + 1);
  assert.equal(await vaultCount(other.publicKey), 0);
  assert.equal(await vaultCount(wrong.publicKey), 0);
  assert.equal(fs.readFileSync(identity(f, wrong.id), "utf8"), other.privateKey);
  assert.deepEqual(privateFiles(f.dataDir), [identity(f, wrong.id)]);
  const flagged = vaultMode.keys.get(wrong.id);
  assert.equal(flagged.needsAttention, true);
  assert.equal(flagged.preVault, false);
  assert.equal(vaultMode.keys.get(good.id).needsAttention, false);
});

test("a wrong key the vault already held stays in the vault", async (t) => {
  const f = fixture(t);
  const [wrong] = await createKeys(f, 1);
  const other = generatedKey(f.root, "held");
  f.track(other.publicKey);
  await new VaultClient({ socket, access: accessForSocket(socket) }).importKey(
    other.privateKey,
  );
  fs.writeFileSync(identity(f, wrong.id), other.privateKey, { mode: 0o600 });
  const vaultMode = f.enroll();
  const result = await moveKeysToVault({
    keyStore: vaultMode.keys,
    backend: vaultMode.backend,
    log: quiet,
  });
  assert.deepEqual(result, { moved: [], kept: [wrong.id] });
  assert.equal(await vaultCount(other.publicKey), 1);
  assert.equal(fs.existsSync(identity(f, wrong.id)), true);
});

// The vault answering with another key than the file's is checked after the import:
// the file stays, and the key the run added leaves the vault unless a row names it.
test("a vault answer that differs from the row keeps the file and undoes the import", async (t) => {
  const f = fixture(t);
  const [key, named] = await createKeys(f, 2);
  const stray = generatedKey(f.root, "stray");
  f.track(stray.publicKey);
  const vaultMode = f.enroll();
  const answering = (privateKey) => ({
    ...vaultMode.backend,
    import: () => vaultMode.backend.import(privateKey),
  });
  const keyFile = identity(f, key.id);
  const result = await moveKeysToVault({
    keyStore: vaultMode.keys,
    backend: answering(stray.privateKey),
    log: quiet,
  });
  assert.deepEqual(result, { moved: [], kept: [key.id, named.id] });
  assert.equal(await vaultCount(stray.publicKey), 0);
  assert.equal(fs.existsSync(keyFile), true);
  assert.equal(vaultMode.keys.get(key.id).needsAttention, true);
  // A key another row names stays in the vault.
  const namedText = fs.readFileSync(identity(f, named.id), "utf8");
  await new VaultClient({ socket, access: accessForSocket(socket) }).importKey(namedText);
  fs.rmSync(identity(f, named.id));
  const again = await moveKeysToVault({
    keyStore: vaultMode.keys,
    backend: answering(namedText),
    log: quiet,
  });
  assert.deepEqual(again, { moved: [], kept: [key.id] });
  assert.equal(await vaultCount(named.publicKey), 1);
  assert.equal(fs.existsSync(keyFile), true);
});

test("a flagged key whose file is fixed later moves and loses its flag", async (t) => {
  const f = fixture(t);
  const [key] = await createKeys(f, 1);
  const original = fs.readFileSync(identity(f, key.id), "utf8");
  fs.writeFileSync(identity(f, key.id), generatedKey(f.root, "x").privateKey);
  const vaultMode = f.enroll();
  const options = { keyStore: vaultMode.keys, backend: vaultMode.backend, log: quiet };
  assert.deepEqual(await moveKeysToVault(options), { moved: [], kept: [key.id] });
  assert.equal(vaultMode.keys.get(key.id).needsAttention, true);
  fs.writeFileSync(identity(f, key.id), original, { mode: 0o600 });
  assert.deepEqual(await moveKeysToVault(options), { moved: [key.id], kept: [] });
  const fixed = vaultMode.keys.get(key.id);
  assert.equal(fixed.needsAttention, false);
  assert.equal(fixed.preVault, true);
  assert.equal("needsAttention" in row(vaultMode.keys, key.id), false);
  await assertSigns(vaultMode.backend, key);
  assert.deepEqual(privateFiles(f.dataDir), []);
});

test("an encrypted key file is kept and flagged while the others move", async (t) => {
  const f = fixture(t);
  const [first, locked, last] = await createKeys(f, 3);
  execFileSync("ssh-keygen", ["-q", "-p", "-N", "secret", "-f", identity(f, locked.id)]);
  const vaultMode = f.enroll();
  const result = await moveKeysToVault({
    keyStore: vaultMode.keys,
    backend: vaultMode.backend,
    log: quiet,
  });
  assert.deepEqual(result.moved.sort(), [first.id, last.id].sort());
  assert.deepEqual(result.kept, [locked.id]);
  assert.equal(vaultMode.keys.get(locked.id).needsAttention, true);
  assert.equal(await vaultCount(locked.publicKey), 0);
  assert.deepEqual(privateFiles(f.dataDir), [identity(f, locked.id)]);
});

test("a key with neither a file nor a vault copy is flagged; a vault-only key is left alone", async (t) => {
  const f = fixture(t);
  const [lost] = await createKeys(f, 1);
  fs.rmSync(identity(f, lost.id));
  const vaultMode = f.enroll();
  const created = await vaultMode.keys.create({ name: "Vault born" });
  f.track(created.publicKey);
  const result = await moveKeysToVault({
    keyStore: vaultMode.keys,
    backend: vaultMode.backend,
    log: quiet,
  });
  assert.deepEqual(result, { moved: [], kept: [lost.id] });
  assert.equal(vaultMode.keys.get(lost.id).needsAttention, true);
  const untouched = vaultMode.keys.get(created.id);
  assert.equal(untouched.preVault, false);
  assert.equal(untouched.needsAttention, false);
  assert.equal("preVault" in row(vaultMode.keys, created.id), false);
});

test("a truncated vault file of the key is repaired before the key file goes", async (t) => {
  const f = fixture(t);
  const [key] = await createKeys(f, 1);
  // A power loss after an earlier import left the vault's file empty: not listed.
  fs.mkdirSync(keyRoot, { recursive: true });
  fs.writeFileSync(vaultFile(key.publicKey), "", { mode: 0o600 });
  assert.equal(await vaultCount(key.publicKey), 0);
  const vaultMode = f.enroll();
  const result = await moveKeysToVault({
    keyStore: vaultMode.keys,
    backend: vaultMode.backend,
    log: quiet,
  });
  assert.deepEqual(result, { moved: [key.id], kept: [] });
  assert.equal(await vaultCount(key.publicKey), 1);
  assert.match(fs.readFileSync(vaultFile(key.publicKey), "utf8"), /PRIVATE KEY/);
  await assertSigns(vaultMode.backend, key);
  assert.equal(fs.existsSync(identity(f, key.id)), false);
});

test("an import the vault does not list afterwards keeps the key file", async (t) => {
  const f = fixture(t);
  const [key, other] = await createKeys(f, 2);
  const vaultMode = f.enroll();
  // Answers like a successful import, but the key never shows up in the vault.
  const backend = {
    ...vaultMode.backend,
    import: async () => ({ publicKey: key.publicKey }),
    has: async ({ publicKey }) =>
      publicKey === key.publicKey ? false : vaultMode.backend.has({ publicKey }),
  };
  const result = await moveKeysToVault({ keyStore: vaultMode.keys, backend, log: quiet });
  assert.deepEqual(result, { moved: [], kept: [key.id, other.id] });
  assert.equal(fs.existsSync(identity(f, key.id)), true);
  const listed = vaultMode.keys.get(key.id);
  assert.equal(listed.needsAttention, true);
  assert.equal(listed.preVault, false);
});

test("a legacy copy holding another key stays and flags its row", async (t) => {
  const f = fixture(t);
  const [key] = await createKeys(f, 1);
  const [matching, foreign] = [
    "11111111-2222-4333-8444-555555555555",
    "aaaaaaaa-bbbb-4ccc-8ddd-eeeeeeeeeeee",
  ];
  const copy = (host) => path.join(f.ssh, "keys", host, "identity");
  for (const host of [matching, foreign])
    fs.mkdirSync(path.dirname(copy(host)), { recursive: true, mode: 0o700 });
  fs.copyFileSync(identity(f, key.id), copy(matching));
  const stranger = generatedKey(f.root, "stranger");
  fs.writeFileSync(copy(foreign), stranger.privateKey, { mode: 0o600 });
  await f.files.catalog.run(() =>
    f.files.keys.save(
      f.files.keys.raw().map((row) => ({ ...row, legacyHostIds: [matching, foreign] })),
    ),
  );
  const vaultMode = f.enroll();
  const options = { keyStore: vaultMode.keys, backend: vaultMode.backend, log: quiet };
  assert.deepEqual(await moveKeysToVault(options), { moved: [key.id], kept: [key.id] });
  assert.equal(fs.existsSync(identity(f, key.id)), false);
  assert.equal(fs.existsSync(copy(matching)), false);
  assert.equal(fs.readFileSync(copy(foreign), "utf8"), stranger.privateKey);
  assert.equal(await vaultCount(stranger.publicKey), 0);
  const listed = vaultMode.keys.get(key.id);
  assert.equal(listed.preVault, true);
  assert.equal(listed.needsAttention, true);
  // In the vault; only the foreign copy needs the owner.
  assert.equal(listed.storage, "vault");
  await assertSigns(vaultMode.backend, key);
  // The next start (no identity file left) keeps the copy and writes nothing.
  const count = writes(vaultMode.catalog);
  assert.deepEqual(await moveKeysToVault(options), { moved: [], kept: [key.id] });
  assert.equal(count(), 0);
  assert.equal(fs.existsSync(copy(foreign)), true);
  assert.deepEqual(privateFiles(f.dataDir), [copy(foreign)]);
});

test("legacy keys/<hostId>/identity copies are removed", async (t) => {
  const f = fixture(t);
  const [key] = await createKeys(f, 1);
  const hosts = [
    "11111111-2222-4333-8444-555555555555",
    "aaaaaaaa-bbbb-4ccc-8ddd-eeeeeeeeeeee",
  ];
  for (const host of hosts) {
    const folder = path.join(f.ssh, "keys", host);
    fs.mkdirSync(folder, { recursive: true, mode: 0o700 });
    fs.copyFileSync(identity(f, key.id), path.join(folder, "identity"));
    fs.copyFileSync(`${identity(f, key.id)}.pub`, path.join(folder, "identity.pub"));
  }
  await f.files.catalog.run(() =>
    f.files.keys.save(
      f.files.keys.raw().map((row) => ({ ...row, legacyHostIds: hosts })),
    ),
  );
  const vaultMode = f.enroll();
  const result = await moveKeysToVault({
    keyStore: vaultMode.keys,
    backend: vaultMode.backend,
    log: quiet,
  });
  assert.deepEqual(result, { moved: [key.id], kept: [] });
  assert.deepEqual(privateFiles(f.dataDir), []);
  for (const host of hosts)
    assert.deepEqual(fs.readdirSync(path.join(f.ssh, "keys", host)), ["identity.pub"]);
  assert.deepEqual(row(vaultMode.keys, key.id).legacyHostIds, hosts);
});

test("a stopped vault leaves every file in place and the move resolves", async (t) => {
  const f = fixture(t);
  const keys = await createKeys(f, 2);
  const down = createKeyBackend({
    dataDir: f.dataDir,
    enrollment: { instanceId: "a", socket: path.join(vault.base, "missing.sock") },
  });
  const files = privateFiles(f.dataDir);
  const warnings = [];
  const keyStore = f.enroll().keys;
  const result = await moveKeysToVault({
    keyStore,
    backend: down,
    log: { warn: (line) => warnings.push(line) },
  });
  assert.deepEqual(result, { moved: [], kept: [] });
  assert.equal(warnings.length, 1);
  assert.deepEqual(privateFiles(f.dataDir), files);
  for (const key of keys) {
    const listed = keyStore.get(key.id);
    assert.equal(listed.preVault, false);
    assert.equal(listed.needsAttention, false);
    // No flag, yet still a file: the key list says so.
    assert.equal(listed.storage, "file");
  }
});

test("a vault that refuses the access key stops the move: no row marked, no file touched", async (t) => {
  const f = fixture(t);
  // One key is in the vault already, the other still a file.
  const [inVault] = await createKeys(f, 1);
  const first = f.enroll();
  await moveKeysToVault({ keyStore: first.keys, backend: first.backend, log: quiet });
  assert.equal(row(first.keys, inVault.id).preVault, true);
  const again = await f.files.keys.create({ name: "Key late" });
  f.track(again.publicKey);
  // A vault enrolled with another installation's key digest.
  const other = vault.layout([
    {
      instanceId: "a",
      accessDigest: createHash("sha256").update("x".repeat(43)).digest("hex"),
    },
  ]);
  await vault.start(other).ready;
  const deniedBackend = createKeyBackend({
    dataDir: f.dataDir,
    enrollment: { instanceId: "a", socket: other.entries[0].socket },
  });
  const opened = f.enroll();
  const before = opened.keys.raw().map((key) => ({ ...key }));
  const files = privateFiles(f.dataDir);
  const written = writes(opened.catalog);
  const warnings = [];
  const result = await moveKeysToVault({
    keyStore: opened.keys,
    backend: deniedBackend,
    log: { warn: (line) => warnings.push(line) },
  });
  assert.deepEqual(result, { moved: [], kept: [] });
  assert.deepEqual(warnings, [
    "SSH key files stay on disk until the next start: the key vault refused this installation's access key.",
  ]);
  assert.equal(written(), 0);
  assert.deepEqual(opened.keys.raw(), before);
  for (const key of opened.keys.raw()) assert.notEqual(key.needsAttention, true);
  assert.deepEqual(privateFiles(f.dataDir), files);
  assert.ok(files.includes(identity(f, again.id)));
});

test("file mode never calls the move", async (t) => {
  const f = fixture(t);
  await createKeys(f, 1);
  const files = privateFiles(f.dataDir);
  const refuse = async () => assert.fail("the file backend must not be asked");
  const result = await moveKeysToVault({
    keyStore: f.files.keys,
    backend: { ...f.files.backend, import: refuse, has: refuse, remove: refuse },
    log: quiet,
  });
  assert.deepEqual(result, { moved: [], kept: [] });
  assert.deepEqual(privateFiles(f.dataDir), files);
});

test("without a catalog the rows of keys.json are marked", async (t) => {
  const f = fixture(t, { catalog: false });
  const [key] = await createKeys(f, 1);
  const vaultMode = f.enroll();
  const result = await moveKeysToVault({
    keyStore: vaultMode.keys,
    backend: vaultMode.backend,
    log: quiet,
  });
  assert.deepEqual(result, { moved: [key.id], kept: [] });
  const stored = JSON.parse(fs.readFileSync(path.join(f.ssh, "keys.json"), "utf8"));
  assert.equal(stored[0].preVault, true);
  assert.deepEqual(privateFiles(f.dataDir), []);
  await assertSigns(vaultMode.backend, key);
});

test("rows with the new flags still load in file mode", async (t) => {
  const f = fixture(t);
  const [key] = await createKeys(f, 1);
  const vaultMode = f.enroll();
  await moveKeysToVault({ keyStore: vaultMode.keys, backend: vaultMode.backend });
  const reopened = new SshCatalog({ dataDir: f.dataDir });
  reopened.migrate();
  const store = new SshAccessStore({
    dataDir: f.dataDir,
    catalog: reopened,
    keyBackend: createKeyBackend({ dataDir: f.dataDir, enrollment: null }),
  });
  const listed = store.keyStore.get(key.id);
  assert.equal(listed.preVault, true);
  assert.equal(listed.publicKey, key.publicKey);
  await store.keyStore.rename(key.id, { name: "Renamed" });
  assert.equal(row(store.keyStore, key.id).preVault, true);
});
