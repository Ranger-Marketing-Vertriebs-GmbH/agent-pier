import { adapterSources, DEFAULT_ROUTING, TOOL_SEARCH_TOOLS } from "./endpoint-routes.js";

const adapterFields = (endpoint) => ({
  routing: { ...DEFAULT_ROUTING, ...(endpoint?.routing || {}) },
  adapterCapabilities: structuredClone(endpoint?.adapterCapabilities || {}),
  // Draft-only: the saved values, restored where an unshown proposal replaced them.
  savedCapabilities: structuredClone(endpoint?.adapterCapabilities || {}),
  thinkTagExtraction: endpoint?.thinkTagExtraction === true,
  toolSearch: Object.fromEntries(
    TOOL_SEARCH_TOOLS.map((tool) => [tool, endpoint?.toolSearch?.[tool] === true]),
  ),
  capabilityProposal: {},
  // Draft-only: fields the user changed, which a re-test never overwrites.
  capabilityEdits: {},
});

// Choosing a preset sets these fields of the draft.
export const PRESETS = {
  ollama: {
    openaiBaseUrl: "http://127.0.0.1:11434/v1",
    anthropicBaseUrl: "http://127.0.0.1:11434",
    protocols: { messages: true, responses: true, chatCompletions: true },
    authHeader: "",
  },
  llamacpp: {
    openaiBaseUrl: "http://127.0.0.1:8080/v1",
    anthropicBaseUrl: "http://127.0.0.1:8080",
    protocols: { messages: false, responses: false, chatCompletions: true },
    authHeader: "",
  },
  azure: {
    openaiBaseUrl: "",
    anthropicBaseUrl: "",
    protocols: { messages: false, responses: true, chatCompletions: true },
    // Azure takes its API key in the api-key header.
    authHeader: "api-key",
    // Azure has no Anthropic Messages API: the URL is not derived from the OpenAI URL.
    anthropicAuto: false,
  },
  custom: {
    openaiBaseUrl: "",
    anthropicBaseUrl: "",
    protocols: { messages: false, responses: false, chatCompletions: true },
    authHeader: "",
  },
};

// The base URL each preset expects, shown while its URL field is empty.
export const PRESET_URL_PATTERNS = {
  azure: "https://<resource>.openai.azure.com/openai/v1",
};

// Presets the API provider list offers as their own entries ("endpoint:<preset>").
export const LISTED_PRESETS = ["ollama", "llamacpp", "azure"];

const PRESET_CHOICE = /^endpoint:(.+)$/;

/** The API provider choice of a draft: a listed preset or the provider itself. */
export const providerChoice = (providerId, endpoint) =>
  providerId === "endpoint" && LISTED_PRESETS.includes(endpoint?.preset)
    ? `endpoint:${endpoint.preset}`
    : providerId;

/** Provider id and endpoint preset of an API provider choice. */
export function parseProviderChoice(value) {
  const preset = PRESET_CHOICE.exec(value)?.[1];
  if (preset && LISTED_PRESETS.includes(preset))
    return { providerId: "endpoint", preset };
  return { providerId: value, preset: value === "endpoint" ? "custom" : "ollama" };
}

export function initialEndpoint(connection, preset = "ollama") {
  if (connection?.endpoint)
    return {
      ...structuredClone(connection.endpoint),
      anthropicBaseUrl: connection.endpoint.anthropicBaseUrl || "",
      authHeader: connection.endpoint.authHeader || "",
      models: structuredClone(connection.endpoint.models || []).map((model) => ({
        ...model,
        images: model.images ?? null,
      })),
      ...adapterFields(connection.endpoint),
      // A saved Anthropic URL that is the one derived from the OpenAI URL follows it;
      // one set or cleared by hand is never overwritten (AGENTPIER-398).
      anthropicAuto:
        connection.endpoint.preset !== "azure" &&
        Boolean(connection.endpoint.anthropicBaseUrl) &&
        connection.endpoint.anthropicBaseUrl ===
          suggestAnthropicUrl(connection.endpoint.openaiBaseUrl || ""),
    };
  return {
    preset,
    ...structuredClone(PRESETS[preset]),
    models: [],
    lastTest: null,
    ...adapterFields(null),
  };
}

