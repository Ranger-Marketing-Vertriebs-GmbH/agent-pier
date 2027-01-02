import { isMacPlatform } from "../../../app/search-shortcut.js";

/**
 * Whether a key event carries the shortcut modifier of the computer the live view runs
 * on, and only that one: Command on a Mac, Control elsewhere. The browser in the
 * picture may run on a computer with the other one; the server then presses that
 * (browser-input.js, `primary`). `browser`: the navigator that names the platform.
 */
export function primaryShortcut(event, browser = globalThis.navigator) {
  return isMacPlatform(browser)
    ? event.metaKey === true && event.ctrlKey !== true
    : event.ctrlKey === true && event.metaKey !== true;
}
