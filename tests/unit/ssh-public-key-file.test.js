// identity.pub: written durably where a key is created (file and vault mode), and in
// vault mode, where `ssh -i identity.pub` depends on it, restored from the catalog
// before each use when a power cut left it empty or it is gone.
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { SshAccessStore } from "../../server/features/ssh/ssh-access-store.js";

function keyLine(dir, name) {
  const file = path.join(dir, name);
  execFileSync("ssh-keygen", ["-q", "-t", "ed25519", "-N", "", "-f", file]);
  return fs.readFileSync(`${file}.pub`, "utf8").trim().split(" ").slice(0, 2).join(" ");
}

// A vault backend that hands out one prepared key; signing is never reached here.
function vaultBackend(publicKey) {
  return {
    mode: "vault",
    agentSocket: "/tmp/agentpier-vault-test.sock",
    generate: async () => ({ publicKey }),
    has: async () => false,
    remove: async () => {},
    probe: async () => {},
  };
}

function fixture(t, { vault = false } = {}) {
  const dataDir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "ap-pubfile-")));
  t.after(() => fs.rmSync(dataDir, { recursive: true, force: true }));
  const hostKey = keyLine(dataDir, "host");
  const generated = vault ? keyLine(dataDir, "vault-key") : null;
  const store = new SshAccessStore({
    dataDir,
    ...(vault ? { keyBackend: vaultBackend(generated) } : {}),
  });
  const input = {
    name: "Development",
    host: "example.test",
    port: 2222,
    username: "deploy",
    hostKey,
  };
  return { dataDir, store, input };
}

const publicFile = (dataDir, keyId) =>
  path.join(dataDir, "ssh", "identities", keyId, "identity.pub");

// Records which paths were fsynced and which renames happened.
function watchWrites(t) {
  const opened = new Map();
  const synced = [];
  const renamed = [];
  const { openSync, fsyncSync, renameSync } = fs;
  t.mock.method(fs, "openSync", (file, ...rest) => {
    const fd = openSync(file, ...rest);
    opened.set(fd, String(file));
    return fd;
  });
  t.mock.method(fs, "fsyncSync", (fd) => {
    synced.push(opened.get(fd));
    return fsyncSync(fd);
  });
  t.mock.method(fs, "renameSync", (from, to) => {
    renamed.push([String(from), String(to)]);
    return renameSync(from, to);
  });
  return { synced, renamed };
}

for (const vault of [false, true])
  test(`creation writes identity.pub durably (${vault ? "vault" : "file"} mode)`, async (t) => {
    const { store, input } = fixture(t, { vault });
    const writes = watchWrites(t);
    const access = await store.create(input);
    t.mock.restoreAll();
    const write = writes.renamed.find(([, to]) => to.endsWith("/identity.pub"));
    assert.ok(write, "identity.pub was renamed into place");
    const [temp, target] = write;
    assert.equal(path.dirname(temp), path.dirname(target));
    assert.ok(writes.synced.includes(temp), "its data was synced before the rename");
    assert.ok(writes.synced.includes(path.dirname(target)), "its folder was synced");
    const key = store.keyStore.get(access.keyId);
    const file = path.join(store.keyStore.directory, key.id, path.basename(target));
    assert.equal(fs.readFileSync(file, "utf8"), `${key.publicKey}\n`);
  });

test("vault mode restores an empty or missing identity.pub from the catalog before ssh uses it", async (t) => {
  const { dataDir, store, input } = fixture(t, { vault: true });
  const access = await store.create(input);
  const key = store.keyStore.get(access.keyId);
  const file = publicFile(dataDir, key.id);
  for (const damage of [
    () => fs.writeFileSync(file, ""),
    () => fs.rmSync(file),
    () => fs.writeFileSync(file, "ssh-ed25519 AAAAother\n"),
  ]) {
    damage();
    const connection = store.connection(access.id);
    t.after(() => connection.cleanup());
    const used = path.resolve(
      connection.cwd,
      connection.args[connection.args.indexOf("-i") + 1],
    );
    assert.equal(used, file);
    assert.equal(fs.readFileSync(file, "utf8"), `${key.publicKey}\n`);
    assert.equal(fs.statSync(file).mode & 0o777, 0o600);
  }
});

test("vault mode leaves an intact identity.pub untouched", async (t) => {
  const { dataDir, store, input } = fixture(t, { vault: true });
  const access = await store.create(input);
  const file = publicFile(dataDir, access.keyId);
  const before = fs.statSync(file);
  const writes = watchWrites(t);
  const connection = store.connection(access.id);
  t.after(() => connection.cleanup());
  t.mock.restoreAll();
  const after = fs.statSync(file);
  assert.equal(after.ino, before.ino);
  assert.equal(after.mtimeMs, before.mtimeMs);
  assert.deepEqual(
    writes.renamed.filter(([, to]) => to === file),
    [],
  );
});

test("file mode does not read identity.pub when connecting", async (t) => {
  const { dataDir, store, input } = fixture(t);
  const access = await store.create(input);
  const file = publicFile(dataDir, access.keyId);
  fs.writeFileSync(file, "");
  const reads = t.mock.method(fs, "readFileSync");
  const connection = store.connection(access.id);
  t.after(() => connection.cleanup());
  assert.equal(
    reads.mock.calls.some(({ arguments: [target] }) => String(target) === file),
    false,
  );
  t.mock.restoreAll();
  assert.equal(fs.readFileSync(file, "utf8"), "");
});
