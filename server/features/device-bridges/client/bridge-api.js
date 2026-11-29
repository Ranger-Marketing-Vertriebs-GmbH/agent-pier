/*
 * The device bridge's plain HTTP calls to AgentPier (server/http/bridge-endpoint.js):
 * claim a pairing code, unpair, and ask why a WebSocket was refused. Node's fetch
 * sends no Origin header, which the machine paths require. Redirects are refused, so
 * a code or token never follows a redirect to another host.
 *
 * Each call resolves `{ status, error, retryAfterS }`, plus the answer's fields;
 * `status` 0 means AgentPier could not be reached (`cause` names why).
 */
const TIMEOUT_MS = 15_000;

async function call(fetchImpl, base, route, init, timeoutMs = TIMEOUT_MS) {
  let response;
  try {
    response = await fetchImpl(new URL(route, base), {
      ...init,
      redirect: "error",
      signal: AbortSignal.timeout(timeoutMs),
    });
  } catch (error) {
    const cause = error?.cause?.code || error?.name || "error";
    // The address a failed connection went to (a name's resolved address).
    const address =
      typeof error?.cause?.address === "string" ? error.cause.address : undefined;
    return { status: 0, error: "UNREACHABLE", cause, ...(address && { address }) };
  }
  let body = null;
  try {
    body = await response.json();
  } catch {}
  const fields = body && typeof body === "object" && !Array.isArray(body) ? body : {};
  const retry = Number(response.headers.get("retry-after"));
  return {
    ...fields,
    status: response.status,
    error: typeof fields.error === "string" ? fields.error : null,
    retryAfterS: Number.isFinite(retry) && retry > 0 ? retry : null,
  };
}

const bearer = (token) => ({ authorization: `Bearer ${token}` });

/** `POST /bridge/claim`: 200 `{ token, bridgeId }` or a refusal. */
export function claim(fetchImpl, url, { code, name, replaces }) {
  return call(fetchImpl, url, "/bridge/claim", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ code, name, ...(replaces ? { replaces } : {}) }),
  });
}

/** `POST /bridge/unpair`: 204, or 401 when AgentPier no longer knows the token. */
export function unpair(fetchImpl, url, token) {
  return call(
    fetchImpl,
    url,
    "/bridge/unpair",
    { method: "POST", headers: bearer(token) },
    10_000,
  );
}

/**
 * `GET /bridge/connect` without an upgrade, after a refused WebSocket: 401 when
 * the token is unknown (unpaired while this computer was off), 426 when it is known.
 */
export function checkToken(fetchImpl, url, token) {
  return call(fetchImpl, url, "/bridge/connect", { headers: bearer(token) }, 10_000);
}

/**
 * `HEAD /bridge/agentpier-device-bridge.mjs`: the version AgentPier serves this
 * computer now, `{ status, hash }` (`hash` from X-AgentPier-Bridge-Hash, or null).
 */
export async function servedHash(fetchImpl, url, token) {
  try {
    const response = await fetchImpl(
      new URL("/bridge/agentpier-device-bridge.mjs", url),
      {
        method: "HEAD",
        headers: bearer(token),
        redirect: "manual",
        signal: AbortSignal.timeout(TIMEOUT_MS),
      },
    );
    const hash = response.headers.get("x-agentpier-bridge-hash");
    return {
      status: response.status,
      hash: response.status === 200 && /^[0-9a-f]{64}$/.test(hash ?? "") ? hash : null,
    };
  } catch (error) {
    return { status: 0, hash: null, cause: error?.cause?.code || error?.name || "error" };
  }
}

/**
 * `GET /bridge/node.json`: the Node AgentPier pins for bridges (server
 * bridge-node.js), `{ version, archives: { <platform>: { url, sha256 } } }`, or null.
 */
export async function servedNode(fetchImpl, url) {
  try {
    const response = await fetchImpl(new URL("/bridge/node.json", url), {
      redirect: "error",
      signal: AbortSignal.timeout(TIMEOUT_MS),
    });
    if (response.status !== 200) return null;
    const body = await response.json();
    return typeof body?.version === "string" &&
      body.archives &&
      typeof body.archives === "object"
      ? body
      : null;
  } catch {
    return null;
  }
}
