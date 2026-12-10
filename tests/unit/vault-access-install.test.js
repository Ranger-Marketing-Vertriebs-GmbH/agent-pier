// Install registers the access key of every enrolled instance (scripts/vault-access-key.mjs):
// the digest lands in install's own enrollment file, the daemon started from that file
// accepts the key, and neither the key nor the digest is ever printed.
import assert from "node:assert/strict";
import { randomBytes, randomUUID } from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import test from "node:test";
import { runVaultCommand } from "../../scripts/vault.mjs";
import { registerAccessDigests } from "../../scripts/vault-access-key.mjs";
import { formatStatus } from "../../scripts/vault-setup.mjs";
import { accessForSocket } from "../../server/features/ssh/vault-access.js";
import { readAccessKey } from "../../server/features/ssh/vault-access-key.js";
import { accessDigest } from "../../server/features/ssh/vault-access-wire.js";
import { VaultClient } from "../../server/features/ssh/vault-client.js";
import { vaultCommandFixture } from "../helpers/vault-command-fixture.js";

const install = (f) =>
  runVaultCommand(["install", "--user", "alice", "--data-dir", f.dataDir], f.options);

// A data folder of the test's user beside the fixture's own one.
function dataFolder(f, name) {
  const dir = path.join(f.root, name);
  fs.mkdirSync(dir, { mode: 0o700 });
  return dir;
}

// An entry install did not make: another installation of the same user.
function enrolled(f, dataDir, extra = {}) {
  const instanceId = randomUUID();
  return {
    uid: f.uid,
    dataDir,
    instanceId,
    socket: path.join(f.paths.runDir, `${f.uid}-${instanceId}.sock`),
    passwordlessSudo: false,
    enrolledAt: new Date().toISOString(),
    ...extra,
  };
}

function writeEnrollment(f, instances) {
  fs.mkdirSync(f.paths.enrollmentDir, { recursive: true });
  fs.writeFileSync(f.paths.enrollmentFile, JSON.stringify({ version: 1, instances }));
}

const byId = (f) =>
  Object.fromEntries(f.readEnrollment().instances.map((e) => [e.instanceId, e]));

test("install registers the digest of every enrolled instance's key in its own file", async (t) => {
  const f = vaultCommandFixture(t);
  const other = enrolled(f, dataFolder(f, "other"));
  writeEnrollment(f, [other]);
  assert.equal(await install(f), 0);
  const entries = f.readEnrollment().instances;
  assert.equal(entries.length, 2);
  for (const entry of entries)
    assert.equal(entry.accessDigest, accessDigest(readAccessKey(entry.dataDir)));
  assert.notEqual(entries[0].accessDigest, entries[1].accessDigest);
  assert.match(f.output(), /^Access keys registered for 2 of 2 instances\.$/m);
  // The daemon runs from install's own file: the key of each folder is accepted.
  for (const entry of entries) {
    const client = new VaultClient({
      socket: entry.socket,
      access: accessForSocket(entry.socket),
    });
    assert.equal((await client.versionInfo()).digestKnown, true);
    assert.deepEqual(await client.identities(), []);
  }
  // The key and its digest are never printed.
  for (const entry of entries) {
    assert.equal(f.output().includes(readAccessKey(entry.dataDir)), false);
    assert.equal(f.output().includes(entry.accessDigest), false);
  }
});

test("a second install keeps the digests", async (t) => {
  const f = vaultCommandFixture(t);
  assert.equal(await install(f), 0);
  const first = f.readEnrollment().instances[0].accessDigest;
  assert.match(first, /^[0-9a-f]{64}$/);
  assert.equal(await install(f), 0);
  const [entry] = f.readEnrollment().instances;
  assert.equal(entry.accessDigest, first);
  assert.equal(fs.readdirSync(path.join(f.dataDir, "vault-access")).length, 1);
});

