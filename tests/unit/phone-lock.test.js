import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import {
  lockScreenShown,
  lockState,
  phoneLocked,
} from "../../server/features/devices/phone-lock.js";

// Whether a phone shows its lock screen, from `dumpsys window` (phone-lock.js). The
// fixtures stand for the layouts Android versions print; the owner's own phone
// replaces them at the hardware check.
const fixture = (name) =>
  fs.readFileSync(
    new URL(`../fixtures/android/dumpsys-window-${name}.txt`, import.meta.url),
    "utf8",
  );

test("phoneLocked reads each fixture right", () => {
  assert.equal(lockScreenShown(fixture("unlocked")), false);
  // A Pixel 9 Pro XL on Android 16, unlocked (the relevant lines of its dump).
  const pixel = fixture("pixel-unlocked");
  assert.equal(lockScreenShown(pixel), false);
  assert.equal(
    lockScreenShown(pixel.replace("isKeyguardShowing=false", "isKeyguardShowing=true")),
    true,
  );
  assert.equal(
    lockScreenShown(
      pixel
        .replace("isKeyguardShowing=false", "isKeyguardShowing=true")
        .replace("mKeyguardOccluded=false", "mKeyguardOccluded=true"),
    ),
    false,
  );
  assert.equal(lockScreenShown(fixture("locked")), true);
  assert.equal(lockScreenShown(fixture("dreaming")), true);
  assert.equal(lockScreenShown(fixture("legacy-locked")), true);
  assert.equal(lockScreenShown(fixture("keyguard-controller")), true);
  // An app over the lock screen takes input; a swipe-only lock is not secure.
  assert.deepEqual(lockState(fixture("occluded")), { locked: false, secure: true });
  assert.deepEqual(lockState(fixture("swipe-locked")), { locked: true, secure: false });
  assert.deepEqual(lockState(fixture("locked")), { locked: true, secure: true });
  // Without a word on it, a lock screen counts as secure.
  assert.equal(lockState(fixture("legacy-locked")).secure, true);
  // A word far away from its block does not count.
  assert.equal(
    lockScreenShown("KeyguardServiceDelegate\n\n\n\n\n\nother\n  showing=true\n"),
    false,
  );
});

test("an answer is kept for a second, and the owner's input makes it stale", async () => {
  let clock = 1000;
  const asked = [];
  let text = fixture("locked");
  const exec = async (args) => {
    asked.push(args);
    return { code: 0, stdout: text };
  };
  const cache = new Map();
  const ask = async (since = 0) =>
    (await phoneLocked(exec, { key: "d-1", cache, now: () => clock, since })).locked;
  assert.equal(await ask(), true);
  assert.deepEqual(asked, [["shell", "dumpsys window"]]);
  text = fixture("unlocked");
  clock += 500;
  assert.equal(await ask(), true);
  assert.equal(asked.length, 1);
  // The owner unlocked it meanwhile.
  assert.equal(await ask(clock), false);
  assert.equal(asked.length, 2);
  clock += 1000;
  assert.equal(await ask(), false);
  assert.equal(asked.length, 3);
  // An answer that is no answer counts as unlocked.
  const failing = await phoneLocked(async () => ({ code: 1, stdout: "" }), {
    key: "d-2",
  });
  assert.equal(failing.locked, false);
});
