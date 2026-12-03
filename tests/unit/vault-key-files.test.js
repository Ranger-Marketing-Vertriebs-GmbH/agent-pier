import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { appendAudit } from "../../vault/audit.mjs";
import { KeyFiles } from "../../vault/key-files.mjs";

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
  appendAudit(file, { uid: 501, instanceId: "abc", fingerprint: "SHA256:x" });
  appendAudit(file, { uid: 501, instanceId: "abc", fingerprint: "SHA256:y" });
  const lines = fs.readFileSync(file, "utf8").trimEnd().split("\n");
  assert.equal(lines.length, 2);
  const entry = JSON.parse(lines[0]);
  assert.deepEqual(
    { uid: entry.uid, instanceId: entry.instanceId, fingerprint: entry.fingerprint },
    { uid: 501, instanceId: "abc", fingerprint: "SHA256:x" },
  );
  assert.equal(new Date(entry.time).toISOString(), entry.time);
});
