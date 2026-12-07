import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, test } from "node:test";
import { AccessTokens } from "../../server/features/github-broker/access-tokens.js";
import { BrokerRoutes } from "../../server/features/github-broker/broker-routes.js";
import { githubOrigins } from "../../server/features/repositories/github-token-vault.js";

let dir;
let file;
let tokens;
let routes;
let refs;
let hostsOf;
let secrets;
let warnings;
const grants = { hosts: { "github.com": "c1" }, sandboxed: false };

beforeEach(() => {
  dir = fs.mkdtempSync(path.join(os.tmpdir(), "broker-routes-"));
  file = path.join(dir, "access-tokens.json");
  hostsOf = { c1: "https://github.com", c2: "https://git.corp.example" };
  warnings = [];
  refs = {};
  for (const origin of githubOrigins("https://github.com"))
    refs[origin] = `ref-${origin}`;
  const corp = {};
  for (const origin of githubOrigins("https://git.corp.example"))
    corp[origin] = `corp-${origin}`;
  secrets = { c1: { vaultRefs: refs }, c2: { vaultRefs: corp } };
  // Like the real store: credential() throws for a missing id, secret() can throw.
  const repositories = {
    credential: (id) => {
      if (!hostsOf[id]) throw new Error("not found");
      return { id, host: hostsOf[id] };
    },
    secret: (id) => {
      if (secrets[id] instanceof Error) throw secrets[id];
      return secrets[id] ?? null;
    },
  };
  tokens = new AccessTokens({ file, log: { warn: (line) => warnings.push(line) } });
  routes = new BrokerRoutes({
    accessTokens: tokens,
    githubTokens: { refs: (id) => repositories.secret(id)?.vaultRefs ?? null },
    repositories,
  });
});

afterEach(() => fs.rmSync(dir, { recursive: true, force: true }));

test("a token routes the hosts of its granted connections only", () => {
  const token = tokens.issue("session:s1", grants);
  for (const host of [
    "github.com",
    "api.github.com",
    "gist.github.com",
    "uploads.github.com",
  ])
    assert.equal(routes.route(token, host).ref, refs[`https://${host}`]);
  for (const host of [
    "GitHub.com",
    "github.com.",
    "github.com:443",
    "evil.github.com",
    "example.com",
    "",
    "github.com/x",
    "u@github.com",
  ])
    assert.equal(
      routes.route(token, host)?.mode ?? null,
      host === "GitHub.com" ? "vault" : null,
    );
  assert.equal(routes.route("wrong", "github.com"), null);
  assert.equal(routes.route(undefined, "github.com"), null);
  assert.equal(routes.route(token, "git.corp.example"), null);
  const r = routes.route(token, "api.github.com");
  assert.equal(r.holder, "session:s1");
  assert.equal(r.credentialId, "c1");
  assert.equal(r.origin, "https://api.github.com");
});

test("another holder's token never routes a connection it was not granted", () => {
  tokens.issue("session:s1", grants);
  const other = tokens.issue("agent:a1", {
    hosts: { "git.corp.example": "c2" },
    sandboxed: true,
  });
  assert.equal(routes.route(other, "github.com"), null);
  assert.equal(routes.route(other, "git.corp.example").mode, "vault");
  assert.deepEqual(routes.granted(other).grants.sandboxed, true);
  assert.equal(routes.granted("nope"), null);
});

test("a connection that became a file routes as own, one missing a record routes as null", () => {
  const token = tokens.issue("session:s1", grants);
  secrets.c1 = { token: "ghp_x" };
  assert.deepEqual(
    { ...routes.route(token, "api.github.com") },
    {
      holder: "session:s1",
      credentialId: "c1",
      origin: "https://api.github.com",
      mode: "own",
    },
  );
  secrets.c1 = { vaultRefs: { "https://github.com": "r" } };
  assert.equal(routes.route(token, "github.com").mode, "vault");
  assert.equal(routes.route(token, "api.github.com"), null);
  routes.markRejected("c1");
  assert.equal(routes.route(token, "api.github.com").mode, "anonymous");
});

