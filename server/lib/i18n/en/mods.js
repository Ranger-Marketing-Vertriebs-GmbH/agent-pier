/** English counterpart of de/mods.js with identical keys. */
export const mods = Object.freeze({
  sessionUnknown: "This session does not exist or mods may not use it.",
  notInstalled: "This mod is not installed yet. Approve it first.",
  noPending: "No request of this mod is waiting for approval.",
  pendingChanged:
    "The request of this mod has changed. Review it again before approving.",
  toolUnknown: "This mod tool does not exist or is not available here.",
  updateInvalid: "The mod settings are invalid.",
  pendingNewTitle: (name) => `New mod waiting for approval: ${name}`,
  pendingChangeTitle: (name) => `Mod change waiting for approval: ${name}`,
  inboxTitle: (name) => `Mod “${name}” is waiting for approval`,
  pendingPreview: "Open AgentPier to review and approve the mod.",
  // Mod store and manifest (mod-store.js, mod-manifest.js).
  draftRefused: (reason) => `Mod draft refused: ${reason}`,
  modUnknown: (id) => `Unknown mod: ${id}`,
  modLimit: (max) => `There are already ${max} mods. Delete one before adding another.`,
  revisionUnknown: "Unknown mod revision.",
  indexUnreadable: "The mod index is unreadable.",
  noPrevious: "The mod has no previous revision.",
  settingsInvalid: "Invalid mod settings.",
  settingInvalid: (key) => `Invalid mod setting: ${key}`,
  manifestInvalid: (issue) => `Invalid mod manifest: ${issue}`,
  routeTimeout: "The mod did not answer in time.",
  routeResult: "The mod answered with something that is not JSON or is too large.",
  routeFailed: "The mod could not answer the request.",
  docsMissing: "This documentation is not available in this installation.",
  liveUnknown: "This mod has no such live topic.",
});
