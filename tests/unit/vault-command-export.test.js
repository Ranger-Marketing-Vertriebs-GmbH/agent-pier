// `vault.mjs export` against real key files: keys are created through the server's key
// store in vault mode while the real daemon runs (unprivileged), the daemon stops, and
// export writes them back as identity files that sign in file mode.
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { execFileSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import test from "node:test";
import ssh2 from "ssh2";
import { createKeyBackend } from "../../server/features/ssh/key-backend.js";
import { createFileKeyBackend } from "../../server/features/ssh/key-backend-file.js";
import { WireReader } from "../../server/features/ssh/ssh-agent-protocol.js";
import { SshAccessStore } from "../../server/features/ssh/ssh-access-store.js";
import { SshCatalog } from "../../server/features/ssh/ssh-catalog.js";
import { VaultClient } from "../../server/features/ssh/vault-client.js";
import { readEnrollment } from "../../server/features/ssh/vault-enrollment.js";
import { runVaultCommand } from "../../scripts/vault.mjs";
import { vaultCommandFixture } from "../helpers/vault-command-fixture.js";

const exportArgs = (f) => ["export", "--data-dir", f.dataDir];

function keyPair(root, name) {
  const file = path.join(root, name);
  execFileSync("ssh-keygen", ["-q", "-t", "ed25519", "-N", "", "-f", file]);
  return fs.readFileSync(file, "utf8");
}

/** Installs, creates two catalog keys (one of them twice) and an orphan, stops the vault. */
async function enrolledWithKeys(t, { orphan = false, platform = "linux" } = {}) {
  const f = vaultCommandFixture(t, { platform });
  assert.equal(
    await runVaultCommand(
      ["install", "--user", "alice", "--data-dir", f.dataDir],
      f.options,
    ),
    0,
  );
  const enrollment = readEnrollment({ dataDir: f.dataDir, file: f.paths.enrollmentFile });
  const keyBackend = createKeyBackend({ dataDir: f.dataDir, enrollment });
  const catalog = new SshCatalog({ dataDir: f.dataDir });
  catalog.migrate();
  const store = new SshAccessStore({ dataDir: f.dataDir, catalog, keyBackend });
  const generated = await store.keyStore.create({ name: "Generated" });
  const imported = keyPair(f.root, "imported");
  const first = await store.keyStore.create({ name: "First", privateKey: imported });
  const second = await store.keyStore.create({ name: "Second", privateKey: imported });
  let orphanKey = null;
  if (orphan) {
    const text = keyPair(f.root, "orphan");
    orphanKey = await new VaultClient({ socket: enrollment.socket }).importKey(text);
  }
  await f.stopDaemon();
  const keyFolder = path.join(f.paths.stateDir, String(f.uid), enrollment.instanceId);
  return { f, enrollment, keys: [generated, first, second], orphanKey, keyFolder };
}

async function assertSignsFromFile(dataDir, key) {
  const backend = createFileKeyBackend({ dataDir });
  const data = Buffer.from(`sign as ${key.id}`);
  const reply = new WireReader(await backend.sign(key, data, 0));
  assert.equal(reply.text(), "ssh-ed25519");
  assert.equal(ssh2.utils.parseKey(key.publicKey).verify(data, reply.string()), true);
}

const serviceCalls = (f) =>
  f.calls
    .map((call) => call.join(" "))
    .filter((call) => /^(systemctl|launchctl)/.test(call));
const stopThenStart = [
  "systemctl stop dev.agentpier.vault.service",
  "systemctl start dev.agentpier.vault.service",
];

const identity = (f, id) => path.join(f.dataDir, "ssh", "identities", id, "identity");

test("export restores key files with the catalog's key ids and unenrolls", async (t) => {
  const { f, keys, keyFolder } = await enrolledWithKeys(t);
  assert.equal(fs.readdirSync(keyFolder).filter((n) => n.endsWith(".key")).length, 2);
  f.calls.length = 0;
  f.lines.length = 0;
  assert.equal(await runVaultCommand(exportArgs(f), f.options), 0);
  for (const key of keys) {
    const file = identity(f, key.id);
    const stat = fs.lstatSync(file);
    assert.ok(stat.isFile());
    assert.equal(stat.mode & 0o777, 0o600);
    assert.equal(fs.statSync(path.dirname(file)).mode & 0o777, 0o700);
    await assertSignsFromFile(f.dataDir, key);
  }
  assert.deepEqual(f.readEnrollment().instances, []);
  assert.equal(fs.existsSync(keyFolder), false);
  assert.equal(fs.existsSync(path.join(f.dataDir, "ssh", "vault-export-orphans")), false);
  assert.deepEqual(serviceCalls(f), stopThenStart);
  assert.match(f.output(), /other enrolled AgentPier instances cannot use their keys/);
  assert.match(f.output(), /Restart AgentPier\./);
  // The server now reads no enrollment and uses its files again.
  assert.equal(
    readEnrollment({ dataDir: f.dataDir, file: f.paths.enrollmentFile }),
    null,
  );
  await f.stopDaemon();

  f.lines.length = 0;
  assert.equal(
    await runVaultCommand(exportArgs(f), f.options),
    0,
    "a second run is harmless",
  );
  assert.match(f.output(), /not enrolled/);
});

test("export writes vault keys without a catalog row to vault-export-orphans", async (t) => {
  const { f, orphanKey } = await enrolledWithKeys(t, { orphan: true });
  assert.equal(await runVaultCommand(exportArgs(f), f.options), 0);
  await f.stopDaemon();
  const blob = Buffer.from(orphanKey.split(" ")[1], "base64");
  const name = `${createHash("sha256").update(blob).digest("hex")}.key`;
  const file = path.join(f.dataDir, "ssh", "vault-export-orphans", name);
  assert.equal(fs.statSync(file).mode & 0o777, 0o600);
  assert.equal(fs.statSync(path.dirname(file)).mode & 0o777, 0o700);
  const parsed = ssh2.utils.parseKey(fs.readFileSync(file, "utf8"));
  assert.equal(`${parsed.type} ${parsed.getPublicSSH().toString("base64")}`, orphanKey);
  assert.ok(f.output().includes(file));
});

test("export refuses a symlinked identity target and changes nothing in the vault", async (t) => {
  const { f, keys, keyFolder } = await enrolledWithKeys(t);
  const elsewhere = path.join(f.root, "elsewhere");
  fs.writeFileSync(elsewhere, "untouched");
  fs.symlinkSync(elsewhere, identity(f, keys[1].id));
  const before = fs.readFileSync(f.paths.enrollmentFile, "utf8");
  f.calls.length = 0;
  await assert.rejects(runVaultCommand(exportArgs(f), f.options), (error) => {
    assert.match(error.message, /symlink/);
    assert.match(error.message, /unchanged/);
    return true;
  });
  assert.equal(fs.readFileSync(elsewhere, "utf8"), "untouched");
  assert.deepEqual(serviceCalls(f), stopThenStart, "the vault is started again");
  assert.equal(fs.readFileSync(f.paths.enrollmentFile, "utf8"), before);
  assert.equal(fs.readdirSync(keyFolder).filter((n) => n.endsWith(".key")).length, 2);
});

test("a failure while writing the second key leaves enrollment and vault untouched", async (t) => {
  const { f, keyFolder } = await enrolledWithKeys(t);
  const before = fs.readFileSync(f.paths.enrollmentFile, "utf8");
  const keysBefore = fs.readdirSync(keyFolder).sort();
  let writes = 0;
  const openSync = f.options.fs.openSync;
  f.options.fs = {
    ...f.options.fs,
    openSync(file, flags, mode) {
      if (String(file).endsWith("/identity") && ++writes === 2)
        throw Object.assign(new Error("disk full"), { code: "ENOSPC" });
      return openSync(file, flags, mode);
    },
  };
  f.calls.length = 0;
  await assert.rejects(runVaultCommand(exportArgs(f), f.options), (error) => {
    assert.match(error.message, /may already be written/);
    return true;
  });
  assert.equal(fs.readFileSync(f.paths.enrollmentFile, "utf8"), before);
  assert.deepEqual(fs.readdirSync(keyFolder).sort(), keysBefore);
  assert.deepEqual(serviceCalls(f), stopThenStart, "the vault is started again");
});

test("export on macOS boots the daemon out and back in", async (t) => {
  const { f, keys } = await enrolledWithKeys(t, { platform: "darwin" });
  f.calls.length = 0;
  assert.equal(await runVaultCommand(exportArgs(f), f.options), 0);
  assert.deepEqual(serviceCalls(f), [
    "launchctl bootout system/dev.agentpier.vault",
    // The fixture's bootout fails as a real one does for an unloaded daemon; print
    // confirms the daemon is gone.
    "launchctl print system/dev.agentpier.vault",
    `launchctl bootstrap system ${f.paths.serviceFile}`,
  ]);
  for (const key of keys) assert.ok(fs.existsSync(identity(f, key.id)));
  await f.stopDaemon();
});

test("export succeeds with a warning when the vault does not start again", async (t) => {
  const { f, keys } = await enrolledWithKeys(t);
  f.failing.add("systemctl start dev.agentpier.vault.service");
  f.calls.length = 0;
  assert.equal(await runVaultCommand(exportArgs(f), f.options), 0);
  assert.deepEqual(serviceCalls(f), stopThenStart);
  assert.match(f.output(), /did not start again/);
  assert.match(f.output(), /sudo systemctl start dev\.agentpier\.vault\.service/);
  for (const key of keys) assert.ok(fs.existsSync(identity(f, key.id)));
  assert.deepEqual(f.readEnrollment().instances, []);
});

test("export goes on when stopping fails because the vault is not running", async (t) => {
  // As on a host where the unit was never loaded: stop fails, is-active says inactive.
  const { f, keys, keyFolder } = await enrolledWithKeys(t);
  f.failing.add("systemctl stop dev.agentpier.vault.service");
  f.calls.length = 0;
  assert.equal(await runVaultCommand(exportArgs(f), f.options), 0);
  assert.deepEqual(serviceCalls(f), [
    "systemctl stop dev.agentpier.vault.service",
    "systemctl is-active dev.agentpier.vault.service",
    "systemctl start dev.agentpier.vault.service",
  ]);
  for (const key of keys) assert.ok(fs.existsSync(identity(f, key.id)));
  assert.deepEqual(f.readEnrollment().instances, []);
  assert.equal(fs.existsSync(keyFolder), false);
  await f.stopDaemon();
});

test("export aborts unchanged when stopping fails while the vault is active", async (t) => {
  const { f, keys, keyFolder } = await enrolledWithKeys(t);
  f.failing.add("systemctl stop dev.agentpier.vault.service");
  f.answers.set("systemctl is-active dev.agentpier.vault.service", "active\n");
  const before = fs.readFileSync(f.paths.enrollmentFile, "utf8");
  const keysBefore = fs.readdirSync(keyFolder).sort();
  f.calls.length = 0;
  await assert.rejects(runVaultCommand(exportArgs(f), f.options), /stop/);
  assert.deepEqual(serviceCalls(f), [
    "systemctl stop dev.agentpier.vault.service",
    "systemctl is-active dev.agentpier.vault.service",
  ]);
  assert.equal(fs.readFileSync(f.paths.enrollmentFile, "utf8"), before);
  assert.deepEqual(fs.readdirSync(keyFolder).sort(), keysBefore);
  for (const key of keys) assert.equal(fs.existsSync(identity(f, key.id)), false);
});

const runWith = (f, override) => {
  const run = f.options.run;
  f.options.run = (command, args, ...rest) => {
    const answer = override([command, ...args].join(" "));
    return answer === undefined ? run(command, args, ...rest) : answer;
  };
};
const exitWith = (status, stdout) =>
  Object.assign(new Error("exit"), { status, stdout, stderr: "" });

for (const [state, goesOn] of [
  ["failed", true],
  ["unknown", true],
  ["activating", false],
  ["deactivating", false],
  ["reloading", false],
])
  test(`a failed stop with is-active "${state}" ${goesOn ? "counts as stopped" : "aborts"}`, async (t) => {
    const { f, keys, keyFolder } = await enrolledWithKeys(t);
    f.failing.add("systemctl stop dev.agentpier.vault.service");
    runWith(f, (call) => {
      if (call === "systemctl is-active dev.agentpier.vault.service")
        throw exitWith(state === "reloading" ? 0 : 3, `${state}\n`);
    });
    const before = fs.readFileSync(f.paths.enrollmentFile, "utf8");
    if (goesOn) {
      assert.equal(await runVaultCommand(exportArgs(f), f.options), 0);
      for (const key of keys) assert.ok(fs.existsSync(identity(f, key.id)));
      await f.stopDaemon();
      return;
    }
    await assert.rejects(runVaultCommand(exportArgs(f), f.options), /failed/);
    assert.equal(fs.readFileSync(f.paths.enrollmentFile, "utf8"), before);
    assert.equal(fs.readdirSync(keyFolder).filter((n) => n.endsWith(".key")).length, 2);
  });

test("a failed stop counts as stopped when systemd itself is gone", async (t) => {
  const { f, keys } = await enrolledWithKeys(t);
  f.failing.add("systemctl stop dev.agentpier.vault.service");
  runWith(f, (call) => {
    if (call === "systemctl is-active dev.agentpier.vault.service")
      throw Object.assign(new Error("spawn systemctl ENOENT"), { code: "ENOENT" });
  });
  assert.equal(await runVaultCommand(exportArgs(f), f.options), 0);
  for (const key of keys) assert.ok(fs.existsSync(identity(f, key.id)));
  await f.stopDaemon();
});

test("export on macOS aborts unchanged when bootout fails and the daemon is still loaded", async (t) => {
  const { f, keyFolder } = await enrolledWithKeys(t, { platform: "darwin" });
  runWith(f, (call) => {
    if (call === "launchctl bootout system/dev.agentpier.vault") throw exitWith(5, "");
    if (call === "launchctl print system/dev.agentpier.vault") return "state = running\n";
  });
  const before = fs.readFileSync(f.paths.enrollmentFile, "utf8");
  f.calls.length = 0;
  await assert.rejects(runVaultCommand(exportArgs(f), f.options), /exit/);
  assert.equal(fs.readFileSync(f.paths.enrollmentFile, "utf8"), before);
  assert.equal(fs.readdirSync(keyFolder).filter((n) => n.endsWith(".key")).length, 2);
});

test("export keeps a different existing identity file aside and leaves an identical one", async (t) => {
  const { f, keys } = await enrolledWithKeys(t);
  const other = keyPair(f.root, "other");
  // keys[0] has a stale file holding another key; keys[1] already holds its own key.
  fs.writeFileSync(identity(f, keys[0].id), other, { mode: 0o600 });
  const vaultText = fs
    .readdirSync(path.join(f.paths.stateDir, String(f.uid)), { recursive: true })
    .map((name) => path.join(f.paths.stateDir, String(f.uid), name))
    .filter((file) => file.endsWith(".key"))
    .map((file) => fs.readFileSync(file, "utf8"))
    .find(
      (text) =>
        ssh2.utils.parseKey(text).getPublicSSH().toString("base64") ===
        keys[1].publicKey.split(" ")[1],
    );
  fs.writeFileSync(identity(f, keys[1].id), vaultText, { mode: 0o600 });
  const identicalBefore = fs.statSync(identity(f, keys[1].id)).ino;
  assert.equal(await runVaultCommand(exportArgs(f), f.options), 0);
  await f.stopDaemon();
  const folder = path.dirname(identity(f, keys[0].id));
  const aside = fs
    .readdirSync(folder)
    .filter((name) => name.startsWith("identity.before-export-"));
  assert.equal(aside.length, 1);
  assert.equal(fs.readFileSync(path.join(folder, aside[0]), "utf8"), other);
  assert.equal(fs.statSync(path.join(folder, aside[0])).mode & 0o777, 0o600);
  assert.ok(f.output().includes(path.join(folder, aside[0])));
  await assertSignsFromFile(f.dataDir, keys[0]);
  assert.equal(fs.statSync(identity(f, keys[1].id)).ino, identicalBefore);
  assert.equal(
    fs
      .readdirSync(path.dirname(identity(f, keys[1].id)))
      .some((n) => n.includes("before-export")),
    false,
  );
});

test("export makes newly created folders durable in their parents", async (t) => {
  const { f, keys } = await enrolledWithKeys(t, { orphan: true });
  fs.rmSync(path.dirname(identity(f, keys[0].id)), { recursive: true });
  const synced = [];
  const { fsyncSync, openSync } = f.options.fs;
  const directories = new Map();
  f.options.fs = {
    ...f.options.fs,
    openSync(file, flags, mode) {
      const descriptor = openSync(file, flags, mode);
      if (flags === "r") directories.set(descriptor, String(file));
      return descriptor;
    },
    fsyncSync(descriptor) {
      if (directories.has(descriptor)) synced.push(directories.get(descriptor));
      return fsyncSync(descriptor);
    },
  };
  assert.equal(await runVaultCommand(exportArgs(f), f.options), 0);
  await f.stopDaemon();
  const real = fs.realpathSync(f.dataDir);
  for (const parent of [
    path.join(real, "ssh", "identities"),
    path.join(real, "ssh"),
    path.join(real, "ssh", "identities", keys[0].id),
    path.join(real, "ssh", "vault-export-orphans"),
  ])
    assert.ok(synced.includes(parent), `${parent} was synced: ${synced.join(", ")}`);
});

test("export matches the stored data directory as text and never resolves it", async (t) => {
  const { f, keys } = await enrolledWithKeys(t);
  const resolved = [];
  const { realpathSync } = f.options.fs;
  f.options.fs = {
    ...f.options.fs,
    realpathSync(target) {
      resolved.push(String(target));
      return realpathSync(target);
    },
  };
  const link = path.join(f.root, "data-link");
  fs.symlinkSync(f.dataDir, link);
  assert.equal(await runVaultCommand(["export", "--data-dir", link], f.options), 0);
  await f.stopDaemon();
  assert.deepEqual(resolved, [link]);
  for (const key of keys) assert.ok(fs.existsSync(identity(f, key.id)));
});

test("export of a deleted OS user gives the files the data directory's group", async (t) => {
  const { f, keys } = await enrolledWithKeys(t);
  runWith(f, (call) => {
    if (call.startsWith("id -g ")) throw exitWith(1, "");
  });
  const owners = [];
  f.options.asUser = (owner, action) => {
    owners.push(owner);
    return action();
  };
  assert.equal(await runVaultCommand(exportArgs(f), f.options), 0);
  await f.stopDaemon();
  const gid = fs.statSync(f.dataDir).gid;
  assert.deepEqual(owners, [{ uid: f.uid, gid }]);
  assert.match(
    f.output(),
    new RegExp(`no user with uid ${f.uid} exists any more.*gid ${gid}`),
  );
  for (const key of keys) assert.ok(fs.existsSync(identity(f, key.id)));
});

// Reports `uid` as the owner of `target` (lstat, so a link itself or a real directory).
function ownedBy(f, target, uid) {
  const { lstatSync } = f.options.fs;
  f.options.fs = {
    ...f.options.fs,
    lstatSync(file, ...rest) {
      const stat = lstatSync(file, ...rest);
      if (String(file) !== target) return stat;
      return Object.assign(Object.create(Object.getPrototypeOf(stat)), stat, { uid });
    },
  };
}

function assertUnchanged(f, { keyFolder, keys }, before) {
  assert.deepEqual(serviceCalls(f), [], "the vault was not stopped");
  assert.deepEqual(f.readEnrollment(), before);
  assert.equal(fs.readdirSync(keyFolder).filter((n) => n.endsWith(".key")).length, 2);
  for (const key of keys) assert.equal(fs.existsSync(identity(f, key.id)), false);
}

test("export refuses a data directory the enrolled user does not own and changes nothing", async (t) => {
  const enrolled = await enrolledWithKeys(t);
  const { f } = enrolled;
  const before = f.readEnrollment();
  ownedBy(f, fs.realpathSync(f.dataDir), f.uid + 1);
  f.calls.length = 0;
  await assert.rejects(
    runVaultCommand(exportArgs(f), f.options),
    new RegExp(`is not a directory owned by uid ${f.uid}; nothing was changed`),
  );
  assertUnchanged(f, enrolled, before);
});

test("export refuses a data directory reached through another user's link", async (t) => {
  const enrolled = await enrolledWithKeys(t);
  const { f } = enrolled;
  const before = f.readEnrollment();
  // Another user's link to the enrolled directory: exporting through it would
  // unenroll an instance that is not the link owner's.
  const link = path.join(f.root, "someone-elses-data");
  fs.symlinkSync(f.dataDir, link);
  ownedBy(f, link, f.uid + 1);
  f.calls.length = 0;
  await assert.rejects(
    runVaultCommand(["export", "--data-dir", link], f.options),
    new RegExp(`${link} is a link owned by uid ${f.uid + 1}`),
  );
  assertUnchanged(f, enrolled, before);
});
