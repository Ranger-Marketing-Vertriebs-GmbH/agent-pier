// "Start without mods" for one browser tab: `?mods=off` in the address turns the mods'
// web parts off and keeps that in sessionStorage, so it survives navigation inside the
// tab, until the owner turns them on again (the banner, Task 10).

const KEY = "agentpier-mods-off";

/** The switch over `storage` and `location`; either may be absent (no browser). */
export function createModsOff({ storage, location } = {}) {
  const write = (run) => {
    try {
      run();
    } catch {
      // Storage refused (private mode): the switch holds for this page only.
    }
  };
  let off = false;
  try {
    off = storage?.getItem(KEY) === "1";
  } catch {
    off = false;
  }
  if (new URLSearchParams(location?.search ?? "").get("mods") === "off") {
    off = true;
    write(() => storage?.setItem(KEY, "1"));
  }
  return {
    modsOff: () => off,
    turnModsOff() {
      off = true;
      write(() => storage?.setItem(KEY, "1"));
    },
    turnModsOn() {
      off = false;
      write(() => storage?.removeItem(KEY));
    },
  };
}

const browser = typeof window === "undefined" ? undefined : window;
const tab = createModsOff({
  storage: (() => {
    try {
      return browser?.sessionStorage;
    } catch {
      return undefined;
    }
  })(),
  location: browser?.location,
});

export const modsOff = tab.modsOff;
export const turnModsOff = tab.turnModsOff;
export const turnModsOn = tab.turnModsOn;

// `href` as an in-app address (path, query, hash) with the `mods` parameter set to
// "off" / removed; `base` resolves a relative `href` (the current address).
function rewritten(href, base, change) {
  const url = new URL(href, base);
  change(url.searchParams);
  return `${url.pathname}${url.search}${url.hash}`;
}

/** The address of `href` that starts the tab without mods. */
export const withModsOff = (href, base) =>
  rewritten(href, base, (params) => params.set("mods", "off"));

/** The address of `href` without the `mods` parameter (mods on again). */
export const withoutModsOff = (href, base) =>
  rewritten(href, base, (params) => params.delete("mods"));
