// Loads the web parts of the running mods into the owner's app. `syncMods(data)` takes
// the `mods` live topic's data and brings the registry in line with it: each enabled
// mod with a `web.entry` is imported and activated once per entry, in the owner's
// order; a mod that disappears, is disabled or changes its entry is disposed and its
// items cleared. A failing import, `activate` or dispose is recorded as that mod's
// failure and never stops the others. Calls are serialized and coalesced, so rapid
// updates and React StrictMode's double effects never activate an entry twice.
import { createModApi } from "./mod-api.js";
import { modRegistry } from "./registry.js";
import { modsOff as tabModsOff } from "./mods-off.js";

const ACTIVATE_LIMIT_MS = 10_000;

const defaultImport = (url) => import(/* @vite-ignore */ url);

function within(promise, ms, what) {
  let timer;
  const limit = new Promise((_, reject) => {
    timer = setTimeout(() => reject(new Error(`${what} took longer than ${ms} ms`)), ms);
  });
  return Promise.race([promise, limit]).finally(() => clearTimeout(timer));
}

/** The mods to load from the topic's `data`, in the owner's order. */
export function wantedMods(data, off) {
  if (off || !data || data.enabledGlobally === false || !Array.isArray(data.mods))
    return [];
  return data.mods
    .filter((mod) => mod?.enabled && typeof mod.web?.entry === "string")
    .sort((a, b) => (a.order ?? 0) - (b.order ?? 0) || a.id.localeCompare(b.id));
}

/**
 * A loader over `registry`. `modsOff()` says whether the tab runs without mods; the
 * rest (`React`, `navigate`, `request`, `language`, `useLanguage`, `useTopic`, `ui`)
 * goes to each mod's api and may be replaced per call through `syncMods`' `host`.
 */
export function createModLoader({
  registry = modRegistry,
  modsOff = tabModsOff,
  timeoutMs = ACTIVATE_LIMIT_MS,
  ...host
} = {}) {
  // modId → { entry, dispose, revoke } of the entry loaded (or failed) last.
  const active = new Map();
  let hostDeps = host;
  let wanted = null;
  let running = null;

  // A registry view that stops taking items once its activation is revoked.
  function scoped(modId) {
    let live = true;
    return {
      registry: {
        ...registry,
        add(kind, id, item) {
          if (!live) throw new Error(`mod ${modId} is no longer active`);
          return registry.add(kind, id, item);
        },
      },
      revoke() {
        live = false;
        registry.clear(modId);
      },
    };
  }

  function unload(modId) {
    const current = active.get(modId);
    active.delete(modId);
    current.revoke();
    if (typeof current.dispose !== "function") return;
    try {
      current.dispose();
    } catch (error) {
      registry.fail(modId, "dispose", error);
    }
    registry.clear(modId);
  }

  async function load(record, importModule) {
    const entry = record.web.entry;
    const scope = scoped(record.id);
    const current = { entry, dispose: null, revoke: scope.revoke };
    active.set(record.id, current);
    registry.clearFailures(record.id);
    let where = "import";
    try {
      const module = await within(importModule(entry), timeoutMs, "import");
      if (typeof module?.activate !== "function")
        throw new Error("the web entry does not export activate(api)");
      where = "activate";
      const api = createModApi({
        ...hostDeps,
        mod: {
          id: record.id,
          version: record.manifest?.version ?? "",
          name: record.manifest?.name || record.id,
        },
        registry: scope.registry,
      });
      const activation = Promise.resolve().then(() => module.activate(api));
      // A late dispose of an activation that timed out still runs.
      activation.then(
        (dispose) => {
          if (active.get(record.id) !== current && typeof dispose === "function")
            dispose();
        },
        () => {},
      );
      const dispose = await within(activation, timeoutMs, "activate");
      if (active.get(record.id) !== current) return;
      current.dispose = dispose;
    } catch (error) {
      scope.revoke();
      registry.fail(record.id, where, error);
    }
  }

  async function apply({ data, importModule }) {
    const mods = wantedMods(data, modsOff());
    const entries = new Map(mods.map((mod) => [mod.id, mod.web.entry]));
    for (const [modId, current] of [...active])
      if (entries.get(modId) !== current.entry) unload(modId);
    registry.setOrder(mods.map((mod) => mod.id));
    for (const mod of mods) if (!active.has(mod.id)) await load(mod, importModule);
    registry.markSynced?.();
  }

  async function drain() {
    try {
      while (wanted) {
        const next = wanted;
        wanted = null;
        await apply(next);
      }
    } finally {
      running = null;
    }
  }

  return {
    /** Brings the loaded mods in line with the `mods` topic `data`. */
    syncMods(data, { importModule = defaultImport, host: replaced } = {}) {
      if (replaced) hostDeps = { ...hostDeps, ...replaced };
      wanted = { data, importModule };
      // Started on a microtask so calls of the same tick coalesce into one.
      if (!running) running = Promise.resolve().then(drain);
      return running;
    },
  };
}

const appLoader = createModLoader();

/** `syncMods` of the owner's app, over `modRegistry`. */
export const syncMods = (data, options) => appLoader.syncMods(data, options);
