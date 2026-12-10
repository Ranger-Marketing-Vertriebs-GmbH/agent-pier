import assert from "node:assert/strict";
import { createHash, randomBytes, randomUUID } from "node:crypto";
import test from "node:test";
import {
  ACCESS_DENIED,
  ACCESS_EXTENSION,
  ACCESS_FIRST_MS,
  ACCESS_KEY_PATTERN,
  ACCESS_PROTOCOL,
  RELAY_LINE_MAX,
  accessDigest,
  accessMatches,
  keyedControlValue,
  keyedTokenPath,
  parseRelayAccessLine,
  relayAccessLine,
  splitAccessWord,
  splitKeyedControl,
  splitKeyedTokenPath,
  validAccessDigest,
  validAccessKey,
} from "../../server/features/ssh/vault-access-wire.js";
import {
  VAULT_TOKEN_PATH,
  forwardRefs,
} from "../../server/features/ssh/vault-token-wire.js";
import { resolveForward } from "../../vault/forwarder-records.mjs";

const newKey = () => randomBytes(32).toString("base64url");

test("the constants", () => {
  assert.equal(ACCESS_EXTENSION, "access@agentpier.dev");
  assert.equal(ACCESS_DENIED, "access-denied");
  assert.equal(ACCESS_FIRST_MS, 5000);
  assert.equal(ACCESS_PROTOCOL, 10);
  assert.equal(RELAY_LINE_MAX, 128);
  assert.equal(newKey().length, 43);
  assert.match(newKey(), ACCESS_KEY_PATTERN);
});

test("validAccessKey and validAccessDigest", () => {
  const key = newKey();
  assert.equal(validAccessKey(key), true);
  assert.equal(validAccessKey(key.slice(1)), false);
  assert.equal(validAccessKey(`${key}A`), false);
  assert.equal(validAccessKey(`${key.slice(1)}=`), false);
  assert.equal(validAccessKey(null), false);
  assert.equal(validAccessDigest(accessDigest(key)), true);
  assert.equal(validAccessDigest(accessDigest(key).toUpperCase()), false);
  assert.equal(validAccessDigest("g".repeat(64)), false);
  assert.equal(validAccessDigest(accessDigest(key).slice(1)), false);
});

test("accessDigest is the hex SHA-256 of the 43-character key text", () => {
  const key = newKey();
  assert.equal(accessDigest(key), createHash("sha256").update(key).digest("hex"));
  assert.throws(() => accessDigest("short"), TypeError);
});

test("accessMatches", () => {
  const key = newKey();
  const digest = accessDigest(key);
  assert.equal(accessMatches(key, digest), true);
  assert.equal(accessMatches(newKey(), digest), false);
  assert.equal(accessMatches(key.slice(1), digest), false);
  assert.equal(accessMatches(key, "z".repeat(64)), false);
  assert.equal(accessMatches(key, digest.toUpperCase()), false);
  assert.equal(accessMatches(key, null), false);
});

test("the keyed control value round-trips and a protocol-9 forwarder refuses it", () => {
  const key = newKey();
  const ref = randomUUID();
  const other = randomUUID();
  const value = keyedControlValue(key, [ref, other]);
  assert.equal(value, `${key},${ref},${other}`);
  assert.deepEqual(splitKeyedControl(value), { key, refs: `${ref},${other}` });
  assert.deepEqual(forwardRefs(splitKeyedControl(value).refs), [ref, other]);
  const single = keyedControlValue(key, [ref]);
  assert.equal(forwardRefs(single), null);
  const tokens = new Map([[ref, { kind: "bearer", origin: "https://x.test" }]]);
  assert.deepEqual(resolveForward(tokens, single), { code: "bad-request" });
  assert.throws(() => keyedControlValue(key, []), TypeError);
  assert.throws(() => keyedControlValue(key, "x"), TypeError);
  assert.throws(() => keyedControlValue(null, [ref]), TypeError);
  assert.equal(splitKeyedControl(ref), null);
  assert.equal(splitKeyedControl(`${ref},${other}`), null);
  assert.equal(splitKeyedControl(`${key},`), null);
  assert.equal(splitKeyedControl(`${key.slice(1)},${ref}`), null);
  assert.equal(splitKeyedControl(undefined), null);
});

test("the keyed token path round-trips and lies outside the token path", () => {
  const key = newKey();
  const ref = randomUUID();
  for (const path of [VAULT_TOKEN_PATH, `${VAULT_TOKEN_PATH}/${ref}`]) {
    const keyed = keyedTokenPath(key, path);
    assert.notEqual(keyed, VAULT_TOKEN_PATH);
    assert.ok(!keyed.startsWith(`${VAULT_TOKEN_PATH}/`));
    assert.deepEqual(splitKeyedTokenPath(keyed), { key, path });
  }
  assert.equal(keyedTokenPath(key, VAULT_TOKEN_PATH), `/.vault/access/${key}/tokens`);
  assert.throws(() => keyedTokenPath(key, "/.vault/tokensx"), TypeError);
  assert.throws(() => keyedTokenPath(key, "/other"), TypeError);
  assert.equal(splitKeyedTokenPath(VAULT_TOKEN_PATH), null);
  assert.equal(splitKeyedTokenPath(`/.vault/access/${key}/tokensx`), null);
  assert.equal(splitKeyedTokenPath(`/.vault/access/${key.slice(1)}/tokens`), null);
  assert.equal(splitKeyedTokenPath(`/.vault/access/${key}`), null);
});

test("the relay access line round-trips and fits its limit", () => {
  const key = newKey();
  const login = `${randomUUID()}.${randomUUID()}`;
  const line = relayAccessLine(login, key);
  assert.equal(line, `${login} ${key}\n`);
  assert.ok(Buffer.byteLength(line) <= RELAY_LINE_MAX);
  assert.deepEqual(parseRelayAccessLine(line.slice(0, -1)), { login, key });
  assert.throws(() => relayAccessLine(login, null), TypeError);
  assert.throws(() => relayAccessLine(login, key.slice(1)), TypeError);
  assert.throws(() => relayAccessLine("someone", key), TypeError);
  assert.throws(() => relayAccessLine(`${login} x`, key), TypeError);
  assert.equal(parseRelayAccessLine(login), null);
  assert.equal(parseRelayAccessLine(`${key} ${login}`), null);
  assert.equal(parseRelayAccessLine(`${login} ${key.slice(1)}`), null);
  assert.equal(parseRelayAccessLine(`${login} ${key} x`), null);
});

test("splitAccessWord", () => {
  const key = newKey();
  assert.deepEqual(splitAccessWord(`${key} list all`), { key, rest: "list all" });
  assert.equal(splitAccessWord(key), null);
  assert.equal(splitAccessWord(`${key} `), null);
  assert.equal(splitAccessWord(`${key.slice(1)} list`), null);
  assert.equal(splitAccessWord(null), null);
});

test("errors of the builders never carry the key", () => {
  const key = newKey();
  try {
    keyedTokenPath(key, "/elsewhere");
    assert.fail("expected a refusal");
  } catch (error) {
    assert.ok(!String(error.stack).includes(key));
  }
});