test("a removed connection routes nothing", () => {
  const token = tokens.issue("session:s1", grants);
  delete hostsOf.c1;
  assert.equal(routes.route(token, "github.com"), null);
  routes.markRejected("c1");
  assert.equal(routes.route(token, "github.com"), null);
  assert.equal(routes.granted(token).holder, "session:s1");
});

test("a failing connection routes nothing and the token's other connections still route", () => {
  const token = tokens.issue("session:s1", {
    hosts: { "gone.example": "c9", "github.com": "c1", "git.corp.example": "c2" },
    sandboxed: false,
  });
  assert.equal(routes.route(token, "github.com").mode, "vault");
  secrets.c1 = new Error("damaged secret file");
  assert.equal(routes.route(token, "github.com"), null);
  assert.equal(routes.route(token, "git.corp.example").mode, "vault");
  assert.equal(routes.route(token, "gone.example"), null);
});

test("the grant key decides which connection serves a host", () => {
  const wrong = tokens.issue("session:s1", {
    hosts: { "git.corp.example": "c1" },
    sandboxed: false,
  });
  assert.equal(routes.route(wrong, "github.com"), null);
  assert.equal(routes.route(wrong, "git.corp.example"), null);
  const token = tokens.issue("session:s2", grants);
  assert.equal(routes.route(token, "github.com").mode, "vault");
  hostsOf.c1 = "https://git.corp.example";
  assert.equal(routes.route(token, "github.com"), null);
  assert.equal(routes.route(token, "git.corp.example"), null);
});

test("tokens survive a restart and a holder keeps its token", () => {
  const token = tokens.issue("session:s1", grants);
  const again = new AccessTokens({ file });
  assert.deepEqual(again.resolve(token).grants, grants);
  assert.equal(again.issue("session:s1", grants), token);
  assert.equal(fs.statSync(file).mode & 0o777, 0o600);
  assert.match(token, /^[A-Za-z0-9_-]{43}$/);
  const next = { hosts: { "github.com": "c2" }, sandboxed: true };
  assert.equal(again.issue("session:s1", next), token);
  assert.deepEqual(again.resolve(token).grants, next);
  assert.deepEqual(new AccessTokens({ file }).resolve(token).grants, next);
  assert.deepEqual(fs.readdirSync(dir), ["access-tokens.json"]);
});

test("a damaged file is kept aside and warned about without a token", () => {
  const secret = "tok-SECRET-value";
  fs.writeFileSync(file, `{"holders":{"x":{"token":"${secret}"`);
  const warn = [];
  assert.deepEqual(
    new AccessTokens({ file, log: { warn: (l) => warn.push(l) } }).holders(),
    [],
  );
  assert.equal(fs.readFileSync(`${file}.damaged`, "utf8").includes(secret), true);
  assert.equal(fs.statSync(`${file}.damaged`).mode & 0o777, 0o600);
  assert.equal(fs.existsSync(file), false);
  assert.equal(warn.length, 1);
  assert.equal(warn[0].includes(secret), false);
  assert.deepEqual(
    new AccessTokens({ file, log: { warn: () => assert.fail() } }).holders(),
    [],
  );
});

test("grants are copied in and out", () => {
  const mine = { hosts: { "github.com": "c1" }, sandboxed: false };
  const token = tokens.issue("session:s1", mine);
  mine.hosts["evil.example"] = "c2";
  tokens.resolve(token).grants.hosts["evil.example"] = "c2";
  assert.deepEqual(tokens.resolve(token).grants, grants);
  assert.deepEqual(new AccessTokens({ file }).resolve(token).grants, grants);
});

