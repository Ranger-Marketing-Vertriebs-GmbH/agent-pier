import assert from "node:assert/strict";
import { randomBytes, randomUUID } from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import test from "node:test";
import WebSocket from "ws";
import {
  accessDigest,
  keyedControlValue,
  keyedTokenPath,
  relayAccessLine,
} from "../../server/features/ssh/vault-access-wire.js";
import {
  mailRelayRequest,
  parseMailRelayRequest,
} from "../../server/features/ssh/vault-mail-wire.js";
import { relayLogin } from "../../server/features/ssh/vault-relay-wire.js";
import {
  VAULT_TOKEN_HEADER,
  VAULT_TOKEN_PATH,
} from "../../server/features/ssh/vault-token-wire.js";
import { createAccessGate } from "../../vault/access-gate.mjs";
import { admitForward, admitManagement } from "../../vault/forwarder-access.mjs";
import { forwarderLimits } from "../../vault/forwarder.mjs";
import { resolveForward } from "../../vault/forwarder-records.mjs";
import { upgradeLimits } from "../../vault/forwarder-upgrade.mjs";
import { TokenFiles } from "../../vault/token-files.mjs";
import {
  forwarderRequest,
  startDestination,
  startForwarder,
  startWebSocketDestination,
} from "../helpers/vault-forwarder-fixture.js";

const newKey = () => randomBytes(32).toString("base64url");
const SECRET = `tok-${randomUUID()}`;
const bearer = { in: "header", name: "authorization", prefix: "Bearer " };
const vaultError = (res) => res.headers["agentpier-vault-error"];
const withUpgrades = {
  ...forwarderLimits,
  kinds: {
    ...forwarderLimits.kinds,
    deepgram: { ...forwarderLimits.kinds.deepgram, upgrade: upgradeLimits },
  },
};

function put(f, origin, kind = "plane") {
  const ref = randomUUID();
  f.tokens.put({ ref, kind, origin, placement: bearer, secret: SECRET });
  return ref;
}

function gateFor(key) {
  const folder = fs.mkdtempSync("/tmp/apv-");
  const gate = createAccessGate({
    digest: accessDigest(key),
    kind: "forwarder",
    auditFile: path.join(folder, "audit.log"),
    uid: 501,
    instanceId: "a",
  });
  return { gate, cleanup: () => fs.rmSync(folder, { recursive: true, force: true }) };
}

// Everything the forwarder wrote that a key could leak into.
const written = (f) =>
  [...f.logLines, ...f.auditLines().map((line) => JSON.stringify(line))].join("\n");

test("admitForward and admitManagement take the key off or refuse", (t) => {
  const key = newKey();
  const { gate, cleanup } = gateFor(key);
  t.after(cleanup);
  const ref = randomUUID();
  const refs = `${ref},${randomUUID()}`;
  assert.deepEqual(admitForward(gate, keyedControlValue(key, [refs])), { refs });
  assert.equal(admitForward(gate, keyedControlValue(newKey(), [ref])), null);
  assert.equal(admitForward(gate, ref), null);
  assert.equal(admitForward(gate, `${ref},${key}`), null);
  assert.equal(admitForward(gate, `${key},`), null);
  assert.equal(admitForward(gate, undefined), null);
  assert.equal(admitForward(gate, [key, ref]), null);

  const item = `${VAULT_TOKEN_PATH}/${ref}`;
  assert.deepEqual(admitManagement(gate, keyedTokenPath(key, VAULT_TOKEN_PATH)), {
    path: VAULT_TOKEN_PATH,
  });
  assert.deepEqual(admitManagement(gate, keyedTokenPath(key, item)), { path: item });
  assert.equal(admitManagement(gate, keyedTokenPath(newKey(), item)), null);
  assert.equal(admitManagement(gate, item), null);
  assert.equal(admitManagement(gate, VAULT_TOKEN_PATH), null);
  assert.equal(admitManagement(gate, `/.vault/access/${key}/tokensx`), null);
});

