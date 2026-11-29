import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { createHash } from "node:crypto";
import { BridgeStore } from "../../server/features/device-bridges/bridge-store.js";
import { BridgePairing } from "../../server/features/device-bridges/bridge-pairing.js";
import { manualTimers } from "../helpers/manual-timers.js";

const MINUTE = 60_000;
const sha256 = (text) => createHash("sha256").update(text).digest("hex");

function fixture(t, options = {}) {
  const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), "bridge-pairing-"));
  t.after(() => fs.rmSync(dataDir, { recursive: true, force: true }));
  const clock = manualTimers();
  const store = new BridgeStore({ dataDir, now: clock.now });
  const changes = [];
  const pairing = new BridgePairing({
    store,
    now: clock.now,
    timers: clock.timers,
    changed: () => changes.push(clock.now()),
    ...options,
  });
  t.after(() => pairing.close());
  const claim = (code, extra = {}) =>
    pairing.claim({ code, name: "Laptop", source: "local", origin: "", ...extra });
  return { store, pairing, clock, changes, claim };
}

test("a code is 8 characters of the alphabet without look-alikes", (t) => {
  const { pairing } = fixture(t);
  for (let n = 0; n < 200; n++) {
    const { id, code, expiresAt } = pairing.createCode();
    assert.match(code, /^[A-HJ-NP-Z2-9]{8}$/);
    assert.match(id, /^p-[0-9a-f]{8}$/);
    assert.equal(expiresAt, 10 * MINUTE);
  }
});

test("the open codes name their id and expiry, never the code", (t) => {
  const { pairing, changes } = fixture(t);
  const made = pairing.createCode();
  assert.deepEqual(pairing.openCodes(), [
    { id: made.id, expiresAt: made.expiresAt, claimedBy: null },
  ]);
  assert.equal(JSON.stringify(pairing.openCodes()).includes(made.code), false);
  assert.equal(changes.length, 1);
});

test("a new code leaves an older one valid", (t) => {
  const { pairing, claim } = fixture(t);
  const older = pairing.createCode();
  const newer = pairing.createCode();
  assert.equal(pairing.openCodes().length, 2);
  const first = claim(older.code);
  const second = claim(newer.code, { name: "Desk" });
  assert.notEqual(first.bridgeId, second.bridgeId);
});

test("a claim answers a token once, and only its hash is stored", (t) => {
  const { store, pairing, claim, changes } = fixture(t);
  const made = pairing.createCode();
  const answer = claim(made.code, { origin: "http://127.0.0.1:4380" });
  assert.match(answer.token, /^[A-Za-z0-9_-]{43}$/);
  assert.match(answer.bridgeId, /^b-[0-9a-f]{12}$/);
  assert.equal(answer.replaced, false);
  assert.deepEqual(store.byTokenHash(sha256(answer.token)), store.get(answer.bridgeId));
  assert.equal(store.get(answer.bridgeId).origin, "http://127.0.0.1:4380");
  const raw = fs.readFileSync(store.file, "utf8");
  assert.equal(raw.includes(answer.token), false);
  // The claimed code stays listed with its bridge, so the dialog sees the claim.
  assert.deepEqual(pairing.openCodes(), [
    { id: made.id, expiresAt: made.expiresAt, claimedBy: answer.bridgeId },
  ]);
  assert.equal(changes.length, 2);
});

test("a code is single use", (t) => {
  const { pairing, claim } = fixture(t);
  const { code } = pairing.createCode();
  claim(code);
  assert.throws(() => claim(code), { code: "DEVICE_BRIDGE_CODE_INVALID", status: 400 });
});

test("a code expires after 10 minutes and the topic hears of it", async (t) => {
  const { pairing, claim, clock, changes } = fixture(t);
  const lapsing = pairing.createCode();
  await clock.advance(5 * MINUTE);
  const claimed = pairing.createCode();
  claim(claimed.code);
  const before = changes.length;
  await clock.advance(5 * MINUTE - 1);
  assert.equal(changes.length, before);
  assert.deepEqual(
    pairing.openCodes().map((entry) => entry.id),
    [lapsing.id, claimed.id],
  );
  await clock.advance(1);
  assert.equal(changes.length, before + 1);
  assert.deepEqual(
    pairing.openCodes().map((entry) => entry.id),
    [claimed.id],
  );
  assert.throws(() => claim(lapsing.code), { code: "DEVICE_BRIDGE_CODE_INVALID" });
  // The claimed one stays listed for 10 minutes after its claim, then goes too.
  await clock.advance(5 * MINUTE);
  assert.deepEqual(pairing.openCodes(), []);
  assert.equal(changes.length, before + 2);
  // Nothing is left to time once every code is gone.
  assert.equal(clock.pending(), 0);
});

