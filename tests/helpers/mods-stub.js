// The answer of `GET /api/mods` in the browser fixtures that mock the whole API: no
// mods, with the shape of the real route. The owner app follows the live topic `mods`
// on every page (the web part loader), so a fixture that throws on unknown paths
// answers it with this; the live stub reads the topic through the page and gets the
// same answer. Specs that talk to the real server need nothing.
export const noMods = Object.freeze({ enabledGlobally: true, mods: [] });

/** True for the read of the mods list, with or without the `/api` prefix. */
export const isModsRead = (method, path) =>
  method === "GET" && /^(?:\/api)?\/mods$/.test(path);
