// Launch inputs for a provider key that lives in the key vault: every upstream URL becomes
// the loopback model door, and the CLI holds a per-session access token instead of the
// key. Pure: no I/O; the token is the only credential in the result.
import { doorUrl } from "./model-key-slots.js";

const ENDPOINT_SLOT = Object.freeze({
  messages: "anthropic",
  responses: "openai",
  chatCompletions: "openai",
  opencode: "openai",
});

const throughDoor = ({ port, name }, slot, url) =>
  doorUrl(port, name, slot, new URL(url).pathname.replace(/\/+$/, ""));

/**
 * `description` is a launchDescription() or launchTarget() value: only `kind`,
 * `endpoints` and `auth` are read, every other field is copied unchanged. `endpoint` is
 * the endpoint record of an endpoint connection, null or undefined for a catalog. The
 * caller's secret is never read: the result's secret is the door token.
 * @param {{ port: number, token: string, name: string }} door
 */
export function vaultLaunchInputs({ description, endpoint }, door) {
  const catalog = description.kind === "catalog";
  const slotOf = (field) => (catalog ? "main" : ENDPOINT_SLOT[field]);
  const endpoints = { ...description.endpoints };
  for (const field of Object.keys(ENDPOINT_SLOT))
    if (endpoints[field])
      endpoints[field] = throughDoor(door, slotOf(field), endpoints[field]);
  return {
    description: {
      ...description,
      endpoints,
      auth: { ...description.auth, header: null },
      door: { port: door.port },
    },
    endpoint:
      !catalog && endpoint
        ? {
            ...endpoint,
            ...(endpoint.openaiBaseUrl
              ? { openaiBaseUrl: throughDoor(door, "openai", endpoint.openaiBaseUrl) }
              : {}),
            ...(endpoint.anthropicBaseUrl
              ? {
                  anthropicBaseUrl: throughDoor(
                    door,
                    "anthropic",
                    endpoint.anthropicBaseUrl,
                  ),
                }
              : {}),
            authHeader: null,
          }
        : endpoint,
    secret: { apiKey: door.token },
  };
}