test("an instance whose folder is missing or not its user's keeps its entry", async (t) => {
  const f = vaultCommandFixture(t);
  const old = randomBytes(32).toString("hex");
  const missing = enrolled(f, path.join(f.root, "gone"), { accessDigest: old });
  const foreignDir = dataFolder(f, "foreign");
  const foreign = enrolled(f, foreignDir);
  writeEnrollment(f, [missing, foreign]);
  const realStat = f.options.fs.statSync;
  f.options.fs.statSync = (target, ...rest) => {
    const stat = realStat(target, ...rest);
    return target === foreignDir ? Object.assign(stat, { uid: f.uid + 1 }) : stat;
  };
  assert.equal(await install(f), 0);
  const entries = byId(f);
  assert.deepEqual(entries[missing.instanceId], missing);
  assert.deepEqual(entries[foreign.instanceId], foreign);
  assert.equal(fs.existsSync(path.join(foreignDir, "vault-access")), false);
  const lines = f.output().split("\n");
  assert.ok(
    lines.includes(
      `instance ${missing.instanceId}: access key not registered (data directory missing)`,
    ),
  );
  assert.ok(
    lines.includes(
      `instance ${foreign.instanceId}: access key not registered (data directory not owned by uid ${f.uid})`,
    ),
  );
  assert.match(f.output(), /^Access keys registered for 1 of 3 instances\.$/m);
  assert.equal(f.output().includes(old), false);
});

test("registerAccessDigests reads as the instance's user and skips an unusable key", (t) => {
  const f = vaultCommandFixture(t);
  const good = enrolled(f, dataFolder(f, "good"));
  const badDir = dataFolder(f, "bad");
  fs.mkdirSync(path.join(badDir, "vault-access"), { mode: 0o700 });
  fs.chmodSync(path.join(badDir, "vault-access"), 0o755);
  const old = randomBytes(32).toString("hex");
  const bad = enrolled(f, badDir, { accessDigest: old });
  const data = { version: 1, instances: [good, bad, null] };
  const owners = [];
  const result = registerAccessDigests(f.options, data, {
    asUser: (owner, action) => {
      owners.push(owner);
      return action();
    },
  });
  assert.deepEqual(result, { registered: 1, skipped: 1 });
  assert.deepEqual(owners, [
    { uid: f.uid, gid: f.gid },
    { uid: f.uid, gid: f.gid },
  ]);
  assert.equal(good.accessDigest, accessDigest(readAccessKey(good.dataDir)));
  assert.equal(bad.accessDigest, old);
  assert.deepEqual(f.lines, [
    `instance ${bad.instanceId}: access key not registered (key file unusable: folder-mode)`,
  ]);
});

test("registerAccessDigests skips an instance whose group is unknown", (t) => {
  const f = vaultCommandFixture(t);
  const entry = enrolled(f, dataFolder(f, "nogroup"));
  f.options.run = () => {
    throw new Error("id: no such user");
  };
  const data = { version: 1, instances: [entry] };
  assert.deepEqual(registerAccessDigests(f.options, data), { registered: 0, skipped: 1 });
  assert.equal(entry.accessDigest, undefined);
  assert.deepEqual(f.lines, [
    `instance ${entry.instanceId}: access key not registered (no group for uid ${f.uid})`,
  ]);
});

test("status says whether an instance's access key is registered", () => {
  const instance = {
    uid: 501,
    dataDir: "/data",
    instanceId: randomUUID(),
    socket: "/run/v.sock",
    socketPresent: true,
    checked: true,
    reachable: true,
    protocolVersion: 10,
  };
  const status = {
    platform: "linux",
    serviceFile: "/s",
    serviceInstalled: true,
    enrollmentFile: "/e",
    enrollmentPresent: true,
    enrollmentValid: true,
    enrollmentTrusted: true,
  };
  const lines = (accessKeyRegistered, accessKeyKnown = null) =>
    formatStatus({
      ...status,
      instances: [{ ...instance, accessKeyRegistered, accessKeyKnown }],
    }).split("\n");
  assert.ok(lines(true).includes("    access key       registered"));
  assert.ok(
    lines(true, true).includes(
      "    access key       registered, known to the running vault",
    ),
  );
  // Registered, but the daemon was not restarted with it.
  assert.ok(
    lines(true, false).includes(
      "    access key       registered, NOT known to the running vault (run install again)",
    ),
  );
  assert.ok(lines(false).includes("    access key       not registered"));
  assert.ok(lines(false, false).includes("    access key       not registered"));
});
