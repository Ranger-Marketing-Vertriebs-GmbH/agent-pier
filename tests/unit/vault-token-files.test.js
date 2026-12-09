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

const firstAccess = "plain-words-first-access";
const secondAccess = "plain-words-second-access";
const firstRenewal = "plain-words-first-renewal";
const nextRenewal = "plain-words-next-renewal";
const loginFor = (overrides = {}) => ({
  kind: "oauth",
  origin: "https://mcp.example",
  tokenEndpoint: "https://auth.example/oauth/token",
  clientId: "agentpier-client",
  resource: "https://mcp.example/mcp",
  scope: "read write",
  access: firstAccess,
  refresh: firstRenewal,
  expiresAt: 1_900_000_000_000,
  ...overrides,
});

function oauthStore() {
  const root = makeRoot();
  return { root, files: new TokenFiles({ root }), ref: randomUUID(), login: loginFor() };
}

test("an oauth record is stored as version 2 with generation 1", () => {
  const { root, files, ref, login } = oauthStore();
  assert.equal(files.put({ ...login, ref, generation: 7, state: "relogin" }), "stored");
  const file = path.join(root, `${ref}.json`);
  const onDisk = JSON.parse(fs.readFileSync(file, "utf8"));
  assert.equal(onDisk.version, 2);
  assert.deepEqual(onDisk, { version: 2, ref, ...login, generation: 1, state: "ok" });
  assert.equal(mode(file), 0o600);
  assert.equal(files.get(ref).generation, 1);
  assert.equal(files.get(ref).state, "ok");
  assert.deepEqual(files.get(ref).placement, {
    in: "header",
    name: "authorization",
    prefix: "Bearer ",
  });
  assert.equal(files.get(ref).access, firstAccess);
  assert.equal(files.count(), 1);
});

test("an oauth record without resource and scope keeps them absent", () => {
  const { files, ref } = oauthStore();
  const { resource: _resource, scope: _scope, ...bare } = loginFor();
  assert.equal(files.put({ ...bare, ref }), "stored");
  const stored = files.get(ref);
  assert.equal("resource" in stored, false);
  assert.equal("scope" in stored, false);
});

test("an oauth record outside the rules is invalid", () => {
  const { files, ref, login } = oauthStore();
  for (const bad of [
    { ...login, tokenEndpoint: "http://auth.example/token" },
    { ...login, access: "short" },
    { ...login, refresh: undefined },
    { ...login, expiresAt: 0 },
    { ...login, clientId: "" },
  ])
    assert.throws(() => files.put({ ...bad, ref }), { code: "VAULT_TOKEN_INVALID" });
  assert.equal(files.count(), 0);
});

test("the same binding again is same and keeps the vault's tokens", () => {
  const { files, ref, login } = oauthStore();
  files.put({ ...login, ref });
  assert.equal(
    files.put({
      ...login,
      ref,
      access: secondAccess,
      refresh: nextRenewal,
      expiresAt: login.expiresAt + 1000,
    }),
    "same",
  );
  const kept = files.get(ref);
  assert.equal(kept.access, firstAccess);
  assert.equal(kept.refresh, firstRenewal);
  assert.equal(kept.expiresAt, login.expiresAt);
});

test("another token endpoint under the same ref is a conflict", () => {
  const { files, ref, login } = oauthStore();
  files.put({ ...login, ref });
  for (const change of [
    { tokenEndpoint: "https://auth.example/other/token" },
    { origin: "https://other.example" },
    { clientId: "another-client" },
    { resource: "https://mcp.example/other" },
    { resource: undefined },
    { scope: "read" },
    { scope: undefined },
  ])
    assert.throws(() => files.put({ ...login, ...change, ref }), {
      code: "VAULT_TOKEN_CONFLICT",
    });
  assert.equal(files.get(ref).tokenEndpoint, login.tokenEndpoint);
});

