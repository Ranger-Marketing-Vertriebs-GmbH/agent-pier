import { refusal } from "./device-registry.js";

/*
 * Whether a real phone shows its lock screen (AGENTPIER-515). Android has no adb
 * command that says so, so `dumpsys window` is read for the markers its versions
 * print while the keyguard shows: `mShowingLockscreen=true` and
 * `isStatusBarKeyguard=true` (older), `mDreamingLockscreen=true` (a screen saver
 * over the lock screen), `KeyguardServiceDelegate … showing=true` and
 * `KeyguardStateMonitor … mIsShowing=true`, `isKeyguardShowing=true` (Android 16
 * on a Pixel prints these) and `KeyguardController … mKeyguardShowing=true`. `dumpsys-window-pixel-*.txt` in tests/fixtures/android/ are excerpts of a
 * Pixel 9 Pro XL on Android 16; the other fixtures stand for older layouts.
 *
 * A tap, a swipe or a text on a locked phone would land on the lock screen, so the
 * tools refuse them with DEVICE_LOCKED and tap nothing; a key stays allowed, so an
 * agent can wake the screen, and a swipe opens a lock screen that needs no more
 * (`secure=false`). An app shown over the lock screen (`occluded=true`,
 * `mKeyguardOccluded=true`: the camera, an alarm, a call) counts as unlocked. The owner's own input in a takeover is never refused.
 * An answer is kept for `ttlMs` (1 s) per device, and the owner's input since then
 * makes it stale (the owner may have unlocked the phone).
 */
const MARKERS = [
  /\bmShowingLockscreen=true\b/,
  /\bisStatusBarKeyguard=true\b/,
  /\bmDreamingLockscreen=true\b/,
  /\bisKeyguardShowing=true\b/,
  /KeyguardServiceDelegate[^\n]*\n(?:[ \t]+[^\n]*\n){0,3}?[ \t]+showing=true\b/,
  /KeyguardStateMonitor[^\n]*\n(?:[ \t]+[^\n]*\n){0,3}?[ \t]+mIsShowing=true\b/,
  /KeyguardController[^\n]*\n(?:[ \t]+[^\n]*\n){0,5}?[ \t]+mKeyguardShowing=true\b/,
];

// An app shown over the lock screen (the camera, an alarm, a call, an app that
// shows when locked) takes input as on an unlocked phone.
const OCCLUDED = [
  /\boccluded=true\b/,
  /\bmOccluded=true\b/,
  /\bOccluded=true\b/,
  /\bmKeyguardOccluded=true\b/,
];
// A lock screen that a swipe opens (no PIN, pattern or password).
const SECURE = [/\bsecure=true\b/, /\bmIsSecure=true\b/];
const INSECURE = [/\bsecure=false\b/, /\bmIsSecure=false\b/];

/**
 * What `dumpsys window` says of the lock screen: `{ locked, secure }`. `locked`:
 * it shows and no app is shown over it; `secure`: it needs more than a swipe
 * (true when that cannot be told).
 */
export function lockState(text) {
  const words = String(text);
  const shown = MARKERS.some((marker) => marker.test(words));
  const occluded = OCCLUDED.some((marker) => marker.test(words));
  const secure =
    SECURE.some((marker) => marker.test(words)) ||
    !INSECURE.some((marker) => marker.test(words));
  return { locked: shown && !occluded, secure };
}

/** Whether the text of `dumpsys window` says that the lock screen is in the way. */
export const lockScreenShown = (text) => lockState(text).locked;

/**
 * The lock screen of the phone behind `exec(args, options)` (an adb call on it)
 * now: `{ locked, secure }`. `cache` (a Map) keeps each `key`'s answer for
 * `ttlMs`, unless the owner gave input since (`since`, a time). An answer that
 * cannot be read counts as unlocked: the tool then runs as it would on an emulator.
 */
export async function phoneLocked(
  exec,
  { key, cache = new Map(), now = Date.now, since = 0, ttlMs = 1000 } = {},
) {
  const known = cache.get(key);
  const at = now();
  if (known && at - known.at < ttlMs && known.at >= since) return known.state;
  const answer = await exec(["shell", "dumpsys window"], {
    timeoutMs: 10000,
    maxBytes: 4 << 20,
  });
  const state =
    answer?.code === 0 ? lockState(answer.stdout) : { locked: false, secure: true };
  cache.set(key, { at, state });
  if (cache.size > 64) cache.delete(cache.keys().next().value);
  return state;
}

/**
 * Refuses an input of a tool on device `device` (its view) while it is a locked
 * phone. A swipe (`swipe: true`) is let through a lock screen that a swipe opens,
 * so an agent can open it.
 */
export async function refuseWhenLocked(call, device, { swipe = false } = {}) {
  if (device?.kind !== "phone") return;
  const { locked, secure } = await phoneLocked(
    (args, options) => call.adb(device.id, args, options),
    {
      key: device.id,
      cache: call.actions.locks,
      since: call.devices.ownerInputAt?.(device.id) ?? 0,
    },
  );
  if (locked && !(swipe && !secure)) throw refusal("DEVICE_LOCKED");
  // The swipe may unlock it: the next input asks again.
  if (locked) call.actions.locks.delete(device.id);
}
