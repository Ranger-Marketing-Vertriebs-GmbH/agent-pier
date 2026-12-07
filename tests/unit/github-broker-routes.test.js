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
const grants = { hosts: { "github.com": "c1" }, sandboxed: false };

beforeEach(() => {
  dir = fs.mkdtempSync(path.join(os.tmpdir(), "broker-routes-"));
  file = path.join(dir, "access-tokens.json");
  hostsOf = { c1: "https://github.com", c2: "https://git.corp.example" };
  refs = {};
  for (const origin of githubOrigins("https://github.com"))
    refs[origin] = `ref-${origin}`;
  const corp = {};
  for (const origin of githubOrigins("https://git.corp.example"))
    corp[origin] = `corp-${origin}`;
  const vaultRefs = { c1: refs, c2: corp };
  secrets = {};
  tokens = new AccessTokens({ file });
  routes = new BrokerRoutes({
    accessTokens: tokens,
    githubTokens: { refs: (id) => vaultRefs[id] ?? null },
    repositories: {
      credential: (id) => (hostsOf[id] ? { id, host: hostsOf[id] } : undefined),
      secret: (id) =>
        secrets[id] ?? (vaultRefs[id] ? { vaultRefs: vaultRefs[id] } : null),
    },
  });
  routes.vaultRefs = vaultRefs;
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
  routes.vaultRefs.c1 = null;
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
  routes.vaultRefs.c1 = { "https://github.com": "r" };
  secrets.c1 = undefined;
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

test("a damaged file starts empty", () => {
  fs.writeFileSync(file, "{nope");
  assert.deepEqual(new AccessTokens({ file }).holders(), []);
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
