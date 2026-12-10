import assert from "node:assert/strict";
import { spawn } from "node:child_process";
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
function assertUnusable(dir, fn = () => readAccessKey(dir)) {
  const content = (() => {
    try {
      return fs.readFileSync(accessKeyFile(dir), "utf8");
    } catch {
      return null;
    }
  })();
  assert.throws(fn, (error) => {
    assert.equal(error.code, "VAULT_ACCESS_KEY_UNUSABLE");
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
  assertUnusable(dataDir(t));
});

test("a symlinked key file is refused", (t) => {
  const dir = dataDir(t);
  const elsewhere = path.join(dir, "elsewhere");
  fs.writeFileSync(elsewhere, randomBytes(32).toString("base64url"), { mode: 0o600 });
  fs.mkdirSync(accessKeyFolder(dir), { mode: 0o700 });
  fs.symlinkSync(elsewhere, accessKeyFile(dir));
  assertUnusable(dir);
  assertUnusable(dir, () => ensureAccessKey(dir));
});

test("a symlinked key folder is refused", (t) => {
  const dir = dataDir(t);
  const real = path.join(dir, "real");
  fs.mkdirSync(real, { mode: 0o700 });
  fs.writeFileSync(path.join(real, "key"), randomBytes(32).toString("base64url"), {
    mode: 0o600,
  });
  fs.symlinkSync(real, accessKeyFolder(dir));
  assertUnusable(dir);
  assertUnusable(dir, () => ensureAccessKey(dir));
});

test("a key file of mode 0644 is refused", (t) => {
  const dir = dataDir(t);
  ensureAccessKey(dir);
  fs.chmodSync(accessKeyFile(dir), 0o644);
  assertUnusable(dir);
});

test("a key folder of mode 0755 is refused", (t) => {
  const dir = dataDir(t);
  ensureAccessKey(dir);
  fs.chmodSync(accessKeyFolder(dir), 0o755);
  assertUnusable(dir);
});

test("a key file of 44 bytes is refused", (t) => {
  const dir = dataDir(t);
  const key = ensureAccessKey(dir);
  fs.writeFileSync(accessKeyFile(dir), `${key}\n`);
  assertUnusable(dir);
});

test("a key file of 43 bytes outside the alphabet is refused", (t) => {
  const dir = dataDir(t);
  ensureAccessKey(dir);
  fs.writeFileSync(accessKeyFile(dir), "=".repeat(43));
  assertUnusable(dir);
});

test("a key file owned by another uid is refused", (t) => {
  const dir = dataDir(t);
  ensureAccessKey(dir);
  assertUnusable(dir, () => readAccessKey(dir, { uid: process.geteuid() + 1 }));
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
