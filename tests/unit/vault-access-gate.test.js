import assert from "node:assert/strict";
import { randomBytes } from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import test from "node:test";
import { createAccessGate } from "../../vault/access-gate.mjs";
import { accessDigest } from "../../server/features/ssh/vault-access-wire.js";

const base = fs.mkdtempSync("/tmp/apv-");
process.on("exit", () => fs.rmSync(base, { recursive: true, force: true }));
let counter = 0;

const newKey = () => randomBytes(32).toString("base64url");
const lines = (file) =>
  fs.existsSync(file)
    ? fs.readFileSync(file, "utf8").trim().split("\n").filter(Boolean).map(JSON.parse)
    : [];

function gateOf({ key = newKey(), digest = accessDigest(key), log, clock } = {}) {
  const auditFile = path.join(base, `audit-${counter++}.log`);
  const gate = createAccessGate({
    digest,
    kind: "agent",
    auditFile,
    uid: 501,
    instanceId: "inst",
    log,
    now: clock ? () => clock.at : Date.now,
  });
  return { gate, key, auditFile };
}

test("the gate accepts its key and refuses another, a malformed one and none", () => {
  const { gate, key } = gateOf();
  assert.equal(gate.known, true);
  assert.equal(gate.accepts(key), true);
  assert.equal(gate.accepts(newKey()), false);
  assert.equal(gate.accepts(key.slice(1)), false);
  assert.equal(gate.accepts(undefined), false);
  assert.equal(gate.accepts(Buffer.from(key)), false);
});

test("a gate without a valid digest knows none and refuses every key", () => {
  for (const digest of [null, "", 42, "A".repeat(64), "0".repeat(63)]) {
    const { gate, key } = gateOf({ digest });
    assert.equal(gate.known, false);
    assert.equal(gate.accepts(key), false);
  }
});

test("denials are audited at most once a minute with the count since the last line", () => {
  const clock = { at: 1_000_000 };
  const { gate, key, auditFile } = gateOf({ clock });
  for (let index = 0; index < 100; index += 1) {
    gate.deny();
    clock.at += 500;
  }
  assert.equal(lines(auditFile).length, 1);
  clock.at = 1_000_000 + 60_000;
  gate.deny();
  const written = lines(auditFile);
  assert.equal(written.length, 2);
  const [first, second] = written;
  assert.equal(first.action, "access-denied");
  assert.deepEqual(
    {
      uid: first.uid,
      instanceId: first.instanceId,
      kind: first.kind,
      count: first.count,
    },
    { uid: 501, instanceId: "inst", kind: "agent", count: 1 },
  );
  // The 99 held back in the first minute and this one.
  assert.equal(second.count, 100);
  assert.ok(!fs.readFileSync(auditFile, "utf8").includes(key));
});

test("a failed audit write is logged without the key or the digest", () => {
  const logged = [];
  const key = newKey();
  const gate = createAccessGate({
    digest: accessDigest(key),
    kind: "relay",
    auditFile: path.join(base, "missing-folder", "audit.log"),
    uid: 501,
    instanceId: "inst",
    log: (text) => logged.push(text),
  });
  gate.deny();
  assert.deepEqual(logged, ["access gate of instance inst: cannot write the audit log"]);
});

test("an unknown kind is a programming error", () => {
  assert.throws(
    () =>
      createAccessGate({
        digest: null,
        kind: "other",
        auditFile: path.join(base, "x.log"),
        uid: 501,
        instanceId: "inst",
      }),
    TypeError,
  );
});
