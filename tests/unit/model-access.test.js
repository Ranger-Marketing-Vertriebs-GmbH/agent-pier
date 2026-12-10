// ModelAccess: per-holder access tokens and grants for the model door, the credential
// name an account or connection launches with, and which holders survive a start. Real
// AccessTokens in a temporary directory; the broker and the key vault are stand-ins.
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { AccessTokens } from "../../server/features/github-broker/access-tokens.js";
import {
  ModelAccess,
  GATEWAY_HOLDER,
  craftHolder,
  agentHolder,
  keepModelHolders,
  sessionHolder,
} from "../../server/features/providers/model-access.js";
import { serverMessages } from "../../server/lib/i18n/de.js";

const REF = "11111111-2222-4333-8444-555555555555";
const orAccount = { id: "acc1", kind: "managed", internal: { connectionId: "or1" } };
const ownAccount = { id: "own1", kind: "managed", provider: { id: "openrouter" } };
const vendorAccount = { id: "v1", kind: "managed", provider: { id: "anthropic" } };

function setup({ vaultMode = true, port = 41234, markers = ["c-or1", "a-own1"] } = {}) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "model-access-"));
  const file = path.join(dir, "access-tokens.json");
  const tokens = new AccessTokens({ file, log: { warn() {} } });
  const doors = [];
  const broker = {
    port,
    issueToken: (holder, grants) => tokens.issue(holder, grants),
    token: (holder) => tokens.token(holder),
    revoke: async (holder) => tokens.revoke(holder),
    useModelDoor: (handler) => doors.push(handler),
  };
  const targets = [];
  const keys = {
    vaultMode,
    refs: (name) => (markers.includes(name) ? { main: REF } : null),
    // No other credential's marker names REF (doorTarget's check).
    sources: {},
    target: (name, slot) => {
      targets.push([name, slot]);
      return { ref: REF, origin: "https://openrouter.ai", basePaths: ["/api"] };
    },
  };
  const access = new ModelAccess({
    broker,
    keys,
    accessTokens: tokens,
    forwarderSocket: path.join(dir, "forwarder.sock"),
    log: { warn() {} },
  });
  return { access, tokens, broker, keys, doors, targets, file, dir };
}

test("the constructor hands the broker a model door", (t) => {
  const { doors, dir } = setup();
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  assert.equal(doors.length, 1);
  assert.equal(typeof doors[0], "function");
});

test("launchDoor issues a session holder granted only its credential", (t) => {
  const { access, tokens, dir } = setup();
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const door = access.launchDoor(orAccount, sessionHolder("s1"));
  assert.equal(door.port, 41234);
  assert.equal(door.name, "c-or1");
  assert.deepEqual(tokens.resolve(door.token), {
    holder: "model:session:s1",
    grants: { models: ["c-or1"] },
  });
  const own = access.launchDoor(ownAccount, craftHolder("k1"));
  assert.equal(own.name, "a-own1");
  assert.deepEqual(tokens.resolve(own.token).grants, { models: ["a-own1"] });
});

test("launchDoor answers null for a file key and in file mode", (t) => {
  const withFiles = setup({ markers: [] });
  const fileMode = setup({ vaultMode: false });
  t.after(() => {
    fs.rmSync(withFiles.dir, { recursive: true, force: true });
    fs.rmSync(fileMode.dir, { recursive: true, force: true });
  });
  assert.equal(withFiles.access.launchDoor(orAccount, sessionHolder("s1")), null);
  assert.equal(withFiles.access.launchDoor(ownAccount, sessionHolder("s1")), null);
  assert.equal(fileMode.access.launchDoor(orAccount, sessionHolder("s1")), null);
  assert.equal(fileMode.access.connectionName("or1"), null);
  assert.equal(fileMode.access.nameFor(ownAccount), null);
  assert.deepEqual(withFiles.tokens.holders(), []);
  assert.deepEqual(fileMode.tokens.holders(), []);
});

