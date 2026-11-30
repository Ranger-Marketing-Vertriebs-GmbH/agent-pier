import { bridgeError } from "../../protocol/frames.js";
import { Runner } from "./wda-client.js";

/*
 * One iPhone's WebDriverAgent runner as iphone-runner.js reaches it, through its
 * usbmux forwards: the stage-2 Runner (wda-client.js) with a phone's rules.
 *
 * - WDA's own errors are DEVICE_IPHONE_DRIVER_FAILED. A /status that times out
 *   counts as alive (WDA serves one route at a time); only a refused or reset
 *   connection means the runner is gone.
 * - XCTest cannot enter a passcode: tap, swipe, type, `source` and `screenshot`
 *   answer DEVICE_LOCKED while WDA says the screen is locked (asked at most every
 *   LOCK_CACHE_MS), instead of acting on the lock screen.
 * - Keys: `homescreen` (on a locked phone it tries /wda/unlock, which helps only
 *   without a passcode, then answers DEVICE_LOCKED), `volumeUp` and `volumeDown`
 *   (/wda/pressButton). The side button is never pressed: a passcode phone that
 *   AgentPier locked could not be unlocked again.
 */
export const LOCK_CACHE_MS = 1000;
const IPHONE_KEYS = Object.freeze({
  homescreen: null,
  volumeUp: "volumeUp",
  volumeDown: "volumeDown",
});
export const IPHONE_UI_KEYS = Object.freeze(Object.keys(IPHONE_KEYS));

/** One iPhone's runner, through its forwards: the stage-2 Runner, a phone's rules. */
export class IphoneRunner extends Runner {
  constructor({ lockCacheMs = LOCK_CACHE_MS, runnerId, ...rest }) {
    super({ ...rest, failedCode: "DEVICE_IPHONE_DRIVER_FAILED" });
    this.lockCacheMs = lockCacheMs;
    this.runnerId = runnerId;
    this.lockRead = null;
  }

  /**
   * Whether the runner is there. WDA serves one route at a time, so a /status that
   * waits behind a slow call of someone else's times out: that counts as there.
   * Only a refused or reset connection (the forward cannot reach the phone's port)
   * means gone. `strict` (a start waiting for WDA) wants it ready.
   */
  async alive({ strict = false } = {}) {
    try {
      return (await this.status())?.ready === true;
    } catch (error) {
      if (strict || error?.gone) return false;
      return error?.detail === "timeout";
    }
  }

  async isLocked({ fresh = false } = {}) {
    const now = Date.now();
    if (fresh || !this.lockRead || now - this.lockRead.at >= this.lockCacheMs)
      this.lockRead = { at: now, locked: await this.locked() };
    return this.lockRead.locked;
  }

  // XCTest cannot enter a passcode: input on a locked phone is refused.
  async unlocked() {
    if (await this.isLocked()) throw bridgeError("DEVICE_LOCKED");
  }

  async key(key) {
    if (!Object.hasOwn(IPHONE_KEYS, key)) throw bridgeError("DEVICE_KEY_NOT_SUPPORTED");
    if (key !== "homescreen") {
      await this.pressButton(IPHONE_KEYS[key]);
      return {};
    }
    if (await this.isLocked({ fresh: true })) {
      // On a passcode phone WDA gives up after about 7 s ("Timed out while waiting
      // until the screen gets unlocked"): the lock state, read again, decides.
      try {
        await this.unlock();
      } catch (error) {
        if (error?.gone) throw error;
      }
      if (await this.isLocked({ fresh: true })) throw bridgeError("DEVICE_LOCKED");
      return {};
    }
    await this.call("POST", "/wda/homescreen");
    return {};
  }

  async source() {
    await this.unlocked();
    return super.source();
  }

  async screenshot() {
    await this.unlocked();
    return this.screenshotPng();
  }
}
