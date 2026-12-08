import { endpointRequest, authHeaders } from "./endpoint-http.js";
import { listEndpointModels, mergeModels } from "./endpoint-models.js";
import { probes } from "./endpoint-probe-plan.js";
import { probeCapabilities } from "./endpoint-capability-probe.js";

const PROBE_TIMEOUT = 90_000;
const AZURE_HOST =
  /\.(openai\.azure\.com|cognitiveservices\.azure\.com|services\.ai\.azure\.com)$/i;

/**
 * Whether an Azure OpenAI address lacks the /openai/v1 path its v1 API needs: every
 * request then answers 404, which says nothing about the deployment.
 */
export function azureBasePathMissing(endpoint) {
  let url;
  try {
    url = new URL(endpoint.openaiBaseUrl);
  } catch {
    return false;
  }
  const azure = endpoint.preset === "azure" || AZURE_HOST.test(url.hostname);
  return azure && !/\/openai\/v1$/i.test(url.pathname.replace(/\/+$/, ""));
}
const TOTAL_TIMEOUT = 180_000;

/**
 * Maps one probe response to a protocol status. Only fixed reason identifiers leave
 * this function, so upstream response text can never reach a result or an error.
 */
export function classifyProbe(result, { listedModel }) {
  if (result.reason)
    return {
      status: "failed",
      reason: result.reason === "notAllowed" ? "network" : result.reason,
    };
  const { status, json } = result;
  if (status >= 200 && status < 300)
    return json ? { status: "ok" } : { status: "failed", reason: "invalidResponse" };
  // The protocol exists, but the minimal request was refused: named on its protocol.
  if (status === 400 || status === 422)
    return { status: "ok", reason: "rejectedRequest" };
  if ([404, 405, 501].includes(status))
    return listedModel
      ? { status: "unsupported", reason: "notFound" }
      : { status: "failed", reason: "modelNotFound" };
  if (status === 401 || status === 403) return { status: "failed", reason: "auth" };
  return { status: "failed", reason: "http" };
}

/**
 * The model a test probes. A chosen model wins; "Automatic" prefers a manually entered
 * model, because a listing may report models the account cannot call. Azure lists base
 * models, not the deployments requests must name, so it never falls back to one.
 */
export function chooseProbeModel({
  preset,
  probeModelId,
  previousModels = [],
  detection,
}) {
  if (probeModelId) return probeModelId;
  const manual = previousModels.find((model) => model.source === "manual");
  if (manual) return manual.modelId;
  if (preset === "azure") return null;
  return detection.models[0]?.modelId || previousModels[0]?.modelId || null;
}

export async function runEndpointTest({
  endpoint,
  apiKey,
  probeModelId,
  previousModels = [],
  signal,
  lookup,
  request = endpointRequest,
}) {
  const deadline = AbortSignal.timeout(TOTAL_TIMEOUT);
  const combined = signal ? AbortSignal.any([signal, deadline]) : deadline;
  const listing = await listEndpointModels({
    endpoint,
    apiKey,
    signal: combined,
    lookup,
    request,
  });
  const azure = endpoint.preset === "azure";
  // Azure's /models reports the resource's base models, never its deployments: they
  // confirm the key and address but are not models the connection can call.
  const detection = azure
    ? {
        ...listing,
        models: [],
        warnings: listing.warnings.filter((warning) => warning !== "modelListTruncated"),
      }
    : listing;
  const models = mergeModels(previousModels, detection);
  const listedIds = new Set(detection.models.map((model) => model.modelId));
  const model = chooseProbeModel({
    preset: endpoint.preset,
    probeModelId,
    previousModels,
    detection,
  });
  const listedModel = listedIds.has(model);
  const warnings = new Set(detection.warnings);
  if (azure && listing.models.length) warnings.add("azureBaseModels");
  if (azure && !model) warnings.add("deploymentRequired");
  const keptDetected = models.filter((item) => item.source === "detected").length;
  if (detection.listed && keptDetected < detection.models.length)
    warnings.add("modelListTruncated");
  const protocols = {};
  const reasons = {};
  const headers = authHeaders(apiKey, endpoint.authHeader);
  const planned = probes(endpoint, model);
  const results = {};
  for (const [name, probe] of Object.entries(planned)) {
    if (!model || !probe) continue;
    try {
      results[name] = await request({
        url: probe.url,
        method: "POST",
        body: probe.body,
        headers: { ...headers, ...(probe.headers || {}) },
        timeoutMs: PROBE_TIMEOUT,
        signal: combined,
        lookup,
      });
    } catch (error) {
      results[name] = { reason: error.reason || "network" };
    }
  }
  // When any protocol answered the probe model with 2xx, the model exists, so a 404
  // elsewhere means the protocol is missing, even for a model the listing did not report.
  // A 400/422 is no proof: OpenAI-style servers reject unknown models with 400.
  const accepted = Object.values(results).some(
    ({ reason, status }) => !reason && status >= 200 && status < 300,
  );
  // Without a model nothing was probed. A listing the server refused with 401/403
  // names the likely cause for protocols on the same origin, but they stay untested:
  // only a protocol that itself answered 401/403 fails, so a refused listing never
  // disables routes that were usable before.
  const listingOrigin = new URL(endpoint.openaiBaseUrl).origin;
  for (const [name, probe] of Object.entries(planned)) {
    if (!results[name]) {
      protocols[name] = "skipped";
      // Likewise a listing that never reached the server ("network", "timeout").
      if (
        ["auth", "network", "timeout"].includes(detection.listReason) &&
        probe &&
        new URL(probe.url).origin === listingOrigin
      )
        reasons[name] = detection.listReason;
      continue;
    }
    const outcome = classifyProbe(results[name], {
      listedModel: listedModel || accepted,
    });
    protocols[name] = outcome.status;
    if (outcome.reason) reasons[name] = outcome.reason;
  }
  const capabilities = model
    ? await probeCapabilities({
        endpoint,
        apiKey,
        model,
        results,
        signal: combined,
        lookup,
        request,
      })
    : {};
  if (azureBasePathMissing(endpoint)) {
    warnings.add("azureBasePath");
    for (const [name, reason] of Object.entries(reasons))
      if (["modelNotFound", "notFound"].includes(reason)) reasons[name] = "basePath";
  }
  // Reasoning deployments (Azure) refuse the probe's max_tokens; when the capability
  // probe's max_completion_tokens request went through, Chat Completions works as is.
  if (
    reasons.chatCompletions === "rejectedRequest" &&
    capabilities.chatCompletions?.maxTokensField === "max_completion_tokens"
  )
    delete reasons.chatCompletions;
  return {
    models,
    listed: detection.listed,
    ...(detection.listReason ? { listReason: detection.listReason } : {}),
    protocols,
    reasons,
    capabilities,
    probeModelId: model,
    warnings: [...warnings],
  };
}
