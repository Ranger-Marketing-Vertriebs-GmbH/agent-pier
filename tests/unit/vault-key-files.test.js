import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { appendAudit } from "../../vault/audit.mjs";
import { KeyFiles, nameOf } from "../../vault/key-files.mjs";
import ssh2 from "ssh2";

const folder = fs.mkdtempSync(path.join(os.tmpdir(), "agentpier-vault-keys-"));
process.on("exit", () => fs.rmSync(folder, { recursive: true, force: true }));

function keyPair(name, args) {
  const file = path.join(folder, name);
  execFileSync("ssh-keygen", ["-q", "-t", ...args, "-f", file]);
  return {
    privateText: fs.readFileSync(file, "utf8"),
    publicKey: fs
      .readFileSync(`${file}.pub`, "utf8")
      .trim()
      .split(" ")
      .slice(0, 2)
      .join(" "),
  };
}

const ed25519 = keyPair("ed", ["ed25519", "-N", ""]);
const rsa = keyPair("rsa", ["rsa", "-b", "2048", "-N", ""]);
const ecdsa = keyPair("ec", ["ecdsa", "-b", "256", "-N", ""]);
const encrypted = keyPair("enc", ["ed25519", "-N", "secret"]);

const nameOfPublic = (pair) => nameOf(ssh2.utils.parseKey(pair.publicKey).getPublicSSH());

function instance(name) {
  return new KeyFiles({ root: path.join(folder, name, "instance") });
}

test("put stores a key once and returns its public half", () => {
  const keys = instance("put");
  const first = keys.put(ed25519.privateText);
  const second = keys.put(ed25519.privateText);
  assert.equal(first.publicKey, ed25519.publicKey);
  assert.ok(first.blob.equals(second.blob));
  const root = path.join(folder, "put", "instance");
  const files = fs.readdirSync(root);
  assert.equal(files.length, 1);
  assert.equal(fs.statSync(path.join(root, files[0])).mode & 0o777, 0o600);
  assert.equal(fs.statSync(root).mode & 0o777, 0o700);
});

test("put repairs a truncated or empty file of the same key", () => {
  const keys = instance("repair");
  const root = path.join(folder, "repair", "instance");
  const { blob } = keys.put(ed25519.privateText);
  const [name] = fs.readdirSync(root);
  for (const broken of ["", ed25519.privateText.slice(0, 40), rsa.privateText]) {
    fs.writeFileSync(path.join(root, name), broken);
    assert.equal(keys.read(blob), broken);
    assert.equal(keys.list().length, broken === rsa.privateText ? 1 : 0);
    assert.equal(keys.put(ed25519.privateText).publicKey, ed25519.publicKey);
    assert.equal(keys.read(blob), ed25519.privateText);
    assert.deepEqual(
      keys.list().map((entry) => entry.publicKey),
      [ed25519.publicKey],
    );
    assert.deepEqual(fs.readdirSync(root), [name]);
    assert.equal(fs.statSync(path.join(root, name)).mode & 0o777, 0o600);
  }
});

test("put leaves an intact file of the same key untouched", () => {
  const keys = instance("intact");
  const root = path.join(folder, "intact", "instance");
  keys.put(ed25519.privateText);
  const [name] = fs.readdirSync(root);
  const before = fs.statSync(path.join(root, name));
  keys.put(ed25519.privateText.replace(/\n/g, "\r\n"));
  const after = fs.statSync(path.join(root, name));
  assert.equal(after.ino, before.ino);
  assert.equal(fs.readFileSync(path.join(root, name), "utf8"), ed25519.privateText);
});

test("put refuses an encrypted or malformed key", () => {
  const keys = instance("refuse");
  for (const text of [encrypted.privateText, "not a key", "", ed25519.publicKey]) {
    assert.throws(
      () => keys.put(text),
      (error) =>
        error.code === "VAULT_KEY_UNSUPPORTED" && !error.message.includes(text || "\0"),
    );
  }
  assert.deepEqual(fs.readdirSync(path.join(folder, "refuse", "instance")), []);
});

// An OpenSSH Ed25519 file states its public half twice (the outer public key and the
// private section's copy); ssh2 trusts the copy. This builds a file that names
// another key's public half while holding this key's seed.
function swappedPublicHalf(text, otherPublicKey) {
  const lines = text.trim().split("\n");
  const body = Buffer.from(lines.slice(1, -1).join(""), "base64");
  const own = Buffer.from(ed25519.publicKey.split(" ")[1], "base64").subarray(-32);
  const other = Buffer.from(otherPublicKey.split(" ")[1], "base64").subarray(-32);
  let at = body.indexOf(own);
  assert.notEqual(at, -1);
  while (at !== -1) {
    other.copy(body, at);
    at = body.indexOf(own, at + 32);
  }
  const base64 = body
    .toString("base64")
    .match(/.{1,70}/g)
    .join("\n");
  return `${lines[0]}\n${base64}\n${lines.at(-1)}\n`;
}