// Proposed values for protocols no CLI reaches through the adapter were never shown,
// so they are not kept: the saved value comes back, or the field is left out. Values the
// user changed stay.
function withoutUnusedProposals(draft) {
  const used = new Set(adapterSources(draft));
  const proposal = draft.capabilityProposal || {};
  const edits = draft.capabilityEdits || {};
  const saved = draft.savedCapabilities || {};
  const capabilities = {};
  for (const [source, values] of Object.entries(draft.adapterCapabilities)) {
    const kept = Object.fromEntries(
      Object.entries(values).flatMap(([name, value]) => {
        if (
          used.has(source) ||
          !(name in (proposal[source] || {})) ||
          edits[source]?.[name]
        )
          return [[name, value]];
        return name in (saved[source] || {}) ? [[name, saved[source][name]]] : [];
      }),
    );
    if (Object.keys(kept).length) capabilities[source] = kept;
  }
  return { ...draft, adapterCapabilities: capabilities };
}

// A test result only describes the address and key it ran against.
export const withoutTest = (draft) => ({
  ...withoutUnusedProposals(draft),
  lastTest: null,
  modelsTruncated: false,
  capabilityProposal: {},
});

export const suggestAnthropicUrl = (url) =>
  url.trim().replace(/\/+$/, "").replace(/\/v1$/, "");

const origin = (url) => {
  try {
    return new URL(url).origin;
  } catch {
    return url;
  }
};

/**
 * Keeps the Anthropic URL derived from the OpenAI URL until the user edits it. Models
 * detected on one server do not belong to another: a new origin leaves them out
 * (draft-only `parkedModels`, so typing the old address again brings them back);
 * manual models stay.
 */
export const withOpenaiUrl = (draft, value) => {
  const next = {
    ...draft,
    openaiBaseUrl: value,
    ...(draft.anthropicAuto !== false
      ? { anthropicBaseUrl: suggestAnthropicUrl(value) }
      : {}),
  };
  const [before, after] = [origin(draft.openaiBaseUrl || ""), origin(value)];
  if (before === after) return next;
  const detected = draft.models.filter((model) => model.source === "detected");
  const manual = draft.models.filter((model) => model.source !== "detected");
  const parked = detected.length
    ? { origin: before, models: detected }
    : draft.parkedModels || null;
  const restored =
    draft.parkedModels?.origin === after
      ? draft.parkedModels.models.filter(
          (model) => !manual.some((item) => item.modelId === model.modelId),
        )
      : [];
  return { ...next, models: [...restored, ...manual], parkedModels: parked };
};

// Mirrors the server's endpointOrigins: the sorted set of non-empty origins.
const origins = (endpoint) =>
  [
    ...new Set(
      [endpoint.openaiBaseUrl, endpoint.anthropicBaseUrl]
        .map((url) => (url || "").trim())
        .filter(Boolean)
        .map(origin),
    ),
  ]
    .sort()
    .join();

export const originsChanged = (saved, draft) =>
  !!saved && origins(saved) !== origins(draft);

// Mirrors the server's connectionSlots for an endpoint: each URL's slot with its origin
// and the header that carries the key (null: Authorization with "Bearer ").
const slots = (endpoint) => {
  const header = (endpoint.authHeader || "").trim().toLowerCase() || null;
  return JSON.stringify(
    [
      ["anthropic", endpoint.anthropicBaseUrl],
      ["openai", endpoint.openaiBaseUrl],
    ]
      .map(([slot, url]) => [slot, (url || "").trim()])
      .filter(([, url]) => url)
      .map(([slot, url]) => [slot, origin(url), header]),
  );
};

// As the server's keyFits: a plaintext key follows its origins; a key in the key vault
// (a marker, also one the vault no longer holds) is bound to each slot's origin and
// key header, so a changed, added or removed slot or header needs the key again. A
// marker outside vault mode holds no key (`hasSecret` false) and still binds the slots.
export const keyReentryRequired = ({ connection, draft, apiKey, removeApiKey }) =>
  (Boolean(connection?.hasSecret) || connection?.keyStorage === "missing") &&
  !apiKey.trim() &&
  !removeApiKey &&
  !!connection.endpoint &&
  (["vault", "missing"].includes(connection.keyStorage)
    ? slots(connection.endpoint) !== slots(draft)
    : originsChanged(connection.endpoint, draft));

