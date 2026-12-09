import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { TokenFiles, parseTokenRecord } from "../../vault/token-files.mjs";

const makeRoot = () => path.join(fs.mkdtempSync(path.join(os.tmpdir(), "tok-")), "t");
const record = (overrides = {}) => ({
  ref: randomUUID(),
  kind: "plane",
  origin: "https://plane.example",
  placement: { in: "header", name: "x-api-key", prefix: "" },
  secret: "s3cret-value",
  ...overrides,
});
const mode = (file) => fs.statSync(file).mode & 0o777;

test("put writes a 0600 record in a 0700 folder and get returns it", () => {
  const root = makeRoot();
  const files = new TokenFiles({ root });
  const r = record();
  assert.equal(files.put(r), "stored");
  assert.equal(mode(root), 0o700);
  const file = path.join(root, `${r.ref}.json`);
  assert.equal(mode(file), 0o600);
  assert.deepEqual(JSON.parse(fs.readFileSync(file, "utf8")), { version: 1, ...r });
  assert.deepEqual(files.get(r.ref), r);
  assert.deepEqual(
    fs.readdirSync(root).filter((name) => name.startsWith(".tmp-")),
    [],
  );
});

test("a put with the same binding answers same and keeps the first secret", () => {
  const files = new TokenFiles({ root: makeRoot() });
  const r = record();
  files.put(r);
  assert.equal(files.put({ ...r, secret: "other", kind: "speech" }), "same");
  assert.equal(files.get(r.ref).secret, r.secret);
  assert.equal(files.get(r.ref).kind, "plane");
});

test("a put with another origin or placement is a conflict", () => {
  const files = new TokenFiles({ root: makeRoot() });
  const r = record();
  files.put(r);
  assert.throws(() => files.put({ ...r, origin: "https://b.example" }), {
    code: "VAULT_TOKEN_CONFLICT",
  });
  assert.throws(() => files.put({ ...r, placement: { in: "path", prefix: "bot" } }), {
    code: "VAULT_TOKEN_CONFLICT",
  });
});

test("records outside the limits are invalid and name no value", () => {
  const files = new TokenFiles({ root: makeRoot() });
  const r = record();
  for (const [bad, value] of [
    [{ ...r, secret: "ä" }, "ä"],
    [{ ...r, origin: "https://plane.example/path" }, "https://plane.example/path"],
    [{ ...r, kind: "X" }, "X"],
    [{ ...r, ref: "nope" }, "nope"],
    [{ ...r, placement: null }, "null"],
    [{ ...r, placement: { in: "path", prefix: "" }, secret: ".." }, ".."],
  ])
    assert.throws(
      () => files.put(bad),
      (e) =>
        e.code === "VAULT_TOKEN_INVALID" &&
        !e.message.includes(value) &&
        !e.message.includes(r.secret) &&
        !e.message.includes("plane.example"),
    );
  assert.equal(files.count(), 0);
  assert.throws(() => files.remove("nope"), { code: "VAULT_TOKEN_INVALID" });
});

test("a record over the limit is refused, a same put at the limit is not", () => {
  const files = new TokenFiles({ root: makeRoot(), maxTokens: 3 });
  const first = record();
  files.put(first);
  files.put(record());
  files.put(record());
  assert.throws(() => files.put(record()), { code: "VAULT_TOKEN_LIMIT" });
  assert.equal(files.put(first), "same");
  assert.equal(files.count(), 3);
});

test("list is sorted by ref and carries no secret", () => {
  const files = new TokenFiles({ root: makeRoot() });
  const records = [record(), record(), record({ kind: "speech" })];
  for (const r of records) files.put(r);
  const sorted = [...records].sort((a, b) => (a.ref < b.ref ? -1 : 1));
  assert.deepEqual(
    files.list(),
    sorted.map(({ secret: _secret, ...rest }) => rest),
  );
  assert.equal(JSON.stringify(files.list()).includes("s3cret-value"), false);
});

test("remove deletes one record and count follows", () => {
  const files = new TokenFiles({ root: makeRoot() });
  const r = record();
  files.put(r);
  assert.equal(files.count(), 1);
  assert.equal(files.remove(r.ref), true);
  assert.equal(files.remove(r.ref), false);
  assert.equal(files.count(), 0);
  assert.equal(files.get(r.ref), null);
});

