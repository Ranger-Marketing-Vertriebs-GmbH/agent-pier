import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { createHash, randomBytes } from "node:crypto";
import {
  authorizeSsh,
  capabilityFolder,
  capabilityRecordFile,
  issueSshCapability,
  readCapabilityRecord,
  revokeSsh,
  sweepLegacyCapabilities,
} from "../../server/features/ssh/ssh-capability.js";
import { writePrivate } from "../../server/lib/storage.js";

const sha256 = (value) => createHash("sha256").update(value).digest("hex");
function fixture(t) {
  const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), "ssh-capability-"));
  t.after(() => fs.rmSync(dataDir, { recursive: true, force: true }));
  return dataDir;
}
// Issues a capability and writes the running, eligible session record it belongs to.
function issueRunning(dataDir, sessionId) {
  const issued = issueSshCapability(dataDir, {
    sessionId,
    accountId: "account",
    tool: "codex",
  });
  writePrivate(path.join(dataDir, "sessions", `${sessionId}.json`), {
    id: sessionId,
    accountId: "account",
    tool: "codex",
    status: "running",
    sshTools: { enabled: true, generation: issued.generation },
  });
  return issued;
}
const refused = (error) =>
  error.status === 403 &&
  error.message === "SSH capability revoked or session unavailable.";

test("issues a record that holds only a digest", (t) => {
  const dataDir = fixture(t);
  const issued = issueRunning(dataDir, "one");
  const record = JSON.parse(
    fs.readFileSync(capabilityRecordFile(dataDir, "one"), "utf8"),
  );
  assert.equal(Object.hasOwn(record, "token"), false);
  assert.equal(record.digest, sha256(issued.token));
  assert.deepEqual(readCapabilityRecord(dataDir, "one"), record);
  assert.equal(issued.folder, path.join(dataDir, "ssh-tools", "one"));
  assert.equal(capabilityFolder(dataDir, "one"), issued.folder);
  assert.equal(
    issued.credentialFile,
    path.join(issued.folder, `${issued.generation}.json`),
  );
  assert.equal(fs.statSync(issued.credentialFile).mode & 0o777, 0o600);
  assert.equal(fs.statSync(capabilityRecordFile(dataDir, "one")).mode & 0o777, 0o600);
  assert.deepEqual(JSON.parse(fs.readFileSync(issued.credentialFile, "utf8")), {
    sessionId: "one",
    generation: issued.generation,
    token: issued.token,
  });
  assert.throws(
    () => capabilityFolder(dataDir, "../escape"),
    (error) => error.status === 403,
  );
});

test("authorizes the issued token", (t) => {
  const dataDir = fixture(t);
  const issued = issueRunning(dataDir, "one");
  const credential = JSON.parse(fs.readFileSync(issued.credentialFile, "utf8"));
  assert.equal(authorizeSsh(dataDir, credential).id, "one");
});

test("refuses a forged token", (t) => {
  const dataDir = fixture(t);
  const issued = issueRunning(dataDir, "one");
  assert.throws(
    () =>
      authorizeSsh(dataDir, {
        sessionId: "one",
        generation: issued.generation,
        token: randomBytes(32).toString("hex"),
      }),
    refused,
  );
});

test("refuses a stale generation", (t) => {
  const dataDir = fixture(t);
  const stale = issueRunning(dataDir, "one");
  issueRunning(dataDir, "one");
  assert.throws(
    () =>
      authorizeSsh(dataDir, {
        sessionId: "one",
        generation: stale.generation,
        token: stale.token,
      }),
    refused,
  );
});

test("refuses session A's token presented as session B", (t) => {
  const dataDir = fixture(t);
  const a = issueRunning(dataDir, "session-a");
  const b = issueRunning(dataDir, "session-b");
  assert.throws(
    () =>
      authorizeSsh(dataDir, {
        sessionId: "session-b",
        token: a.token,
        generation: b.generation,
      }),
    refused,
  );
});

test("refuses a token placed into the legacy folder", (t) => {
  const dataDir = fixture(t);
  const token = randomBytes(32).toString("hex");
  const capability = {
    sessionId: "one",
    accountId: "account",
    tool: "codex",
    generation: "legacy",
    token,
  };
  writePrivate(
    path.join(dataDir, "ssh", "capabilities", "one", "capability.json"),
    capability,
  );
  writePrivate(path.join(dataDir, "sessions", "one.json"), {
    id: "one",
    accountId: "account",
    tool: "codex",
    status: "running",
    sshTools: { enabled: true, generation: "legacy" },
  });
  assert.throws(() => authorizeSsh(dataDir, capability), refused);
});

test("revoke removes folder, record and legacy folder", (t) => {
  const dataDir = fixture(t);
  const issued = issueRunning(dataDir, "one");
  const legacy = path.join(dataDir, "ssh", "capabilities", "one");
  fs.mkdirSync(legacy, { recursive: true });
  revokeSsh(dataDir, "one");
  assert.equal(fs.existsSync(issued.folder), false);
  assert.equal(fs.existsSync(capabilityRecordFile(dataDir, "one")), false);
  assert.equal(fs.existsSync(legacy), false);
  assert.equal(readCapabilityRecord(dataDir, "one"), null);
  assert.throws(() => authorizeSsh(dataDir, issued), refused);
});

test("sweep removes legacy directories and keeps <id>.json records", (t) => {
  const dataDir = fixture(t);
  issueRunning(dataDir, "kept");
  const root = path.join(dataDir, "ssh", "capabilities");
  fs.mkdirSync(path.join(root, "old-one", "plugin"), { recursive: true });
  fs.mkdirSync(path.join(root, "old-two"));
  sweepLegacyCapabilities(dataDir);
  assert.deepEqual(fs.readdirSync(root), ["kept.json"]);
  sweepLegacyCapabilities(fixture(t));
});

test("a token that cannot be written leaves no record behind", (t) => {
  const dataDir = fixture(t);
  // A file where the token folders belong: writing the token fails.
  fs.writeFileSync(path.join(dataDir, "ssh-tools"), "");
  assert.throws(() =>
    issueSshCapability(dataDir, { sessionId: "s1", accountId: "account", tool: "codex" }),
  );
  assert.equal(fs.existsSync(capabilityRecordFile(dataDir, "s1")), false);
});

test("sweep passes over a capabilities path that is not a folder", (t) => {
  const dataDir = fixture(t);
  fs.mkdirSync(path.join(dataDir, "ssh"));
  fs.writeFileSync(path.join(dataDir, "ssh", "capabilities"), "");
  sweepLegacyCapabilities(dataDir);
});