test("put refuses a key file whose stated public half does not belong to its private half", () => {
  const other = keyPair("other", ["ed25519", "-N", ""]);
  const forged = swappedPublicHalf(ed25519.privateText, other.publicKey);
  const keys = instance("forged");
  assert.throws(() => keys.put(forged), { code: "VAULT_KEY_UNSUPPORTED" });
  assert.deepEqual(fs.readdirSync(path.join(folder, "forged", "instance")), []);
  for (const pair of [ed25519, rsa, ecdsa])
    assert.equal(keys.put(pair.privateText).publicKey, pair.publicKey);
});

test("read, list and remove address keys by public blob", () => {
  const keys = instance("addr");
  const stored = [ed25519, rsa, ecdsa].map((pair) => keys.put(pair.privateText));
  assert.equal(keys.read(stored[1].blob), rsa.privateText);
  assert.equal(keys.read(Buffer.from("missing")), null);
  assert.deepEqual(
    keys
      .list()
      .map((entry) => entry.publicKey)
      .sort(),
    [ed25519, rsa, ecdsa].map((pair) => pair.publicKey).sort(),
  );
  assert.equal(keys.remove(stored[1].blob), true);
  assert.equal(keys.remove(stored[1].blob), false);
  assert.equal(keys.read(stored[1].blob), null);
  assert.equal(keys.list().length, 2);
});

test("appendAudit writes one parseable line per call", () => {
  const file = path.join(folder, "audit.log");
  appendAudit(file, {
    action: "sign",
    uid: 501,
    instanceId: "abc",
    fingerprint: "SHA256:x",
  });
  appendAudit(file, {
    action: "remove",
    uid: 501,
    instanceId: "abc",
    fingerprint: "SHA256:y",
  });
  const lines = fs.readFileSync(file, "utf8").trimEnd().split("\n");
  assert.equal(lines.length, 2);
  const entry = JSON.parse(lines[0]);
  assert.deepEqual(
    {
      action: entry.action,
      uid: entry.uid,
      instanceId: entry.instanceId,
      fingerprint: entry.fingerprint,
    },
    { action: "sign", uid: 501, instanceId: "abc", fingerprint: "SHA256:x" },
  );
  assert.equal(new Date(entry.time).toISOString(), entry.time);
});

// AGENTPIER-528: the log is bounded; the newest line always lands in audit.log, the
// previous file moves to audit.log.1, and older lines beyond that are dropped.
test("appendAudit rotates audit.log at its limit and keeps the newest lines", () => {
  const dir = fs.mkdtempSync(path.join(folder, "rotate-"));
  const file = path.join(dir, "audit.log");
  const limit = 400;
  const entry = (n) => ({ action: "relay", uid: 501, instanceId: "abc", n });
  for (let n = 0; n < 40; n++) appendAudit(file, entry(n), { limit });
  const read = (name) =>
    fs
      .readFileSync(name, "utf8")
      .trimEnd()
      .split("\n")
      .map((line) => JSON.parse(line).n);
  const current = read(file);
  const previous = read(`${file}.1`);
  assert.equal(current.at(-1), 39);
  assert.equal(previous.at(-1) + 1, current[0], "no line lost between the two files");
  assert.ok(fs.statSync(file).size <= limit);
  assert.ok(fs.statSync(`${file}.1`).size <= limit);
  assert.deepEqual(
    fs.readdirSync(dir).sort(),
    ["audit.log", "audit.log.1"],
    "at most two files",
  );
  assert.equal(fs.statSync(file).mode & 0o777, 0o644);
});

test("appendAudit still writes the line when the rotation cannot rename", () => {
  const dir = fs.mkdtempSync(path.join(folder, "blocked-"));
  const file = path.join(dir, "audit.log");
  fs.mkdirSync(path.join(`${file}.1`, "occupied"), { recursive: true });
  const limit = 200;
  for (let n = 0; n < 10; n++)
    appendAudit(file, { action: "relay", uid: 501, instanceId: "abc", n }, { limit });
  const lines = fs.readFileSync(file, "utf8").trimEnd().split("\n");
  assert.deepEqual(
    lines.map((line) => JSON.parse(line).n),
    [0, 1, 2, 3, 4, 5, 6, 7, 8, 9],
  );
});

test("list parses a key file once until it changes", (t) => {
  const keys = instance("cache");
  const root = path.join(folder, "cache", "instance");
  const stored = [ed25519, rsa, ecdsa].map((pair) => keys.put(pair.privateText));
  const reads = t.mock.method(fs, "readFileSync");
  assert.equal(keys.list().length, 3);
  const first = reads.mock.callCount();
  assert.equal(keys.list().length, 3);
  assert.equal(reads.mock.callCount(), first, "an unchanged folder is not read again");
  keys.remove(stored[1].blob);
  assert.deepEqual(
    keys
      .list()
      .map((entry) => entry.publicKey)
      .sort(),
    [ed25519.publicKey, ecdsa.publicKey].sort(),
  );
  const [name] = fs.readdirSync(root).filter((file) => file === nameOfPublic(ed25519));
  fs.writeFileSync(path.join(root, name), "");
  assert.deepEqual(
    keys.list().map((entry) => entry.publicKey),
    [ecdsa.publicKey],
  );
});
