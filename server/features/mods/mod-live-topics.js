import { liveTopicName } from "./mod-live.js";

// The live hub's topics of mods: `mod.<id>.<name>` exists while the service
// supervises the mod's process (also while it waits in crash backoff, when a read
// answers MOD_NOT_RUNNING) and only for a mod with the `live` permission and its
// declared names. Owner only; the read asks the mod's process.
const owner = (principal) => principal?.role === "owner";

export function createModTopics({ hub, store, read, log }) {
  const defined = new Map(); // mod id -> the topic names defined on the hub
  const usable = typeof hub?.define === "function" && typeof hub?.remove === "function";

  const drop = (id) => {
    for (const name of defined.get(id) ?? []) hub.remove(name);
    defined.delete(id);
  };

  return {
    drop,
    dropAll: () => [...defined.keys()].forEach(drop),
    /** Defines the topics of the mod's installed manifest, replacing earlier ones. */
    sync(id) {
      if (!usable) return;
      drop(id);
      let record;
      try {
        record = store.get(id);
      } catch {
        return;
      }
      const { permissions = [], live = [] } = record.manifest ?? {};
      if (!record.revision || !permissions.includes("live")) return;
      const names = [];
      defined.set(id, names);
      for (const declared of live) {
        const name = liveTopicName(id, declared);
        try {
          hub.define({
            name,
            mode: "state",
            authorize: owner,
            scopeKey: () => "owner",
            read: async () => {
              try {
                return await read(id, declared);
              } catch (error) {
                // A mod in backoff is an answer for the reader, not a server fault.
                if (error?.code === "MOD_NOT_RUNNING") error.expected = true;
                throw error;
              }
            },
          });
          names.push(name);
        } catch (error) {
          // An id the hub's topic names refuse (a trailing or doubled dash).
          log(id, `Live topic ${declared} is not offered: ${error?.message ?? error}`);
        }
      }
    },
  };
}