test("oauth over a version 1 record, or the reverse, is a conflict", () => {
  const { files, login } = oauthStore();
  const plain = record({
    origin: login.origin,
    placement: { in: "header", name: "authorization", prefix: "Bearer " },
    secret: firstAccess,
  });
  files.put(plain);
  assert.throws(() => files.put({ ...login, ref: plain.ref }), {
    code: "VAULT_TOKEN_CONFLICT",
  });
  const ref = randomUUID();
  files.put({ ...login, ref });
  assert.throws(() => files.put({ ...plain, ref }), { code: "VAULT_TOKEN_CONFLICT" });
});

test("rewrite changes the five fields only", () => {
  const { root, files, ref, login } = oauthStore();
  files.put({ ...login, ref });
  const before = files.get(ref);
  const next = {
    access: secondAccess,
    refresh: nextRenewal,
    expiresAt: login.expiresAt + 3_600_000,
    generation: 2,
    state: "ok",
  };
  assert.equal(
    files.rewrite(ref, {
      ...next,
      origin: "https://other.example",
      tokenEndpoint: "https://other.example/token",
      clientId: "another-client",
    }),
    true,
  );
  assert.deepEqual(files.get(ref), { ...before, ...next });
  const file = path.join(root, `${ref}.json`);
  assert.equal(mode(file), 0o600);
  assert.equal(JSON.parse(fs.readFileSync(file, "utf8")).version, 2);
  assert.deepEqual(
    fs.readdirSync(root).filter((name) => name.startsWith(".tmp-")),
    [],
  );
  assert.equal(files.count(), 1);
  assert.equal(files.rewrite(ref, { ...next, state: "relogin" }), true);
  assert.equal(files.get(ref).state, "relogin");
  assert.throws(() => files.rewrite(ref, { ...next, generation: 1 }), {
    code: "VAULT_TOKEN_INVALID",
  });
  assert.throws(() => files.rewrite(ref, { ...next, access: "short" }), {
    code: "VAULT_TOKEN_INVALID",
  });
  assert.equal(files.get(ref).generation, 2);
});

test("rewrite never brings a removed record back", () => {
  const { root, files, ref, login } = oauthStore();
  files.put({ ...login, ref });
  assert.equal(files.remove(ref), true);
  const next = {
    access: secondAccess,
    refresh: nextRenewal,
    expiresAt: login.expiresAt,
    generation: 2,
    state: "ok",
  };
  assert.equal(files.rewrite(ref, next), false);
  assert.equal(fs.existsSync(path.join(root, `${ref}.json`)), false);
  assert.equal(files.count(), 0);
  const plain = record();
  files.put(plain);
  assert.equal(files.rewrite(plain.ref, next), false);
  assert.equal(files.get(plain.ref).secret, plain.secret);
  assert.equal(files.rewrite(randomUUID(), next), false);
});

test("a version 2 file with a version 1 body, or the reverse, is no record", () => {
  const plain = record();
  assert.equal(
    parseTokenRecord(JSON.stringify({ version: 2, ...plain }), plain.ref),
    null,
  );
  const ref = randomUUID();
  const login = { ref, ...loginFor(), generation: 1, state: "ok" };
  assert.equal(parseTokenRecord(JSON.stringify({ version: 1, ...login }), ref), null);
  assert.equal(parseTokenRecord(JSON.stringify({ version: 2, ...login }), ref).ref, ref);
  assert.equal(
    parseTokenRecord(JSON.stringify({ version: 2, ...login, kind: "plane" }), ref),
    null,
  );
  assert.equal(
    parseTokenRecord(JSON.stringify({ version: 2, ...login }), randomUUID()),
    null,
  );
});

test("the list of oauth records carries no token", () => {
  const { files, ref, login } = oauthStore();
  files.put({ ...login, ref });
  const [entry] = files.list();
  assert.deepEqual(
    [entry.generation, entry.state, entry.expiresAt],
    [1, "ok", login.expiresAt],
  );
  assert.equal("access" in entry || "refresh" in entry || "secret" in entry, false);
  const text = JSON.stringify(files.list());
  assert.ok(!text.includes(firstAccess) && !text.includes(firstRenewal));
});
