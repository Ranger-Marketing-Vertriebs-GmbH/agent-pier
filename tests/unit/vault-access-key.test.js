import assert from "node:assert/strict";
import { execFileSync, spawn } from "node:child_process";
import { randomBytes } from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import test from "node:test";
import {
  accessKeyFile,
  accessKeyFolder,
  ensureAccessKey,
  readAccessKey,
} from "../../server/features/ssh/vault-access-key.js";
import { validAccessKey } from "../../server/features/ssh/vault-access-wire.js";

const moduleUrl = new URL(
  "../../server/features/ssh/vault-access-key.js",
  import.meta.url,
).href;

function dataDir(t) {
  const dir = fs.mkdtempSync("/tmp/apv-");
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  return dir;
}

// Asserts the call refuses with the unusable code and names no path or content.
function assertUnusable(dir, reason, fn = () => readAccessKey(dir)) {
  const content = (() => {
    try {
      // Never open a FIFO here: the read would block.
      if (!fs.lstatSync(accessKeyFile(dir)).isFile()) return null;
      return fs.readFileSync(accessKeyFile(dir), "utf8");
    } catch {
      return null;
    }
  })();
  assert.throws(fn, (error) => {
    assert.equal(error.code, "VAULT_ACCESS_KEY_UNUSABLE");
    assert.equal(error.reason, reason);
    assert.ok(!error.message.includes(dir));
    if (content) assert.ok(!String(error.stack).includes(content.trim()));
    return true;
  });
}

test("ensureAccessKey creates a 0700 folder and a 0600 file of 43 characters", (t) => {
  const dir = dataDir(t);
  const key = ensureAccessKey(dir);
  assert.ok(validAccessKey(key));
  assert.equal(accessKeyFolder(dir), path.join(dir, "vault-access"));
  assert.equal(accessKeyFile(dir), path.join(dir, "vault-access", "key"));
  assert.equal(fs.statSync(accessKeyFolder(dir)).mode & 0o777, 0o700);
  const stat = fs.statSync(accessKeyFile(dir));
  assert.equal(stat.mode & 0o777, 0o600);
  assert.equal(stat.size, 43);
  assert.equal(fs.readFileSync(accessKeyFile(dir), "utf8"), key);
  assert.deepEqual(fs.readdirSync(accessKeyFolder(dir)), ["key"], "no temp file left");
});

test("a second call returns the same key", (t) => {
  const dir = dataDir(t);
  const key = ensureAccessKey(dir);
  assert.equal(ensureAccessKey(dir), key);
  assert.equal(readAccessKey(dir), key);
});

test("readAccessKey refuses a missing file", (t) => {
  assertUnusable(dataDir(t), "folder-missing");
});

test("a symlinked key file is refused", (t) => {
  const dir = dataDir(t);
  const elsewhere = path.join(dir, "elsewhere");
  fs.writeFileSync(elsewhere, randomBytes(32).toString("base64url"), { mode: 0o600 });
  fs.mkdirSync(accessKeyFolder(dir), { mode: 0o700 });
  fs.symlinkSync(elsewhere, accessKeyFile(dir));
  assertUnusable(dir, "file-type");
  assertUnusable(dir, "file-type", () => ensureAccessKey(dir));
});

test("a symlinked key folder is refused", (t) => {
  const dir = dataDir(t);
  const real = path.join(dir, "real");
  fs.mkdirSync(real, { mode: 0o700 });
  fs.writeFileSync(path.join(real, "key"), randomBytes(32).toString("base64url"), {
    mode: 0o600,
  });
  fs.symlinkSync(real, accessKeyFolder(dir));
  assertUnusable(dir, "folder-type");
  assertUnusable(dir, "folder-type", () => ensureAccessKey(dir));
});

test("a key file of mode 0644 is refused", (t) => {
  const dir = dataDir(t);
  ensureAccessKey(dir);
  fs.chmodSync(accessKeyFile(dir), 0o644);
  assertUnusable(dir, "file-mode");
});

test("a key folder of mode 0755 is refused", (t) => {
  const dir = dataDir(t);
  ensureAccessKey(dir);
  fs.chmodSync(accessKeyFolder(dir), 0o755);
  assertUnusable(dir, "folder-mode");
  assertUnusable(dir, "folder-mode", () => ensureAccessKey(dir));
  assert.equal(fs.statSync(accessKeyFolder(dir)).mode & 0o777, 0o755, "left as found");
});

test("a key file of 44 bytes is refused", (t) => {
  const dir = dataDir(t);
  const key = ensureAccessKey(dir);
  fs.writeFileSync(accessKeyFile(dir), `${key}\n`);
  assertUnusable(dir, "file-length");
});

test("a key file of 43 bytes outside the alphabet is refused", (t) => {
  const dir = dataDir(t);
  ensureAccessKey(dir);
  fs.writeFileSync(accessKeyFile(dir), "=".repeat(43));
  assertUnusable(dir, "file-alphabet");
});

test("a key file owned by another uid is refused", (t) => {
  const dir = dataDir(t);
  ensureAccessKey(dir);
  assertUnusable(dir, "folder-owner", () =>
    readAccessKey(dir, { uid: process.geteuid() + 1 }),
  );
});

test("a FIFO at the key path is refused without blocking", (t) => {
  const dir = dataDir(t);
  fs.mkdirSync(accessKeyFolder(dir), { mode: 0o700 });
  execFileSync("mkfifo", ["-m", "600", accessKeyFile(dir)]);
  assertUnusable(dir, "file-type");
  assertUnusable(dir, "file-type", () => ensureAccessKey(dir));
});

test("the key is made 0700/0600 under a restrictive or loose umask", (t) => {
  const previous = process.umask(0o077);
  try {
    const dir = dataDir(t);
    ensureAccessKey(dir);
    assert.equal(fs.statSync(accessKeyFolder(dir)).mode & 0o777, 0o700);
    assert.equal(fs.statSync(accessKeyFile(dir)).mode & 0o777, 0o600);
    process.umask(0o000);
    const loose = dataDir(t);
    ensureAccessKey(loose);
    assert.equal(fs.statSync(accessKeyFolder(loose)).mode & 0o777, 0o700);
    assert.equal(fs.statSync(accessKeyFile(loose)).mode & 0o777, 0o600);
  } finally {
    process.umask(previous);
  }
});

test("two concurrent ensureAccessKey processes end with one key", async (t) => {
  const dir = dataDir(t);
  const script = `import { ensureAccessKey } from ${JSON.stringify(moduleUrl)};
process.stdout.write(ensureAccessKey(process.argv[1]).length === 43 ? "ok" : "bad");`;
  const run = () =>
    new Promise((resolve, reject) => {
      const child = spawn(process.execPath, ["--input-type=module", "-e", script, dir], {
        stdio: ["ignore", "pipe", "pipe"],
      });
      let out = "";
      child.stdout.on("data", (chunk) => (out += chunk));
      child.on("error", reject);
      child.on("close", (code) => resolve({ code, out }));
    });
  const results = await Promise.all([run(), run(), run(), run()]);
  for (const result of results) assert.deepEqual(result, { code: 0, out: "ok" });
  assert.deepEqual(fs.readdirSync(accessKeyFolder(dir)), ["key"]);
  assert.ok(validAccessKey(readAccessKey(dir)));
});
