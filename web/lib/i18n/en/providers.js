import { tokenFileReasonCopy } from "./repositories.js";
export const providerCopy = {
  section: "API provider & model",
  provider: "API provider",
  native: "Native tool defaults",
  search: "Search models",
  model: "Provider model",
  chooseModel: "Choose model",
  missingModel: "The saved model is unavailable in the current catalog.",
  modelRequired: "Choose a model to start the session.",
  noModels: "No matching models found for this CLI.",
  contextRequired: "context required",
  modelsNeedContext: (count) =>
    `${count} ${count === 1 ? "model needs" : "models need"} a context size before ${count === 1 ? "it" : "they"} can be used. Set it in the connection settings:`,
  setContext: (id) => `Set the context of ${id}`,
  loading: "Loading provider models …",
  providersLoading: "Loading providers …",
  refresh: "Refresh model catalog",
  retry: "Reload providers",
  bundled: "Bundled catalog",
  cached: "Saved catalog",
  current: "Current catalog",
  stale: "Check the revision; a newer catalog may be available.",
  catalogDate: "Catalog revision",
  source: "Metadata source",
  limits: "Model limits",
  context: "Reported context window",
  routingContext: "Context at routing provider",
  output: "Maximum output",
  assumedContext: "CLI context from configuration",
  unknown: "Not specified",
  tokens: (value) => `${value} tokens`,
  contextNotice:
    "These details come from the catalog. Routing, account access and the CLI may further limit the usable window.",
  responses: "Responses API access confirmed",
  responsesNote:
    "My Z.ai account allows the Responses API for Codex. Chat Completions access alone is not sufficient.",
  claudeNotice:
    "Anthropic does not support this Claude Code connection for other providers’ models. The CLI checks the model and context on startup.",
  keyRemove: "Remove saved API key",
  keyMissing: "API key missing",
  keySaved: "API key saved",
  keyHelp:
    "The API key is used for the selected provider. An empty field keeps the saved key; changes apply to new sessions.",
  switchKey: "When switching providers, enter a new API key or remove the saved key.",
  configuredModel: (id) => `Configured provider model: ${id}`,
  modelDetails: "Context & provider",
  restart: "Switching models requires a new session.",
  accountDetails: "Provider model & context",
  // Where the key of a provider connection or a catalog-provider account is kept
  // (key-storage.js); the reasons GitHub tokens share read as theirs.
  keyStorage: {
    vault: "Key in the key vault.",
    // A reason code this web app does not know still says the key is a file.
    file: (reason) => {
      const text =
        reason === "plain-http"
          ? "the endpoint uses plain HTTP, which the key vault does not send keys over"
          : Object.hasOwn(tokenFileReasonCopy, reason)
            ? tokenFileReasonCopy[reason]
            : null;
      return text ? `Key is a readable file: ${text}.` : "Key is a readable file.";
    },
    missingConnection:
      "Key is no longer in the key vault. Edit the connection and enter the key again.",
    missingAccount:
      "Key is no longer in the key vault. Edit the account and enter the key again.",
    // An agent service key (speech recognition, web search) entered on its own page.
    missingService: "Key is no longer in the key vault. Enter it again.",
  },
};
