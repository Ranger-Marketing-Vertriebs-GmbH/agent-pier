export const paginationCopy = {
  listPaginationAriaLabel: (value1) => `${value1}: pages`,
  totalCountPrefix: " of ",
  previousPageLabel: (value1) => `${value1}: previous page`,
  pageNumberPrefix: "Page ",
  nextPageLabel: (value1) => `${value1}: next page`,
};
export const apiCopy = {
  requestFailed: (value1) => `Request failed (${value1})`,
  timedOut: "The server did not answer in time.",
  unreachable: "AgentPier is unreachable. Check that it is running.",
};
export const imageViewerCopy = {
  title: "Image viewer",
  close: "Close image viewer",
  download: "Download",
  share: "Share",
  missing: "Image no longer available.",
};
export const fileLinkCopy = {
  failed: "The file could not be saved.",
  title: "Save file",
  tap: "Tap to save",
};
export const copyButtonCopy = {
  copied: "Copied",
  failed: "Copy failed. Select the text and copy it manually.",
};
export const addPickerCopy = {
  placeholder: (type) => `Add ${type} …`,
  fieldLabel: (type) => `Add ${type}`,
  listLabel: (type) => `${type}: options`,
  matches: (count) => (count === 1 ? "1 match" : `${count} matches`),
  addTyped: (name) => `Add “${name}”`,
  noMatches: "No matches",
  searching: "Searching …",
  searchFailed: "The search failed. Change the text to try again.",
  alreadyGranted: "already granted",
  more: (count) => `${count} more – refine the search`,
  mode: "Mode",
  modeLabel: "Mode for new items",
  add: (count) => (count > 0 ? `Add ${count}` : "Add"),
};
export const grantPickerCopy = {
  search: (list) => `Search ${list}`,
  count: (shown, total) => `${shown} of ${total}`,
  allowed: (count) => `Allowed in this session · ${count}`,
  noneAllowed: "Nothing allowed yet.",
  noMatches: (query) => `No matches for “${query}”`,
  remove: (name) => `Remove ${name}`,
  allowedTag: "allowed",
};
export const skeletonCopy = {
  loading: "Loading",
};
export const capabilityGateCopy = {
  unknownRuntime: "The agent's runtime",
  fallback: (runtime) => `${runtime} does not offer this.`,
  reasons: {
    runtimeUnknown: (runtime) =>
      `Not available: this AgentPier has no runtime “${runtime}”.`,
    hermesNotYetSupported: () => "Not available for Hermes agents yet.",
    advancedSettingsUnsupported: (runtime) =>
      `${runtime} has no advanced settings in AgentPier yet.`,
    memoryWikiUnsupported: (runtime) => `${runtime} keeps no memory wiki.`,
    usageUnsupported: (runtime) => `${runtime} records no token usage.`,
    semanticMemoryUnsupported: (runtime) =>
      `${runtime} loads an agent's memory into every chat and has no memory search.`,
  },
};
export const componentsCopy = {
  splitDivider: "Resize panes",
  dockedPanelResize: "Resize panel",
};
export const storageMarkCopy = {
  vault: "Key vault",
  file: "File",
  because: (reason) => `: ${reason}`,
};