test("the code is case-insensitive and ignores blanks and dashes", (t) => {
  const { pairing, claim } = fixture(t);
  const { code } = pairing.createCode();
  const typed = ` ${code.slice(0, 4).toLowerCase()} - ${code.slice(4)} `;
  assert.match(claim(typed).bridgeId, /^b-/);
});

test("ten failures from one source block that source and leave others and every code alone", async (t) => {
  const { pairing, claim, clock } = fixture(t);
  const open = pairing.createCode();
  for (let n = 0; n < 10; n++)
    assert.throws(() => claim("AAAAAAAA", { source: "tailscale:100.64.0.9" }), {
      code: "DEVICE_BRIDGE_CODE_INVALID",
    });
  await clock.advance(MINUTE);
  assert.throws(
    () => claim(open.code, { source: "tailscale:100.64.0.9" }),
    (error) => {
      assert.equal(error.code, "DEVICE_BRIDGE_RATE_LIMITED");
      assert.equal(error.status, 429);
      assert.equal(error.retryAfterMs, 9 * MINUTE);
      return true;
    },
  );
  // Another source still claims the very same code: nothing was invalidated.
  assert.match(claim(open.code, { source: "local" }).bridgeId, /^b-/);
  // After the window the blocked source may try again.
  await clock.advance(9 * MINUTE);
  const later = pairing.createCode();
  assert.match(claim(later.code, { source: "tailscale:100.64.0.9" }).bridgeId, /^b-/);
});

test("100 failures in all answer 429 to wrong codes and let a right one through", async (t) => {
  const { pairing, claim, clock } = fixture(t);
  const open = pairing.createCode();
  const kept = pairing.createCode();
  for (let n = 0; n < 100; n++)
    assert.throws(
      () => claim("AAAAAAAA", { source: `network:10.0.${n >> 8}.${n & 255}` }),
      {
        code: "DEVICE_BRIDGE_CODE_INVALID",
      },
    );
  // A wrong code is refused as limited, from any source, while the window is full.
  assert.throws(
    () => claim("BBBBBBBB", { source: "local" }),
    (error) => {
      assert.equal(error.code, "DEVICE_BRIDGE_RATE_LIMITED");
      assert.equal(error.retryAfterMs, 10 * MINUTE);
      return true;
    },
  );
  // A valid, unclaimed code still pairs: the flood locks out no owner.
  assert.match(claim(open.code, { source: "local" }).bridgeId, /^b-/);
  assert.deepEqual(
    Object.fromEntries(
      pairing.openCodes().map((entry) => [entry.id, entry.claimedBy !== null]),
    ),
    { [open.id]: true, [kept.id]: false },
  );
  // A spent code counts as wrong.
  assert.throws(() => claim(open.code, { source: "tailscale:100.64.0.1" }), {
    code: "DEVICE_BRIDGE_RATE_LIMITED",
  });
  await clock.advance(10 * MINUTE);
  // After the window a wrong code is a plain refusal again.
  assert.throws(() => claim("CCCCCCCC", { source: "local" }), {
    code: "DEVICE_BRIDGE_CODE_INVALID",
  });
});

test("an invalid name is refused without spending the code or counting a failure", (t) => {
  const { pairing, claim } = fixture(t);
  const { code } = pairing.createCode();
  for (let n = 0; n < 12; n++)
    assert.throws(() => claim(code, { name: "" }), {
      code: "DEVICE_BRIDGE_NAME_INVALID",
    });
  assert.match(claim(code).bridgeId, /^b-/);
});

test("replaces with the bridge's current token keeps the bridge id and swaps the hash", (t) => {
  const { store, pairing, claim } = fixture(t);
  const first = claim(pairing.createCode().code);
  const second = claim(pairing.createCode().code, {
    name: "Laptop (new)",
    replaces: first.token,
  });
  assert.equal(second.bridgeId, first.bridgeId);
  assert.equal(second.replaced, true);
  assert.notEqual(second.token, first.token);
  assert.equal(store.byTokenHash(sha256(first.token)), null);
  assert.equal(store.byTokenHash(sha256(second.token)).id, first.bridgeId);
  assert.equal(store.get(first.bridgeId).name, "Laptop (new)");
  assert.equal(store.list().length, 1);
});

test("replaces with an unknown token creates a new bridge", (t) => {
  const { store, pairing, claim } = fixture(t);
  const first = claim(pairing.createCode().code);
  for (const replaces of ["unknown-token", 42, ""]) {
    const other = claim(pairing.createCode().code, { replaces });
    assert.notEqual(other.bridgeId, first.bridgeId);
    assert.equal(other.replaced, false);
  }
  assert.equal(store.list().length, 4);
});
