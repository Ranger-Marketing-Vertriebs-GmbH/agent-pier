// File mode keeps a managed key's private half in `identities/<id>/identity`. Creating,
// importing and the legacy migration write it durably (data synced before the rename
// into place, the folder synced after), so a power cut cannot leave the catalog row
// with an empty or missing private key file (AGENTPIER-524).
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { randomUUID } from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { SshKeyStore } from "../../server/features/ssh/ssh-key-store.js";

function tempDir(t) {
  const dir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "ap-privfile-")));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  return dir;
}

function generatedKey(dir) {
  const file = path.join(dir, `source-${randomUUID()}`);
  execFileSync("ssh-keygen", ["-q", "-t", "ed25519", "-N", "", "-f", file]);
  const publicKey = fs
    .readFileSync(`${file}.pub`, "utf8")
    .trim()
    .split(" ")
    .slice(0, 2)
    .join(" ");
  return { privateText: fs.readFileSync(file, "utf8"), publicKey };
}

// Records which paths were fsynced (by the path their descriptor was opened with).
function watchSyncs(t) {
  const opened = new Map();
  const synced = [];
  const { openSync, fsyncSync } = fs;
  t.mock.method(fs, "openSync", (file, ...rest) => {
    const fd = openSync(file, ...rest);
    opened.set(fd, String(file));
    return fd;
  });
  t.mock.method(fs, "fsyncSync", (fd) => {
    synced.push(opened.get(fd));
    return fsyncSync(fd);
  });
  return synced;
}

// The private file's data reached the disk under a name in the folder it was published
// from, and that folder was synced afterwards.
function assertDurable(synced, folder) {
  const data = synced.findIndex(
    (file) =>
      file &&
      path.dirname(file) === folder &&
      /^identity(\.[0-9a-f-]+\.tmp)?$/.test(path.basename(file)),
  );
  assert.ok(data >= 0, `the private key data in ${folder} was synced`);
  assert.ok(
    synced.slice(data + 1).includes(folder),
    "its folder was synced after the data",
  );
}

for (const imported of [false, true])
  test(`file mode ${imported ? "imports" : "creates"} the private key durably`, async (t) => {
    const dataDir = tempDir(t);
    const store = new SshKeyStore({ dataDir });
    const source = imported ? generatedKey(dataDir) : null;
    const synced = watchSyncs(t);
    const prepared = await store.prepare({
      name: "Deploy",
      ...(imported ? { privateKey: source.privateText } : {}),
    });
    const staging = path.join(store.root, "staging", prepared.id);
    let key;
    try {
      key = store.publish(prepared);
    } finally {
      prepared.cleanup();
    }
    t.mock.restoreAll();
    assertDurable(synced, staging);
    assert.ok(synced.includes(store.directory), "the identities folder was synced");
    const file = path.join(store.directory, key.id, "identity");
    assert.equal(fs.statSync(file).mode & 0o777, 0o600);
    if (imported)
      assert.equal(fs.readFileSync(file, "utf8").trim(), source.privateText.trim());
    else assert.ok(fs.statSync(file).size > 0);
  });

test("the legacy migration writes the private and public key durably", (t) => {
  const dataDir = tempDir(t);
  const store = new SshKeyStore({ dataDir });
  const source = generatedKey(dataDir);
  const accessId = randomUUID();
  const legacy = path.join(store.root, "keys", accessId);
  fs.mkdirSync(legacy, { recursive: true, mode: 0o700 });
  fs.writeFileSync(path.join(legacy, "identity"), source.privateText, { mode: 0o600 });
  const synced = watchSyncs(t);
  const [migrated] = store.migrateAccesses([
    {
      id: accessId,
      name: "Legacy",
      publicKey: source.publicKey,
      fingerprint: "SHA256:legacy",
      createdAt: new Date(0).toISOString(),
    },
  ]);
  t.mock.restoreAll();
  const folder = path.join(store.directory, migrated.keyId);
  assertDurable(synced, folder);
  assert.ok(
    synced.some(
      (file) => file && /^identity\.pub\.[0-9a-f-]+\.tmp$/.test(path.basename(file)),
    ),
    "identity.pub was synced",
  );
  assert.ok(synced.includes(store.directory), "the new key folder's entry was synced");
  assert.equal(
    fs.readFileSync(path.join(folder, "identity"), "utf8"),
    source.privateText,
  );
  assert.equal(
    fs.readFileSync(path.join(folder, "identity.pub"), "utf8"),
    `${source.publicKey}\n`,
  );
  for (const name of ["identity", "identity.pub"])
    assert.equal(fs.statSync(path.join(folder, name)).mode & 0o777, 0o600);
});
