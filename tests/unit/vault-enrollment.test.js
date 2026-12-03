import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { createKeyBackend } from "../../server/features/ssh/key-backend.js";
import {
  readEnrollment,
  trustedStat,
} from "../../server/features/ssh/vault-enrollment.js";

const uid = process.getuid();
const root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "vault-enroll-")));
test.after(() => fs.rmSync(root, { recursive: true, force: true }));

const dataDir = path.join(root, "data");
fs.mkdirSync(dataDir);
const other = path.join(root, "other");
fs.mkdirSync(other);
const socket = path.join(root, "run", `${uid}-abc.sock`);

let counter = 0;
function write(content) {
  const file = path.join(root, `enrolled-${counter++}.json`);
  fs.writeFileSync(file, typeof content === "string" ? content : JSON.stringify(content));
  return file;
}
const entry = (patch = {}) => ({
  uid,
  dataDir,
  instanceId: "abc",
  socket,
  passwordlessSudo: false,
  enrolledAt: "2026-12-03T00:00:00Z",
  ...patch,
});
const list = (...instances) => write({ version: 1, instances });

test("an instance with a matching uid and data directory is enrolled", () => {
  const file = list(entry({ passwordlessSudo: true }));
  assert.deepEqual(readEnrollment({ dataDir, file, uid }), {
    instanceId: "abc",
    socket,
    passwordlessSudo: true,
    file,
  });
});

test("another data directory or uid of the same machine is not enrolled", () => {
  const file = list(entry());
  assert.equal(readEnrollment({ dataDir: other, file, uid }), null);
  assert.equal(readEnrollment({ dataDir, file, uid: uid + 1 }), null);
});

test("a symlinked data directory matches by real path", () => {
  const link = path.join(root, "link");
  fs.symlinkSync(dataDir, link);
  const file = list(entry());
  assert.ok(readEnrollment({ dataDir: link, file, uid }));
  // An entry stored through a link matches the real directory as well.
  assert.ok(readEnrollment({ dataDir, file: list(entry({ dataDir: link })), uid }));
});

test("an entry whose directory no longer exists matches by its literal value", () => {
  const gone = path.join(root, "gone");
  const file = list(entry({ dataDir: gone }));
  assert.ok(readEnrollment({ dataDir: gone, file, uid }));
});

test("a missing file is silent file mode", () => {
  const warnings = [];
  const file = path.join(root, "nope.json");
  assert.equal(
    readEnrollment({ dataDir, file, uid, warn: (m) => warnings.push(m) }),
    null,
  );
  assert.deepEqual(warnings, []);
});

test("a malformed file means file mode and warns", () => {
  for (const content of ["{nope", { version: 2, instances: [] }, { version: 1 }, "[]"]) {
    const warnings = [];
    const file = write(content);
    assert.equal(
      readEnrollment({ dataDir, file, uid, warn: (m) => warnings.push(m) }),
      null,
    );
    assert.equal(warnings.length, 1);
  }
});

test("entries with a relative socket, empty instance id or bad types are ignored", () => {
  for (const patch of [
    { socket: "run/x.sock" },
    { socket: 5 },
    { instanceId: "" },
    { instanceId: 3 },
    { dataDir: "relative" },
    { uid: String(uid) },
  ]) {
    assert.equal(readEnrollment({ dataDir, file: list(entry(patch)), uid }), null);
  }
  assert.ok(readEnrollment({ dataDir, file: list(null, entry()), uid }));
});

test("a relative override is ignored and the real file is not trusted when user-owned", () => {
  // The real path does not exist on a test machine: the override is not honoured.
  const warnings = [];
  assert.equal(
    readEnrollment({
      dataDir,
      file: "enrolled.json",
      uid,
      warn: (m) => warnings.push(m),
    }),
    null,
  );
});

test("the environment override is read from the environment when no file is given", () => {
  const file = list(entry());
  const previous = process.env.AGENTPIER_VAULT_ENROLLMENT;
  process.env.AGENTPIER_VAULT_ENROLLMENT = file;
  try {
    assert.ok(readEnrollment({ dataDir, uid }));
  } finally {
    if (previous === undefined) delete process.env.AGENTPIER_VAULT_ENROLLMENT;
    else process.env.AGENTPIER_VAULT_ENROLLMENT = previous;
  }
});

// With the environment override set, as a same-user process could set it for the server.
function withOverride(file, action) {
  const previous = process.env.AGENTPIER_VAULT_ENROLLMENT;
  process.env.AGENTPIER_VAULT_ENROLLMENT = file;
  try {
    return action();
  } finally {
    if (previous === undefined) delete process.env.AGENTPIER_VAULT_ENROLLMENT;
    else process.env.AGENTPIER_VAULT_ENROLLMENT = previous;
  }
}
const trusting = () => true;