test("a broken record file counts, is not listed, and is replaced by a put", () => {
  const root = makeRoot();
  const files = new TokenFiles({ root });
  const r = record();
  fs.writeFileSync(path.join(root, `${r.ref}.json`), "{not json");
  const again = new TokenFiles({ root });
  assert.equal(again.count(), 1);
  assert.deepEqual(again.list(), []);
  assert.equal(again.get(r.ref), null);
  assert.equal(again.put(r), "stored");
  assert.equal(again.count(), 1);
  assert.deepEqual(again.get(r.ref), r);
  assert.equal(files.count(), 0);
});

test("count is read from the folder at construction", () => {
  const root = makeRoot();
  const first = new TokenFiles({ root });
  first.put(record());
  first.put(record());
  fs.writeFileSync(path.join(root, ".tmp-abc"), "x");
  fs.writeFileSync(path.join(root, "notes.txt"), "x");
  assert.equal(new TokenFiles({ root }).count(), 2);
});

test("parseTokenRecord refuses another ref, another version and bad JSON", () => {
  const r = record();
  const text = JSON.stringify({ version: 1, ...r });
  assert.deepEqual(parseTokenRecord(text, r.ref), r);
  assert.equal(parseTokenRecord(text, randomUUID()), null);
  assert.equal(parseTokenRecord(JSON.stringify({ version: 2, ...r }), r.ref), null);
  assert.equal(parseTokenRecord("{nope", r.ref), null);
  assert.equal(parseTokenRecord(text, "nope"), null);
});

test("a record that cannot be read throws, is not overwritten, and list skips it", () => {
  const root = makeRoot();
  const files = new TokenFiles({ root });
  const kept = record();
  files.put(kept);
  const r = record();
  files.put(r);
  const file = path.join(root, `${r.ref}.json`);
  const before = fs.readFileSync(file, "utf8");
  const original = fs.readFileSync;
  fs.readFileSync = (target, ...rest) => {
    if (target === file) throw Object.assign(new Error("I/O error"), { code: "EIO" });
    return original(target, ...rest);
  };
  try {
    assert.throws(() => files.get(r.ref), { code: "EIO" });
    assert.throws(() => files.put({ ...r, secret: "replacement" }), { code: "EIO" });
    assert.deepEqual(
      files.list().map((entry) => entry.ref),
      [kept.ref],
    );
  } finally {
    fs.readFileSync = original;
  }
  assert.equal(fs.readFileSync(file, "utf8"), before);
  assert.equal(files.get(randomUUID()), null);
});

test("leftover temp files are removed when the store opens, links are not followed", () => {
  const root = makeRoot();
  const files = new TokenFiles({ root });
  const r = record();
  files.put(r);
  const outside = path.join(path.dirname(root), "outside");
  fs.writeFileSync(outside, "keep");
  fs.writeFileSync(path.join(root, ".tmp-0123456789abcdef"), '{"secret":"x"}');
  fs.symlinkSync(outside, path.join(root, ".tmp-link"));
  fs.mkdirSync(path.join(root, ".tmp-folder"));
  const reopened = new TokenFiles({ root });
  assert.deepEqual(
    fs.readdirSync(root).sort(),
    [".tmp-folder", ".tmp-link", `${r.ref}.json`].sort(),
  );
  assert.equal(fs.readFileSync(outside, "utf8"), "keep");
  assert.deepEqual(reopened.get(r.ref), r);
  assert.equal(reopened.count(), 1);
});

test("the vault holds 2000 records by default", () => {
  const files = new TokenFiles({ root: makeRoot() });
  for (let i = 0; i < 2000; i += 1) files.put(record());
  assert.equal(files.count(), 2000);
  assert.throws(() => files.put(record()), { code: "VAULT_TOKEN_LIMIT" });
});

test("an mcp-header record is stored as a header without a prefix only", () => {
  const files = new TokenFiles({ root: makeRoot() });
  const header = record({
    kind: "mcp-header",
    placement: { in: "header", name: "x-alpha", prefix: "" },
    secret: "x",
  });
  assert.equal(files.put(header), "stored");
  assert.deepEqual(files.get(header.ref), header);
  for (const placement of [
    { in: "path", prefix: "" },
    { in: "header", name: "x-alpha", prefix: "Bearer " },
  ])
    assert.throws(() => files.put({ ...header, ref: randomUUID(), placement }), {
      code: "VAULT_TOKEN_INVALID",
    });
});