test("nameFor names connection-backed and own catalog keys, never vendor keys", (t) => {
  const { access, dir } = setup({ markers: ["c-or1", "a-own1", "a-v1"] });
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  assert.equal(access.nameFor(orAccount), "c-or1");
  assert.equal(access.nameFor(ownAccount), "a-own1");
  assert.equal(access.nameFor(vendorAccount), null);
  assert.equal(access.nameFor({ id: "x", kind: "local" }), null);
  assert.equal(access.nameFor(null), null);
  assert.equal(access.connectionName("or1"), "c-or1");
  assert.equal(access.connectionName("other"), null);
});

test("an unreadable key file fails the launch without naming the file", (t) => {
  const { access, keys, tokens, dir } = setup();
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const secretFile = path.join(dir, "provider-connection-secrets", "or1.json");
  keys.refs = () => {
    throw Object.assign(new Error(`EACCES: permission denied, open '${secretFile}'`), {
      code: "EACCES",
    });
  };
  for (const call of [
    () => access.launchDoor(orAccount, sessionHolder("s1")),
    () => access.agentProvider("or1", agentHolder("h1")),
    () => access.nameFor(ownAccount),
  ])
    assert.throws(call, (error) => {
      assert.equal(error.status, 500);
      assert.equal(error.message, serverMessages.providers.providerKeyUnreadable);
      assert.equal(error.message.includes(dir), false);
      assert.equal(error.cause, undefined);
      return true;
    });
  assert.deepEqual(tokens.holders(), []);
});

test("launchDoor throws modelAccessUnavailable when the broker does not listen", (t) => {
  const { access, tokens, dir } = setup({ port: null });
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  assert.equal(access.available, false);
  assert.throws(() => access.launchDoor(orAccount, sessionHolder("s1")), {
    status: 503,
    message: serverMessages.providers.modelAccessUnavailable,
  });
  assert.throws(() => access.agentProvider("or1", agentHolder("h1")), {
    status: 503,
  });
  assert.deepEqual(tokens.holders(), []);
  // Nothing to route: no error even without a listener.
  const files = setup({ port: null, markers: [] });
  t.after(() => fs.rmSync(files.dir, { recursive: true, force: true }));
  assert.equal(files.access.launchDoor(orAccount, sessionHolder("s1")), null);
  assert.equal(files.access.agentProvider("or1", agentHolder("h1")), null);
});

test("allow keeps the token and sorts the grants; equal grants write nothing", (t) => {
  const { access, tokens, file, dir } = setup();
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const first = access.allow(GATEWAY_HOLDER, "c-zz");
  const second = access.allow(GATEWAY_HOLDER, "a-own1");
  const third = access.allow(GATEWAY_HOLDER, "c-or1");
  assert.equal(second, first);
  assert.equal(third, first);
  assert.deepEqual(tokens.resolve(first), {
    holder: "model:gateway",
    grants: { models: ["a-own1", "c-or1", "c-zz"] },
  });
  fs.rmSync(file);
  assert.equal(access.allow(GATEWAY_HOLDER, "c-or1"), first);
  assert.equal(fs.existsSync(file), false);
});

test("grantExactly replaces the grants with the sorted unique names", (t) => {
  const { access, tokens, dir } = setup();
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const token = access.allow(GATEWAY_HOLDER, "c-old");
  assert.equal(access.grantExactly(GATEWAY_HOLDER, ["c-b", "a-a", "c-b"]), token);
  assert.deepEqual(tokens.resolve(token).grants, { models: ["a-a", "c-b"] });
  access.grantExactly(GATEWAY_HOLDER, []);
  assert.deepEqual(tokens.resolve(token).grants, { models: [] });
});

