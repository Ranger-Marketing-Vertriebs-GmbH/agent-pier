// The live `mods` state topic, owner only: every mod with its status, pushed after
// every store write and every status change of a mod process.

const owner = (principal) => principal?.role === "owner";

/** The `mods` state topic definition for LiveHub#define. */
export function modsTopic(services) {
  return {
    name: "mods",
    mode: "state",
    authorize: owner,
    scopeKey: () => "owner",
    // The same object as GET /api/mods, the topic's fallback path.
    read: () => ({
      enabledGlobally: services.mods?.enabledGlobally ?? false,
      mods: services.mods?.list() ?? [],
    }),
  };
}

/** Invalidates the topic on `hub` (services.live, absent until it exists). */
export function modsChanged(hub) {
  hub?.invalidate("mods");
}
