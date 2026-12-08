import { serverMessages } from "../../lib/i18n/de.js";
import { problem } from "../../lib/storage.js";
import { validModelId } from "./provider-definitions.js";
import { endpointOrigins, validateEndpoint } from "./endpoint-config.js";
import { runEndpointTest } from "./endpoint-probe.js";
import { connectionSlots, credentialName } from "./model-key-slots.js";
import { vaultEndpointRequest } from "./vault-endpoint-request.js";
import { vaultUnreachable } from "../ssh/ssh-errors.js";

const DRAFT_KEYS = ["connectionId", "endpoint", "apiKey", "probeModelId"];
const ENDPOINT_KEYS = ["preset", "openaiBaseUrl", "anthropicBaseUrl", "authHeader"];
const NO_PROTOCOLS = { messages: false, responses: false, chatCompletions: false };
const plainObject = (value) =>
  !!value && typeof value === "object" && !Array.isArray(value);

/**
 * Runs one endpoint test at a time against an unsaved draft; never persists. A stored
 * key the key vault holds is tested through the vault's forwarder, which places it.
 */
export class EndpointTester {
  // Set by model-vault-wiring.js: the ModelKeyVault that knows where stored keys live.
  modelKeys = null;
  constructor({ connections, lookup }) {
    this.connections = connections;
    this.lookup = lookup;
    this.running = false;
  }
  draft(body) {
    const messages = serverMessages.providers;
    if (!plainObject(body) || Object.keys(body).some((key) => !DRAFT_KEYS.includes(key)))
      throw problem(messages.invalidEndpoint);
    const input = body.endpoint;
    if (
      !plainObject(input) ||
      Object.keys(input).some((key) => !ENDPOINT_KEYS.includes(key))
    )
      throw problem(messages.invalidEndpoint);
    if (
      body.apiKey !== undefined &&
      (typeof body.apiKey !== "string" ||
        body.apiKey.length > 16384 ||
        /[\x00-\x1f\x7f]|[^\x00-\xff]/.test(body.apiKey))
    )
      throw problem(messages.invalidApiKey);
    if (body.probeModelId !== undefined && !validModelId(body.probeModelId))
      throw problem(messages.invalidModelId);
    // One validator owns URL and header rules: validate a block without protocols or models.
    const { preset, openaiBaseUrl, anthropicBaseUrl, authHeader } = validateEndpoint({
      ...input,
      protocols: NO_PROTOCOLS,
      models: [],
      lastTest: null,
    });
    return { preset, openaiBaseUrl, anthropicBaseUrl, authHeader };
  }
  async test(body, signal) {
    const endpoint = this.draft(body);
    const warnings = [];
    let apiKey = body.apiKey?.trim() || "";
    let previousModels = [];
    let request;
    if (body.connectionId !== undefined) {
      const record = this.connections.record(body.connectionId);
      if (record.providerId !== "endpoint" || !record.endpoint)
        throw problem(serverMessages.providers.endpointTestConnectionInvalid);
      previousModels = record.endpoint.models;
      if (body.apiKey === undefined) {
        const same =
          JSON.stringify(endpointOrigins(endpoint)) ===
          JSON.stringify(endpointOrigins(record.endpoint));
        const name = credentialName("connection", record.id);
        const inVault = !!this.modelKeys?.refs(name);
        const stored = inVault ? "" : this.connections.secret(record.id)?.apiKey || "";
        if (same && inVault) request = this.vaultRequest(record, name);
        else if (same) apiKey = stored;
        else if (stored || inVault) warnings.push("storedKeyNotUsed");
      }
    }
    if (this.running) throw problem(serverMessages.providers.endpointTestBusy, 429);
    this.running = true;
    try {
      const result = await runEndpointTest({
        endpoint,
        apiKey,
        probeModelId: body.probeModelId,
        previousModels,
        signal,
        lookup: this.lookup,
        ...(request ? { request: request.send } : {}),
      });
      // No fallback to a key file: the test says the vault is down instead.
      if (request?.unreachable) throw vaultUnreachable();
      return { ...result, warnings: [...new Set([...warnings, ...result.warnings])] };
    } finally {
      this.running = false;
    }
  }
  // Requests for the stored connection's origins through the vault; `unreachable` turns
  // true when the vault did not answer, and later requests then fail without trying.
  vaultRequest(record, name) {
    const slots = connectionSlots(record);
    const accessFor = (origin) => {
      const slot = slots.find((each) => each.origin === origin);
      const access = slot && this.modelKeys.access(name, slot.slot);
      return access ? { fetchImpl: access.fetchImpl, header: slot.placement.name } : null;
    };
    const viaVault = vaultEndpointRequest(accessFor);
    const state = { unreachable: false };
    state.send = async (options) => {
      if (state.unreachable)
        throw Object.assign(new Error("network"), { reason: "network" });
      try {
        return await viaVault(options);
      } catch (error) {
        if (error?.code === "SSH_VAULT_UNREACHABLE") state.unreachable = true;
        throw error;
      }
    };
    return state;
  }
}
