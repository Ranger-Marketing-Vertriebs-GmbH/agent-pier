import { refusal } from "./device-registry.js";

/*
 * Whether a real phone shows its lock screen (AGENTPIER-515). Android has no adb
 * command that says so, so `dumpsys window` is read for the markers its versions
 * print while the keyguard shows: `mShowingLockscreen=true` and
 * `isStatusBarKeyguard=true` (older), `mDreamingLockscreen=true` (a screen saver
 * over the lock screen), `KeyguardServiceDelegate … showing=true` and
 * `KeyguardStateMonitor … mIsShowing=true`, and `KeyguardController …
 * mKeyguardShowing=true` (newer layouts). The fixtures in tests/fixtures/android/
 * stand for them until the owner's own phone gives real ones.
 *
 * A tap, a swipe or a text on a locked phone would land on the lock screen, so the
 * tools refuse them with DEVICE_LOCKED and tap nothing; a key stays allowed, so an
 * agent can wake the screen. The owner's own input in a takeover is never refused.
 * An answer is kept for `ttlMs` (1 s) per device, and the owner's input since then
 * makes it stale (the owner may have unlocked the phone).
 */
const MARKERS = [
  /\bmShowingLockscreen=true\b/,
  /\bisStatusBarKeyguard=true\b/,
  /\bmDreamingLockscreen=true\b/,
  /KeyguardServiceDelegate[^\n]*\n(?:[ \t]+[^\n]*\n){0,3}?[ \t]+showing=true\b/,
  /KeyguardStateMonitor[^\n]*\n(?:[ \t]+[^\n]*\n){0,3}?[ \t]+mIsShowing=true\b/,
  /KeyguardController[^\n]*\n(?:[ \t]+[^\n]*\n){0,5}?[ \t]+mKeyguardShowing=true\b/,
];

/** Whether the text of `dumpsys window` says that the lock screen shows. */
export const lockScreenShown = (text) =>
  MARKERS.some((marker) => marker.test(String(text)));

/**
 * Whether the phone behind `exec(args, options)` (an adb call on it) is locked now.
 * `cache` (a Map) keeps each `key`'s answer for `ttlMs`, unless the owner gave
 * input since (`since`, a time). An answer that cannot be read counts as unlocked:
 * the tool then runs as it would on an emulator.
 */
export async function phoneLocked(
  exec,
  { key, cache = new Map(), now = Date.now, since = 0, ttlMs = 1000 } = {},
) {
  const known = cache.get(key);
  const at = now();
  if (known && at - known.at < ttlMs && known.at >= since) return known.locked;
  const answer = await exec(["shell", "dumpsys window"], {
    timeoutMs: 10000,
    maxBytes: 4 << 20,
  });
  const locked = answer?.code === 0 && lockScreenShown(answer.stdout);
  cache.set(key, { at, locked });
  if (cache.size > 64) cache.delete(cache.keys().next().value);
  return locked;
}

/** Refuses an input of a tool on device `device` (its view) while it is a locked phone. */
export async function refuseWhenLocked(call, device) {
  if (device?.kind !== "phone") return;
  const locked = await phoneLocked(
    (args, options) => call.adb(device.id, args, options),
    {
      key: device.id,
      cache: call.actions.locks,
      since: call.devices.ownerInputAt?.(device.id) ?? 0,
    },
  );
  if (locked) throw refusal("DEVICE_LOCKED");
}
