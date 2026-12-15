// The web registry of mods: what each running mod's web part contributes to the owner's
// app, kept per kind in the owner's order of mods, then in registration order.
// mod-api.js fills it (ids namespaced, arguments validated), the loader clears a mod's
// items when it is disposed, and the app renders them through `useModItems(kind)`.
//
// Stored shapes per kind (every item also carries `modId` and `modName`, the mod's
// display name; ids are `mod:<modId>:<own id>`; texts are `{ de, en }`):
//   route    { id, path, component, title }            id from the page path ("" = /m/<id>)
//   menu     { id, label, icon, path, url }            icon an Icon name or null
//   search   { id, label, aliases, path, url }         aliases `{ de: [..], en: [..] }`
//   command  { id, label, aliases, run }
//   area     { area, component, cli }                  cli: null (all) or a list of CLI ids
//   part     { part, mode, version, component, cli }   mode "replace" | "wrap"; version the
//                                                      part version it was written for
//   token    { values }                                CSS custom properties, unchecked here
//   icon     { name, pathData }
//   message  { de, en }                                key → text per language
// `url` is the page's address in the app (`/m/<modId>` or `/m/<modId>/<path>`).
// Failures are `{ modId, where, message, at }`, where "import", "activate", "dispose"
// or a later task's place (a component that threw).
import { useCallback, useSyncExternalStore } from "react";

export const MOD_ITEM_KINDS = Object.freeze([
  "route",
  "menu",
  "search",
  "command",
  "area",
  "part",
  "token",
  "icon",
  "message",
]);

const errorText = (error) =>
  error instanceof Error ? error.message : String(error ?? "unknown error");

export function createRegistry() {
  const entries = new Map(MOD_ITEM_KINDS.map((kind) => [kind, []]));
  const listeners = new Set();
  const lists = new Map();
  let order = [];
  let failed = [];
  let synced = false;
  const loaded = new Set();
  let sequence = 0;

  const changed = (kinds = MOD_ITEM_KINDS) => {
    for (const kind of kinds) lists.delete(kind);
    for (const listener of [...listeners]) listener();
  };
  const checkKind = (kind) => {
    if (!entries.has(kind)) throw new TypeError(`registry: unknown kind "${kind}"`);
  };
  const rank = (modId) => {
    const index = order.indexOf(modId);
    return index < 0 ? order.length : index;
  };

  return {
    /** Adds `item` of `kind` for `modId`; returns its remove function. */
    add(kind, modId, item) {
      checkKind(kind);
      const list = entries.get(kind);
      if (item.id && list.some((entry) => entry.item.id === item.id))
        throw new TypeError(`${kind} "${item.id}" is already registered`);
      const entry = { modId, seq: sequence++, item: { ...item, modId } };
      list.push(entry);
      changed([kind]);
      return () => {
        const index = list.indexOf(entry);
        if (index < 0) return;
        list.splice(index, 1);
        changed([kind]);
      };
    },
    /** Says `modId`'s web part finished activating (loaded in this tab). */
    markLoaded(modId) {
      if (loaded.has(modId)) return;
      loaded.add(modId);
      changed([]);
    },
    isLoaded: (modId) => loaded.has(modId),
    /** Removes every item of `modId` (it is no longer loaded). */
    clear(modId) {
      if (loaded.delete(modId)) changed([]);
      const touched = [];
      for (const [kind, list] of entries) {
        const kept = list.filter((entry) => entry.modId !== modId);
        if (kept.length === list.length) continue;
        entries.set(kind, kept);
        touched.push(kind);
      }
      if (touched.length) changed(touched);
    },
    /** The owner's order of mod ids; items of mods not named come last. */
    setOrder(modIds) {
      if (modIds.join("\n") === order.join("\n")) return;
      order = [...modIds];
      changed();
    },
    /** Items of `kind`: owner order, then registration order; one array per change. */
    list(kind) {
      checkKind(kind);
      if (!lists.has(kind))
        lists.set(
          kind,
          Object.freeze(
            [...entries.get(kind)]
              .sort((a, b) => rank(a.modId) - rank(b.modId) || a.seq - b.seq)
              .map((entry) => entry.item),
          ),
        );
      return lists.get(kind);
    },
    subscribe(listener) {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
    /** Records a web failure of `modId` at `where`. */
    fail(modId, where, error) {
      failed = [...failed, { modId, where, message: errorText(error), at: Date.now() }];
      changed([]);
    },
    /** Drops the failures of `modId` (a new entry is about to load). */
    clearFailures(modId) {
      if (!failed.some((failure) => failure.modId === modId)) return;
      failed = failed.filter((failure) => failure.modId !== modId);
      changed([]);
    },
    failures: () => failed,
    /** Says the loader finished its first sync: what mods contribute is now known. */
    markSynced() {
      if (synced) return;
      synced = true;
      changed([]);
    },
    synced: () => synced,
  };
}

/** The registry of the owner's app. */
export const modRegistry = createRegistry();

/** The items of `kind` in `modRegistry`, re-rendering when they change. */
export function useModItems(kind, registry = modRegistry) {
  const read = useCallback(() => registry.list(kind), [registry, kind]);
  return useSyncExternalStore(registry.subscribe, read, read);
}

/** Whether the loader finished its first sync (until then pages may still arrive). */
export function useModsSynced(registry = modRegistry) {
  return useSyncExternalStore(registry.subscribe, registry.synced, registry.synced);
}

/** Whether this tab finished loading the web part of `modId`. */
export function useModLoaded(modId, registry = modRegistry) {
  const read = () => registry.isLoaded(modId);
  return useSyncExternalStore(registry.subscribe, read, read);
}

/** The web failures recorded in `modRegistry`. */
export function useModFailures(registry = modRegistry) {
  return useSyncExternalStore(registry.subscribe, registry.failures, registry.failures);
}