/** Protocols a CLI can use: ticked, and Messages only with an Anthropic URL. */
export const usableProtocols = (endpoint) =>
  Object.entries(endpoint.protocols || {})
    .filter(
      ([name, enabled]) =>
        enabled && (name !== "messages" || !!(endpoint.anthropicBaseUrl || "").trim()),
    )
    .map(([name]) => name);

/** The model "Automatic" tests: the first manually entered one, else the server picks. */
export const autoProbeModel = (draft) =>
  draft.models.find((model) => model.source === "manual")?.modelId || "";

/**
 * Manual models (Azure deployments) without a context size: launchers and agents
 * cannot use them until the owner enters one, since no listing reports it.
 */
export const missingContextModels = (draft) =>
  draft.models.filter((model) => model.source === "manual" && !model.contextTokens);

/** The id of a model row's context field, which links to the row focus. */
export const contextFieldId = (modelId) => `endpoint-context-${modelId}`;

export const MODEL_LIMIT = 200;
const TOKEN_MIN = 1024;
const TOKEN_MAX = 10_000_000;

// Same rule as the server's validModelId.
export const validModelId = (id) =>
  typeof id === "string" &&
  id.length <= 200 &&
  /^(?:[a-zA-Z0-9~][a-zA-Z0-9._:+~-]*\/)*[a-zA-Z0-9~][a-zA-Z0-9._:+~-]*$/.test(id) &&
  !id.split("/").some((part) => ["constructor", "prototype", "__proto__"].includes(part));

const validTokens = (value) =>
  value === null ||
  value === undefined ||
  (Number.isInteger(value) && value >= TOKEN_MIN && value <= TOKEN_MAX);

// Mirrors the server's model rules; returns a message key or null per model.
export function modelProblem(model, models) {
  if (!validModelId(model.modelId)) return "invalidId";
  if (models.filter((item) => item.modelId === model.modelId).length > 1)
    return "duplicate";
  if (!validTokens(model.contextTokens)) return "contextRange";
  if (!validTokens(model.outputTokens)) return "outputRange";
  if (
    model.contextTokens &&
    model.outputTokens &&
    model.outputTokens > model.contextTokens
  )
    return "outputOverContext";
  return null;
}

export const modelsInvalid = (models) =>
  models.length > MODEL_LIMIT || models.some((model) => modelProblem(model, models));

// Same rule as the server: manual models always survive, detected ones are capped.
function mergeModels(previous, proposal) {
  if (!proposal.listed) return { models: previous, truncated: false };
  const byId = new Map(previous.map((model) => [model.modelId, model]));
  const listed = proposal.models.filter((model) => model.source === "detected");
  const listedIds = new Set(listed.map((model) => model.modelId));
  const manual = previous.filter(
    (model) => model.source === "manual" && !listedIds.has(model.modelId),
  );
  const isManual = (model) => byId.get(model.modelId)?.source === "manual";
  let budget = Math.max(0, MODEL_LIMIT - manual.length - listed.filter(isManual).length);
  const kept = listed.filter((model) => isManual(model) || budget-- > 0);
  const detected = kept.map((model) => {
    const old = byId.get(model.modelId);
    return {
      modelId: model.modelId,
      label: old?.label ?? model.label,
      contextTokens: old?.contextEdited ? old.contextTokens : model.contextTokens,
      outputTokens: old?.contextEdited
        ? old.outputTokens
        : (old?.outputTokens ?? model.outputTokens ?? null),
      source: "detected",
      contextEdited: old?.contextEdited === true,
      images: old?.images ?? null,
      ...(model.contextHint ? { contextHint: model.contextHint } : {}),
    };
  });
  return { models: [...detected, ...manual], truncated: kept.length < listed.length };
}

