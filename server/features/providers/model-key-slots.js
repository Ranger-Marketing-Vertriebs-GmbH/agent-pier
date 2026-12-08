// Where a provider credential is used: its slots (one per upstream origin), how the key
// is placed on a request, which base paths the CLI may call, and the loopback model-door
// URL that stands in for the upstream. Pure: no I/O, no key material.
import { PROVIDERS } from "./provider-definitions.js";

/** @typedef {{ slot: "main"|"anthropic"|"openai", origin: string,
 *   placement: { in: "header", name: string, prefix: string },
 *   basePaths: string[], reachPath: string }} Slot */

const TYPE_PREFIX = Object.freeze({ connection: "c", account: "a" });
const PREFIX_TYPE = Object.freeze({ c: "connection", a: "account" });
const CREDENTIAL_NAME = /^([ca])-([A-Za-z0-9_-]{1,64})$/;
const BEARER = Object.freeze({ in: "header", name: "authorization", prefix: "Bearer " });
const CATALOG_REACH_PATHS = Object.freeze({
  openrouter: "/api/v1/models",
  zai: "/api/paas/v4/models",
  "zai-coding-plan": "/api/paas/v4/models",
});

export const credentialName = (type, id) => `${TYPE_PREFIX[type]}-${id}`;

export function parseCredentialName(name) {
  const match = typeof name === "string" ? CREDENTIAL_NAME.exec(name) : null;
  return match ? { type: PREFIX_TYPE[match[1]], id: match[2] } : null;
}

const urlPath = (url) => new URL(url).pathname.replace(/\/+$/, "");

function catalogSlots(definition) {
  const { endpoints } = definition;
  const paths = [endpoints.messages, endpoints.responses, endpoints.opencode]
    .filter(Boolean)
    .map(urlPath);
  return [
    {
      slot: "main",
      origin: new URL(endpoints.messages).origin,
      placement: { ...BEARER },
      basePaths: [...new Set(paths)].sort(),
      reachPath: CATALOG_REACH_PATHS[definition.id],
    },
  ];
}

function endpointSlot(slot, url, authHeader, reachSuffix) {
  const path = urlPath(url);
  return {
    slot,
    origin: new URL(url).origin,
    placement: authHeader
      ? { in: "header", name: authHeader.toLowerCase(), prefix: "" }
      : { ...BEARER },
    basePaths: [path],
    reachPath: `${path}${reachSuffix}`,
  };
}

/** @returns {Slot[]} */
export function connectionSlots(record) {
  if (!record || !Object.hasOwn(PROVIDERS, record.providerId)) return [];
  const definition = PROVIDERS[record.providerId];
  if (definition.kind === "catalog") return catalogSlots(definition);
  const endpoint = record.endpoint;
  if (definition.kind !== "endpoint" || !endpoint) return [];
  const slots = [];
  if (endpoint.anthropicBaseUrl)
    slots.push(
      endpointSlot(
        "anthropic",
        endpoint.anthropicBaseUrl,
        endpoint.authHeader,
        "/v1/models",
      ),
    );
  if (endpoint.openaiBaseUrl)
    slots.push(
      endpointSlot("openai", endpoint.openaiBaseUrl, endpoint.authHeader, "/models"),
    );
  return slots;
}

/** Only a managed account's own catalog key has slots; a connection-backed account
 * (`internal`) uses its connection's credential, vendor keys are not ours to route. */
export function accountSlots(account) {
  const id = account?.provider?.id;
  if (
    account?.kind !== "managed" ||
    account.internal ||
    typeof id !== "string" ||
    !Object.hasOwn(PROVIDERS, id) ||
    PROVIDERS[id].kind !== "catalog"
  )
    return [];
  return catalogSlots(PROVIDERS[id]);
}

export function urlFileReason(slots) {
  return slots.some((slot) => slot.origin.startsWith("http:")) ? "plain-http" : null;
}

export function slotOrigins(slots) {
  return Object.fromEntries(
    slots
      .map((slot) => [slot.slot, slot.origin])
      .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0)),
  );
}

export function slotForOrigin(slots, origin) {
  return slots.find((slot) => slot.origin === origin)?.slot ?? null;
}

export function doorUrl(port, name, slot, basePath = "") {
  return `http://127.0.0.1:${port}/model/${name}/${slot}${basePath}`;
}