test("the root-owned file's enrollment wins over the environment override", () => {
  const systemFile = list(entry({ instanceId: "system" }));
  const elsewhere = list(entry({ dataDir: other }));
  const found = withOverride(elsewhere, () =>
    readEnrollment({ dataDir, uid, systemFile, isTrusted: trusting }),
  );
  assert.equal(found.instanceId, "system");
  assert.equal(found.file, systemFile);
  // An untrusted root file decides nothing: the override is read.
  const untrusted = withOverride(list(entry({ instanceId: "env" })), () =>
    readEnrollment({ dataDir, uid, systemFile }),
  );
  assert.equal(untrusted.instanceId, "env");
});

test("the environment override can add vault mode when the root-owned file does not enroll", () => {
  const systemFile = list(entry({ dataDir: other }));
  const override = list(entry({ instanceId: "env" }));
  const found = withOverride(override, () =>
    readEnrollment({ dataDir, uid, systemFile, isTrusted: trusting }),
  );
  assert.equal(found.instanceId, "env");
  assert.equal(found.file, override);
  const missing = path.join(root, "no-system.json");
  assert.equal(
    withOverride(override, () => readEnrollment({ dataDir, uid, systemFile: missing }))
      .instanceId,
    "env",
  );
});

test("an explicit file passed in code replaces the root-owned file", () => {
  const systemFile = list(entry({ instanceId: "system" }));
  const file = list(entry({ instanceId: "explicit" }));
  assert.equal(
    readEnrollment({ dataDir, uid, file, systemFile, isTrusted: trusting }).instanceId,
    "explicit",
  );
});

test("a file that lists this uid for another data directory is noted once", () => {
  const notes = [];
  const file = list(entry({ dataDir: other }));
  assert.equal(
    readEnrollment({ dataDir, file, uid, notice: (m) => notes.push(m) }),
    null,
  );
  assert.deepEqual(notes, [
    "This data directory is not enrolled in the key vault; using key files.",
  ]);
  readEnrollment({ dataDir, file, uid: uid + 1, notice: (m) => notes.push(m) });
  readEnrollment({ dataDir: other, file, uid, notice: (m) => notes.push(m) });
  assert.equal(notes.length, 1, "another uid or a match is not noted");
});

test("createKeyBackend picks the backend from the enrollment", () => {
  assert.equal(createKeyBackend({ dataDir, enrollment: null }).mode, "file");
  const vault = createKeyBackend({ dataDir, enrollment: { socket } });
  assert.equal(vault.mode, "vault");
  assert.equal(vault.agentSocket, socket);
});

test("an enrolled instance with an unreachable vault still gets the vault backend", async () => {
  const backend = createKeyBackend({ dataDir, enrollment: { socket } });
  assert.equal(backend.mode, "vault");
  await assert.rejects(backend.has({ id: "k", publicKey: "ssh-ed25519 AAAA" }));
});

test("createKeyBackend reads the enrollment file for its own data directory", () => {
  const file = list(entry());
  const previous = process.env.AGENTPIER_VAULT_ENROLLMENT;
  process.env.AGENTPIER_VAULT_ENROLLMENT = file;
  try {
    assert.equal(createKeyBackend({ dataDir }).mode, "vault");
    assert.equal(createKeyBackend({ dataDir: other }).mode, "file");
  } finally {
    if (previous === undefined) delete process.env.AGENTPIER_VAULT_ENROLLMENT;
    else process.env.AGENTPIER_VAULT_ENROLLMENT = previous;
  }
});

test("createKeyBackend logs a warning for a broken file and falls back to file mode", () => {
  const warnings = [];
  const file = write("{nope");
  const previous = process.env.AGENTPIER_VAULT_ENROLLMENT;
  process.env.AGENTPIER_VAULT_ENROLLMENT = file;
  try {
    const backend = createKeyBackend({ dataDir, log: { warn: (m) => warnings.push(m) } });
    assert.equal(backend.mode, "file");
    assert.equal(warnings.length, 1);
  } finally {
    if (previous === undefined) delete process.env.AGENTPIER_VAULT_ENROLLMENT;
    else process.env.AGENTPIER_VAULT_ENROLLMENT = previous;
  }
});

test("only root-owned, not group- or world-writable plain files and directories are trusted", () => {
  const st = (kind, uidValue, mode) => ({
    isSymbolicLink: () => kind === "link",
    isFile: () => kind === "file",
    isDirectory: () => kind === "dir",
    uid: uidValue,
    mode,
  });
  assert.equal(trustedStat(st("file", 0, 0o100644), { directory: false }), true);
  assert.equal(trustedStat(st("dir", 0, 0o40755), { directory: true }), true);
  assert.equal(trustedStat(st("file", 501, 0o100644), { directory: false }), false);
  assert.equal(trustedStat(st("file", 0, 0o100664), { directory: false }), false);
  assert.equal(trustedStat(st("dir", 0, 0o40777), { directory: true }), false);
  assert.equal(trustedStat(st("link", 0, 0o120755), { directory: false }), false);
  assert.equal(trustedStat(st("dir", 0, 0o40755), { directory: false }), false);
});