test("a gate without a digest admits nothing", () => {
  const key = newKey();
  const gate = createAccessGate({
    digest: null,
    kind: "forwarder",
    auditFile: "/nonexistent/audit.log",
    uid: 501,
    instanceId: "a",
  });
  assert.equal(admitForward(gate, keyedControlValue(key, [randomUUID()])), null);
  assert.equal(admitManagement(gate, keyedTokenPath(key, VAULT_TOKEN_PATH)), null);
});

test("a protocol-9 vault refuses every keyed form", () => {
  const key = newKey();
  const folder = fs.mkdtempSync("/tmp/apv-");
  try {
    const tokens = new TokenFiles({ root: path.join(folder, "tokens") });
    const ref = randomUUID();
    tokens.put({
      ref,
      kind: "plane",
      origin: "https://plane.example",
      placement: bearer,
      secret: SECRET,
    });
    // The forwarder of protocol 9 resolves the whole value as refs.
    assert.deepEqual(resolveForward(tokens, keyedControlValue(key, [ref])), {
      code: "bad-request",
    });
  } finally {
    fs.rmSync(folder, { recursive: true, force: true });
  }
  for (const managed of [VAULT_TOKEN_PATH, `${VAULT_TOKEN_PATH}/${randomUUID()}`]) {
    const keyed = keyedTokenPath(key, managed);
    assert.notEqual(keyed, VAULT_TOKEN_PATH);
    assert.equal(keyed.startsWith(`${VAULT_TOKEN_PATH}/`), false);
  }
  const line = mailRelayRequest(randomUUID(), randomUUID(), "imap");
  assert.equal(parseMailRelayRequest(`${key} ${line}`.trimEnd()), null);
  // ssh2's server refuses a first line that is no "SSH-" identification.
  assert.match(relayAccessLine(relayLogin(randomUUID(), randomUUID()), key), /^[0-9a-f]/);
});

test("a keyed forward reaches the destination without the key or the control header", async (t) => {
  const f = await startForwarder(t);
  const d = await startDestination(t);
  const ref = put(f, d.origin);
  const res = await forwarderRequest(f.socket, {
    method: "POST",
    path: "/x?q=1",
    headers: { [VAULT_TOKEN_HEADER]: f.control(ref), "x-keep": "1" },
    body: "hello",
    keyed: false,
  });
  assert.equal(res.status, 200);
  assert.equal(d.requests.length, 1);
  const [seen] = d.requests;
  assert.equal(seen.url, "/x?q=1");
  assert.equal(seen.headers.authorization, `Bearer ${SECRET}`);
  assert.equal(seen.headers[VAULT_TOKEN_HEADER.toLowerCase()], undefined);
  const everything = [seen.url, ...seen.rawHeaders, seen.body.toString("latin1")].join(
    "\n",
  );
  assert.equal(everything.includes(f.accessKey), false);
  assert.equal(written(f).includes(f.accessKey), false);
});

test("a forward without the key or with another one is access-denied and audited", async (t) => {
  const f = await startForwarder(t);
  const d = await startDestination(t);
  const ref = put(f, d.origin);
  const other = newKey();
  for (const value of [ref, keyedControlValue(other, [ref]), `${ref},${f.accessKey}`]) {
    const res = await forwarderRequest(f.socket, {
      path: "/x",
      headers: { [VAULT_TOKEN_HEADER]: value },
      keyed: false,
    });
    assert.equal(res.status, 403);
    assert.equal(vaultError(res), "access-denied");
    assert.equal(res.body.length, 0);
  }
  assert.equal(d.requests.length, 0);
  assert.deepEqual(
    f.auditLines().map(({ action, kind, count }) => ({ action, kind, count })),
    [{ action: "access-denied", kind: "forwarder", count: 1 }],
  );
  const text = written(f);
  for (const secret of [f.accessKey, other, ref])
    assert.equal(text.includes(secret), false);
});