test("retain with a throwing predicate keeps memory and file in step", () => {
  const a = tokens.issue("session:s1", grants);
  const b = tokens.issue("agent:a1", grants);
  assert.throws(() =>
    tokens.retain((holder) => {
      if (holder === "agent:a1") throw new Error("boom");
      return false;
    }),
  );
  assert.equal(tokens.resolve(a), null);
  assert.notEqual(tokens.resolve(b), null);
  const again = new AccessTokens({ file });
  assert.equal(again.resolve(a), null);
  assert.notEqual(again.resolve(b), null);
});

test("revoke and retain drop holders", () => {
  const a = tokens.issue("session:s1", grants);
  const b = tokens.issue("agent:a1", grants);
  tokens.issue("server:c1", grants);
  assert.notEqual(a, b);
  assert.deepEqual(tokens.holders().sort(), ["agent:a1", "server:c1", "session:s1"]);
  assert.equal(tokens.revoke("session:s1"), true);
  assert.equal(tokens.revoke("session:s1"), false);
  assert.equal(tokens.resolve(a), null);
  assert.equal(
    tokens.retain((holder) => holder.startsWith("server:")),
    1,
  );
  assert.equal(tokens.resolve(b), null);
  assert.deepEqual(new AccessTokens({ file }).holders(), ["server:c1"]);
  assert.equal(
    tokens.retain(() => true),
    0,
  );
});

test("a rejected mark is per connection and ends with clearRejected", () => {
  const token = tokens.issue("session:s1", grants);
  const other = tokens.issue("agent:a1", {
    hosts: { "git.corp.example": "c2" },
    sandboxed: false,
  });
  assert.equal(routes.rejected("c1"), false);
  routes.markRejected("c1");
  assert.equal(routes.rejected("c1"), true);
  for (const host of ["github.com", "api.github.com"])
    assert.equal(routes.route(token, host).mode, "anonymous");
  assert.equal(routes.route(other, "git.corp.example").mode, "vault");
  routes.clearRejected("c1");
  assert.equal(routes.route(token, "github.com").mode, "vault");
});

test("AccessTokens.token answers a holder's token, null for an unknown holder", () => {
  const token = tokens.issue("session:s1", grants);
  assert.equal(tokens.token("session:s1"), token);
  assert.equal(tokens.token("session:none"), null);
  tokens.revoke("session:s1");
  assert.equal(tokens.token("session:s1"), null);
});

test("with mark: false a marked connection still routes through the vault", () => {
  const token = tokens.issue("session:s1", grants);
  routes.markRejected("c1");
  assert.equal(routes.route(token, "api.github.com").mode, "anonymous");
  assert.deepEqual(
    { ...routes.route(token, "api.github.com", { mark: false }) },
    {
      holder: "session:s1",
      credentialId: "c1",
      origin: "https://api.github.com",
      mode: "vault",
      ref: refs["https://api.github.com"],
    },
  );
  assert.equal(routes.rejected("c1"), true);
  assert.equal(routes.route(token, "example.com", { mark: false }), null);
  secrets.c1 = { token: "ghp_file" };
  assert.equal(routes.route(token, "github.com", { mark: false }).mode, "own");
});

test("issuing a holder's unchanged grants again does not rewrite the file", () => {
  const token = tokens.issue("mcp:c1:read", {
    hosts: { "github.com": "c1" },
    sandboxed: false,
  });
  const written = fs.statSync(file).ino;
  // Deeply equal grants, another object and key order: nothing is written.
  assert.equal(
    tokens.issue("mcp:c1:read", { sandboxed: false, hosts: { "github.com": "c1" } }),
    token,
  );
  assert.equal(fs.statSync(file).ino, written);
  // Changed grants are written.
  tokens.issue("mcp:c1:read", { hosts: { "github.com": "c2" }, sandboxed: false });
  assert.notEqual(fs.statSync(file).ino, written);
  assert.deepEqual(new AccessTokens({ file }).resolve(token).grants, {
    hosts: { "github.com": "c2" },
    sandboxed: false,
  });
});
