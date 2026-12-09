import { randomUUID } from "node:crypto";
import { isDeepStrictEqual } from "node:util";
import { assistantProblem, textValue } from "./assistant-validation.js";
import { validModelId } from "../providers/provider-definitions.js";
import { GATEWAY_HOLDER } from "../providers/model-access.js";
import { credentialName } from "../providers/model-key-slots.js";
import { hasKey } from "../providers/provider-connections.js";
import {
  assistantEndpointProvider,
  endpointCapability,
} from "./assistant-provider-endpoint.js";
export class AssistantModels {
  #transports = new Map();
  // `catalog` is the central provider catalog (providers/provider-catalog.js).
  constructor({ connections, accounts, catalog }) {
    Object.assign(this, { connections, accounts, catalog });
  }
  // Door tokens in vault mode with a broker (model-vault-wiring.js), else null.
  get modelAccess() {
    return this.connections?.modelAccess ?? null;
  }
  // The service door's values in vault mode with a broker (service-vault-wiring.js),
  // else null.
  get serviceAccess() {
    return this.connections?.serviceAccess ?? null;
  }
  // Whether provider keys go into the key vault, with or without a broker.
  get vaultMode() {
    return this.connections?.modelKeys?.vaultMode === true;
  }
  // Drops the transports of connections that are gone, of models an endpoint no longer
  // lists, and of door holders whose token was revoked. An OpenRouter model no longer
  // used keeps its small entry until the process ends.
  #pruneTransports() {
    const records = this.connections?.records;
    if (!Array.isArray(records)) return;
    const byId = new Map(records.map((record) => [record.id, record]));
    const access = this.modelAccess;
    for (const [key, { connectionId, modelId, holder }] of this.#transports) {
      const record = byId.get(connectionId);
      const models = record?.endpoint?.models;
      if (
        !record ||
        (Array.isArray(models) && !models.some((model) => model.modelId === modelId)) ||
        (holder && access && !access.issued(holder))
      )
        this.#transports.delete(key);
    }
  }
  // OpenRouter lists input modalities per model; a model outside the catalog
  // stays text-only.
  #openRouterImages(modelId) {
    try {
      return this.catalog?.get("openrouter", modelId).capabilities?.imageInput === true;
    } catch {
      return false;
    }
  }
  /**
   * The model's price as OpenClaw's model entry takes it (`cost`, USD per 1M
   * tokens), from the provider catalog, or null without a known input and output
   * price (a model outside the catalog, dynamic pricing). OpenClaw estimates a call's
   * cost from it when OpenRouter's answer names none (openclaw-usage.js); a custom
   * provider has no other price. A model without a cache price of its own is billed
   * its input price for cached input.
   */
  #openRouterCost(modelId) {
    let pricing;
    try {
      pricing = this.catalog?.get("openrouter", modelId).pricing;
    } catch {
      return null;
    }
    const price = (value) => (Number.isFinite(value) && value >= 0 ? value : null);
    const input = price(pricing?.inputPerMTok);
    const output = price(pricing?.outputPerMTok);
    if (input === null || output === null) return null;
    return {
      input,
      output,
      cacheRead: price(pricing.cacheReadPerMTok) ?? input,
      cacheWrite: price(pricing.cacheWritePerMTok) ?? input,
    };
  }
  /**
   * Whether the Gateway shows images to this model, from the same facts the
   * compiled provider declares; null when the connection is unknown. ChatGPT
   * accounts run OpenAI's multimodal models.
   */
  imageInput({ connectionId, modelId } = {}) {
    if (typeof connectionId === "string" && connectionId.startsWith("openclaw:"))
      return true;
    let connection;
    try {
      connection = this.connections.get(connectionId);
    } catch {
      return null;
    }
    if (connection?.providerId === "openrouter") return this.#openRouterImages(modelId);
    if (connection?.providerId === "endpoint")
      return (
        connection.endpoint?.models?.find((m) => m.modelId === modelId)?.images === true
      );
    return null;
  }
  listCapabilities() {
    return [
      ...(this.accounts?.capabilities() || []),
      ...this.connections.list().map((connection) => {
        const { id, name, providerId, hasSecret } = connection;
        return {
          id,
          name,
          providerId,
          // The preset names the provider ("Azure OpenAI") as the connection list does.
          ...(providerId === "endpoint" && connection.endpoint?.preset
            ? { endpoint: { preset: connection.endpoint.preset } }
            : {}),
          ...(providerId === "endpoint"
            ? endpointCapability(connection)
            : {
                available: providerId === "openrouter" && hasSecret,
                ...(providerId !== "openrouter"
                  ? { reason: "unsupportedProvider" }
                  : !hasSecret
                    ? { reason: "credentialsRequired" }
                    : {}),
              }),
        };
      }),
    ];
  }
  /**
   * The compiled provider of a model of a connection, as a lease. A connection whose key
   * the key vault holds calls the loopback model door with `holder`'s access token, the
   * connection added to its grants; the lease's `name` ("c-<id>", else null) lets a
   * full compile grant the holder exactly what it compiled. `holder` null: a check of a
   * model (option-connections.js MODEL_CHECK), which grants nothing; such a lease is
   * never compiled.
   */
  resolve({ connectionId, modelId }, { holder = GATEWAY_HOLDER } = {}) {
    textValue(modelId, 256);
    if (
      typeof connectionId === "string" &&
      connectionId.startsWith("openclaw:") &&
      this.accounts
    )
      return this.accounts.resolve(connectionId, modelId);
    if (!validModelId(modelId)) throw assistantProblem("invalid");
    const connection = this.connections.get(connectionId);
    if (!["openrouter", "endpoint"].includes(connection.providerId))
      throw assistantProblem("provider");
    const release = this.connections.acquire(connectionId);
    try {
      const secret = this.connections.secret(connectionId);
      if (connection.providerId === "openrouter" && !hasKey(secret))
        throw assistantProblem("provider");
      const door =
        (holder === null
          ? this.modelAccess?.checkProvider(connectionId)
          : this.modelAccess?.agentProvider(connectionId, holder)) ?? null;
      const apiKey = door ? null : secret?.apiKey;
      if (connection.providerId === "openrouter" && !door && !apiKey)
        throw assistantProblem("provider");
      const cost =
        connection.providerId === "openrouter" ? this.#openRouterCost(modelId) : null;
      const provider =
        connection.providerId === "endpoint"
          ? assistantEndpointProvider(connection, modelId, apiKey, door)
          : {
              baseUrl: door
                ? door.url("main", "/api/v1")
                : "https://openrouter.ai/api/v1",
              api: "openai-completions",
              apiKey: door ? door.token : apiKey,
              models: [
                {
                  id: modelId,
                  name: modelId,
                  // Explicit, as for an endpoint (assistant-provider-endpoint.js).
                  input: this.#openRouterImages(modelId) ? ["text", "image"] : ["text"],
                  ...(cost && { cost }),
                },
              ],
            };
      // Native models.json and config.patch merge old provider fields. A new
      // transport identity prevents stale endpoints/keys/headers surviving edits.
      // IDs are opaque, not publicly reproducible hashes of credential material.
      // A fresh process also gets fresh IDs. The offline preparation of a start
      // (AssistantProviderSynchronization.prepare) removes stale connection providers
      // from openclaw.json; in vault mode it also removes them, keys included, from each
      // agent's models.json (the host's removeCompiledProviders). A door provider
      // keeps its ID across compiles: its URL and token do not change.
      // Per holder through the door: each holder's token is its own.
      const key = JSON.stringify([connectionId, modelId, ...(door ? [holder] : [])]);
      this.#pruneTransports();
      let transport = this.#transports.get(key);
      if (!transport || !isDeepStrictEqual(transport.provider, provider)) {
        transport = {
          provider: structuredClone(provider),
          id: `ap-${connectionId}-${randomUUID()}`,
          connectionId,
          modelId,
          holder: door ? holder : null,
        };
        this.#transports.set(key, transport);
      }
      const providerId = transport.id;
      return {
        providerId,
        // The connection's kind ("endpoint": the owner's own, often a small or local
        // model, which a runtime may treat with more care; "openrouter").
        kind: connection.providerId,
        modelRef: `${providerId}/${modelId}`,
        provider,
        // The door credential the provider uses, so a compile can grant exactly these.
        name: door ? credentialName("connection", connectionId) : null,
        // What the owner sees; the agent names these instead of the opaque provider.
        display: { connection: connection.name, model: provider.models[0].name },
        release,
      };
    } catch (error) {
      release();
      throw error;
    }
  }
}