test("keyed management lists, puts and removes; unkeyed management is access-denied", async (t) => {
  const f = await startForwarder(t);
  const ref = randomUUID();
  const record = {
    kind: "plane",
    origin: "https://plane.example",
    placement: bearer,
    secret: SECRET,
  };
  const item = `${VAULT_TOKEN_PATH}/${ref}`;
  const send = (method, target, body, keyed = true) =>
    forwarderRequest(f.socket, {
      method,
      path: keyed ? keyedTokenPath(f.accessKey, target) : target,
      headers: body ? { "content-type": "application/json" } : {},
      body: body ? JSON.stringify(body) : undefined,
      keyed: false,
    });
  assert.equal((await send("PUT", item, record)).status, 201);
  const listed = await send("GET", VAULT_TOKEN_PATH);
  assert.equal(listed.status, 200);
  assert.deepEqual(
    JSON.parse(listed.body).tokens.map((entry) => entry.ref),
    [ref],
  );
  for (const [method, target, body] of [
    ["GET", VAULT_TOKEN_PATH],
    ["PUT", `${VAULT_TOKEN_PATH}/${randomUUID()}`, record],
    ["DELETE", item],
  ]) {
    const res = await send(method, target, body, false);
    assert.equal(res.status, 403, `${method} ${target}`);
    assert.equal(vaultError(res), "access-denied");
  }
  const wrong = await forwarderRequest(f.socket, {
    path: keyedTokenPath(newKey(), VAULT_TOKEN_PATH),
    keyed: false,
  });
  assert.equal(wrong.status, 403);
  assert.equal(f.tokens.list().length, 1);
  assert.equal((await send("DELETE", item)).status, 204);
  assert.deepEqual(f.tokens.list(), []);
  assert.equal(written(f).includes(f.accessKey), false);
});

test("a forwarder of an instance without a digest refuses the right key", async (t) => {
  const f = await startForwarder(t, { digest: null });
  const d = await startDestination(t);
  const ref = put(f, d.origin);
  const res = await forwarderRequest(f.socket, {
    path: "/x",
    headers: { [VAULT_TOKEN_HEADER]: ref },
  });
  assert.equal(res.status, 403);
  assert.equal(vaultError(res), "access-denied");
  const list = await forwarderRequest(f.socket, { path: VAULT_TOKEN_PATH });
  assert.equal(list.status, 403);
  assert.equal(d.requests.length, 0);
});

// A WebSocket on the forwarder with `value` as its control header: the 101's headers,
// or the status of any other answer.
function upgrade(f, value) {
  return new Promise((resolve) => {
    const ws = new WebSocket(`ws+unix:${f.socket}:/v1/listen`, {
      headers: { [VAULT_TOKEN_HEADER]: value },
      perMessageDeflate: false,
    });
    ws.on("error", () => {});
    ws.once("open", () => {
      ws.terminate();
      resolve({ status: 101 });
    });
    ws.once("unexpected-response", (req, res) => {
      req.destroy();
      resolve({ status: res.statusCode, error: res.headers["agentpier-vault-error"] });
    });
  });
}

test("an upgrade needs the key too, and the destination's handshake never carries it", async (t) => {
  const f = await startForwarder(t, { limits: withUpgrades });
  const d = await startWebSocketDestination(t);
  const ref = put(f, d.origin, "deepgram");
  assert.deepEqual(await upgrade(f, f.control(ref)), { status: 101 });
  assert.equal(d.handshakes.length, 1);
  const [handshake] = d.handshakes;
  assert.equal(handshake.headers[VAULT_TOKEN_HEADER.toLowerCase()], undefined);
  assert.equal(JSON.stringify(handshake).includes(f.accessKey), false);
  for (const value of [ref, keyedControlValue(newKey(), [ref])])
    assert.deepEqual(await upgrade(f, value), { status: 403, error: "access-denied" });
  assert.equal(d.handshakes.length, 1);
  assert.equal(written(f).includes(f.accessKey), false);
});