test("grantExactly and allow keep the holder's services; equal grants write nothing", (t) => {
  const { access, tokens, file, dir } = setup();
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const token = access.grantExactly(GATEWAY_HOLDER, ["c-old"]);
  tokens.issue(GATEWAY_HOLDER, { models: ["c-old"], services: ["brave", "deepgram"] });
  assert.equal(access.grantExactly(GATEWAY_HOLDER, ["c-new"]), token);
  assert.equal(access.allow(GATEWAY_HOLDER, "a-own1"), token);
  assert.deepEqual(tokens.resolve(token).grants, {
    models: ["a-own1", "c-new"],
    services: ["brave", "deepgram"],
  });
  const before = fs.readFileSync(file, "utf8");
  assert.equal(access.grantExactly(GATEWAY_HOLDER, ["c-new", "a-own1"]), token);
  assert.equal(access.allow(GATEWAY_HOLDER, "c-new"), token);
  assert.equal(fs.readFileSync(file, "utf8"), before);
});

test("agentProvider adds the connection to the holder and builds door URLs", (t) => {
  const { access, tokens, dir } = setup();
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  access.allow(agentHolder("h1"), "a-own1");
  const provider = access.agentProvider("or1", agentHolder("h1"));
  assert.deepEqual(tokens.resolve(provider.token), {
    holder: "model:agent:h1",
    grants: { models: ["a-own1", "c-or1"] },
  });
  const url = new URL(provider.url("main", "/api/v1"));
  assert.equal(url.hostname, "127.0.0.1");
  assert.equal(url.port, "41234");
  assert.equal(url.pathname, "/model/c-or1/main/api/v1");
  assert.equal(access.agentProvider("other", agentHolder("h1")), null);
});

test("revoke drops the holder's token", async (t) => {
  const { access, tokens, dir } = setup();
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const { token } = access.launchDoor(orAccount, sessionHolder("s1"));
  await access.revoke(sessionHolder("s1"));
  assert.equal(tokens.resolve(token), null);
});

test("the door's routes resolve tokens and ask the key vault for targets", async (t) => {
  const { access, doors, targets, dir } = setup();
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const { token } = access.launchDoor(orAccount, sessionHolder("s1"));
  // Requests the door refuses before any forward: no forwarder is needed.
  const ask = (url, headers) =>
    new Promise((resolve) => {
      const res = {
        headersSent: false,
        on() {},
        once() {},
        writeHead(status) {
          this.status = status;
        },
        end() {
          resolve(this.status);
        },
      };
      doors[0]({ method: "POST", url, headers, on() {} }, res);
    });
  // Without a token the door asks the key vault nothing.
  assert.equal(await ask("/model/c-or1/main/api/v1/x", {}), 401);
  assert.deepEqual(targets, []);
  // With the holder's token it resolves the target; a path outside it is 404.
  const headers = { authorization: `Bearer ${token}` };
  assert.equal(await ask("/model/c-or1/main/other/x", headers), 404);
  assert.deepEqual(targets, [["c-or1", "main"]]);
});

test("holder names", () => {
  assert.equal(GATEWAY_HOLDER, "model:gateway");
  assert.equal(sessionHolder("s1"), "model:session:s1");
  assert.equal(craftHolder("k"), "model:craft:k");
  assert.equal(agentHolder("h1"), "model:agent:h1");
});

test("keepModelHolders keeps live holders of both kinds and drops the rest", () => {
  const keep = keepModelHolders({
    sessionIds: new Set(["s1"]),
    agentIds: new Set(["h1"]),
  });
  assert.deepEqual(
    [
      "session:s9",
      "mcp:x:read",
      "model:gateway",
      "model:session:s1",
      "model:session:s2",
      "model:craft:k",
      "model:agent:h1",
      "model:agent:h2",
    ].filter(keep),
    ["session:s9", "mcp:x:read", "model:gateway", "model:session:s1", "model:agent:h1"],
  );
});

test("an unreadable agent store keeps every agent holder", () => {
  assert.equal(
    keepModelHolders({ sessionIds: new Set(), agentIds: null })("model:agent:h2"),
    true,
  );
});