// A re-test proposes values again; fields the user changed keep the user's value.
const mergeCapabilities = (current = {}, proposed = {}, edits = {}) =>
  Object.fromEntries(
    [...new Set([...Object.keys(current), ...Object.keys(proposed)])].map((source) => [
      source,
      {
        ...(current[source] || {}),
        ...Object.fromEntries(
          Object.entries(proposed[source] || {}).filter(
            ([name]) => !edits[source]?.[name],
          ),
        ),
      },
    ]),
  );

// Only a protocol the server answered as missing is unticked. A failure caused by the
// model, the key or reachability says nothing about the protocol, so it keeps the
// owner's choice; a protocol that answered is ticked.
const testedProtocol = (status, enabled) =>
  status === "ok" ? true : status === "unsupported" ? false : enabled;

export function applyProposal(draft, proposal, now = new Date().toISOString()) {
  const protocols = Object.fromEntries(
    Object.entries(draft.protocols).map(([name, enabled]) => [
      name,
      testedProtocol(proposal.protocols[name], enabled),
    ]),
  );
  const merged = mergeModels(draft.models, proposal);
  const previous = withoutUnusedProposals(draft);
  return {
    ...previous,
    protocols,
    models: merged.models,
    modelsTruncated: merged.truncated,
    lastTest: { at: now, protocols: proposal.protocols, reasons: proposal.reasons },
    adapterCapabilities: mergeCapabilities(
      previous.adapterCapabilities,
      proposal.capabilities,
      draft.capabilityEdits,
    ),
    capabilityProposal: structuredClone(proposal.capabilities || {}),
  };
}

export const setRoute = (draft, tool, choice) => ({
  ...draft,
  routing: { ...draft.routing, [tool]: choice },
});
export const setCapability = (draft, source, name, value) => ({
  ...draft,
  adapterCapabilities: {
    ...draft.adapterCapabilities,
    [source]: { ...(draft.adapterCapabilities[source] || {}), [name]: value },
  },
  capabilityEdits: {
    ...draft.capabilityEdits,
    [source]: { ...(draft.capabilityEdits?.[source] || {}), [name]: true },
  },
});
const without = (map = {}, key) => {
  const { [key]: _removed, ...rest } = map;
  return rest;
};
export const resetCapabilities = (draft, source) => ({
  ...draft,
  adapterCapabilities: without(draft.adapterCapabilities, source),
  capabilityProposal: without(draft.capabilityProposal, source),
  capabilityEdits: without(draft.capabilityEdits, source),
});
// Where a field's value comes from: "edited", "proposed", "stored" or "default".
export function capabilityOrigin(draft, source, name) {
  if (draft.capabilityEdits?.[source]?.[name]) return "edited";
  if (name in (draft.capabilityProposal?.[source] || {})) return "proposed";
  return name in (draft.adapterCapabilities[source] || {}) ? "stored" : "default";
}
export const setModelImages = (draft, modelId, images) => ({
  ...draft,
  models: draft.models.map((m) => (m.modelId === modelId ? { ...m, images } : m)),
});

const modelPayload = (model) => ({
  modelId: model.modelId,
  label: model.label,
  contextTokens: model.contextTokens ?? null,
  outputTokens: model.outputTokens ?? null,
  source: model.source,
  contextEdited: model.contextEdited,
  contextHint: model.contextHint,
  images: model.images ?? null,
});

export function endpointPayload(draft) {
  return {
    preset: draft.preset,
    openaiBaseUrl: draft.openaiBaseUrl.trim(),
    anthropicBaseUrl: draft.anthropicBaseUrl.trim() || null,
    protocols: draft.protocols,
    authHeader: draft.authHeader.trim() || null,
    models: draft.models.map(modelPayload),
    lastTest: draft.lastTest,
    routing: draft.routing,
    adapterCapabilities: withoutUnusedProposals(draft).adapterCapabilities,
    thinkTagExtraction: draft.thinkTagExtraction,
    toolSearch: draft.toolSearch,
  };
}

/**
 * The draft without the models `remove` picks. The note that detected models were left
 * out at the limit no longer applies once the owner removed models himself.
 */
export const withoutModels = (draft, remove) => ({
  ...draft,
  models: draft.models.filter((model) => !remove(model)),
  modelsTruncated: false,
});
