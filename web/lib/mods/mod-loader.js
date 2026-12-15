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
 * Whether the app knows, without a mod list, that no mod will load: the tab or the
 * server has mods off, or the `mods` topic failed before any list arrived. A mod page
 * then shows "not available" instead of loading forever.
 */
export function settledWithoutList({ data, error, off }) {
  if (off || data?.enabledGlobally === false) return true;
  return Boolean(error) && !Array.isArray(data?.mods);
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
  let scheduled = null;

  // A registry view that stops taking items once its activation is revoked.
  function scoped(modId) {
    let live = true;
    return {
      isLive: () => live,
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

  const runDispose = (modId, dispose) => {
    if (typeof dispose !== "function") return;
    try {
      dispose();
    } catch (error) {
      registry.fail(modId, "dispose", error);
    }
  };

  function unload(modId) {
    const current = active.get(modId);
    active.delete(modId);
    current.gone = true;
    current.revoke();
    runDispose(modId, current.dispose);
    // Items a dispose added on its way out go too.
    registry.clear(modId);
  }

  async function load(record, importModule) {
    const entry = record.web.entry;
    const scope = scoped(record.id);
    // `gone`: unloaded or given up; a dispose that arrives later runs at once.
    const current = {
      entry,
      dispose: null,
      revoke: scope.revoke,
      gone: false,
      settled: false,
    };
    active.set(record.id, current);
    let where = "import";
    try {
      const module = await within(importModule(entry), timeoutMs, "import");
      // Removed or replaced during its import: never activated.
      if (current.gone) return;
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
        isActive: () => scope.isLive() && !current.gone,
      });
      const activation = Promise.resolve().then(() => module.activate(api));
      // A dispose that arrives after the load was given up or unloaded still runs.
      activation.then(
        (dispose) => {
          if (current.gone) runDispose(record.id, dispose);
          else current.dispose = dispose;
        },
        () => {},
      );
      await within(activation, timeoutMs, "activate");
      if (!current.gone) registry.markLoaded?.(record.id);
      // Loaded: the host may tell the server (web-reports.js); its failure is not ours.
      if (!current.gone)
        try {
          hostDeps.onLoaded?.(record);
        } catch {
          // Reporting never fails a load.
        }
    } catch (error) {
      if (current.gone) return;
      current.gone = true;
      scope.revoke();
      registry.fail(record.id, where, error);
    } finally {
      current.settled = true;
      markIfSettled();
    }
  }

  // Synced once every load still wanted has settled (loaded, failed or given up).
  function markIfSettled() {
    for (const current of active.values()) if (!current.settled) return;
    registry.markSynced?.();
  }

  function apply({ data, importModule }) {
    const mods = wantedMods(data, modsOff());
    const entries = new Map(mods.map((mod) => [mod.id, mod.web.entry]));
    // Failures of a mod about to load anew go first, so a dispose failure recorded
    // while unloading its previous entry stays visible.
    for (const mod of mods)
      if (active.get(mod.id)?.entry !== mod.web.entry) registry.clearFailures(mod.id);
    for (const [modId, current] of [...active]) {
      if (entries.get(modId) === current.entry) continue;
      unload(modId);
      // Gone from the list for good: its failures go with it.
      if (!entries.has(modId)) registry.clearFailures(modId);
    }
    registry.setOrder(mods.map((mod) => mod.id));
    // In parallel and not awaited by the next update: a hung mod holds up neither the
    // others nor its own removal; the registry keeps the owner's order.
    const started = mods
      .filter((mod) => !active.has(mod.id))
      .map((mod) => load(mod, importModule));
    markIfSettled();
    return Promise.all(started);
  }

  return {
    /**
     * Brings the loaded mods in line with the `mods` topic `data`; resolves when the
     * loads this update started have settled.
     */
    syncMods(data, { importModule = defaultImport, host: replaced } = {}) {
      if (replaced) hostDeps = { ...hostDeps, ...replaced };
      wanted = { data, importModule };
      // Applied on a microtask so calls of the same tick coalesce into one.
      if (!scheduled)
        scheduled = Promise.resolve().then(() => {
          scheduled = null;
          const next = wanted;
          wanted = null;
          return apply(next);
        });
      return scheduled;
    },
  };
}

const appLoader = createModLoader();

/** `syncMods` of the owner's app, over `modRegistry`. */
export const syncMods = (data, options) => appLoader.syncMods(data, options);
