// An endpoint test's requests sent through the key vault's forwarder, which places the
// stored key itself: the server never reads it. Same options and result as
// endpointRequest (endpoint-http.js), with its body cap and its tagged reasons; the
// vault resolves the host, so there is no `lookup`. A vault that does not answer fails
// with reason "network" and the code SSH_VAULT_UNREACHABLE, one that no longer holds the
// key with the code MODEL_KEY_NOT_IN_VAULT, so the caller can say so;
// no error carries the URL, a header or a body.

const LIMIT = 1024 * 1024;
const DEFAULT_TIMEOUT = 10_000;

const tagged = (reason, code) =>
  Object.assign(new Error(reason), { reason }, code ? { code } : {});
const abortReason = (signal) =>
  tagged(signal.reason?.name === "TimeoutError" ? "timeout" : "aborted");
// The vault forwarder's failures (vault-token-wire.js VAULT_ERRORS) that name a reason.
const FORWARD_REASONS = new Map([
  ["timeout", "timeout"],
  ["too-large", "tooLarge"],
]);

function failure(error, signal) {
  if (signal.aborted) return abortReason(signal);
  if (error?.code === "SSH_VAULT_UNREACHABLE") return tagged("network", error.code);
  if (error?.code === "VAULT_FETCH_ORIGIN") return tagged("notAllowed");
  if (error?.code === "VAULT_FORWARD_FAILED" && error.reason === "unknown-token")
    return tagged("network", "MODEL_KEY_NOT_IN_VAULT");
  if (error?.code === "VAULT_FORWARD_FAILED")
    return tagged(FORWARD_REASONS.get(error.reason) ?? "network");
  return tagged("network");
}

const TOO_LARGE = Symbol("tooLarge");

// The JSON body, or null when it is none; throws TOO_LARGE past 1 MB (the stream is
// cancelled, so the vault's connection closes).
async function readCapped(response) {
  if (Number(response.headers.get("content-length")) > LIMIT) {
    await response.body?.cancel().catch(() => {});
    throw TOO_LARGE;
  }
  const chunks = [];
  let size = 0;
  if (response.body)
    for await (const chunk of response.body) {
      size += chunk.length;
      if (size > LIMIT) throw TOO_LARGE;
      chunks.push(chunk);
    }
  try {
    return JSON.parse(Buffer.concat(chunks).toString("utf8"));
  } catch {
    return null;
  }
}

/**
 * `accessFor(origin)` answers `{ fetchImpl, header? }` for an origin the stored key has a
 * slot on, or null: such a request is refused ("notAllowed") before anything is sent.
 * Authorization and the slot's own key header are dropped from the caller's headers.
 */
export function vaultEndpointRequest(accessFor) {
  return async function request({
    url,
    method = "GET",
    headers = {},
    body,
    timeoutMs = DEFAULT_TIMEOUT,
    signal,
  }) {
    let parsed;
    try {
      parsed = new URL(url);
    } catch {
      throw tagged("notAllowed");
    }
    if (parsed.protocol !== "http:" && parsed.protocol !== "https:")
      throw tagged("notAllowed");
    if (signal?.aborted) throw abortReason(signal);
    const access = accessFor(parsed.origin);
    if (!access) throw tagged("notAllowed");
    const keyHeaders = new Set(["authorization", access.header?.toLowerCase()]);
    const sent = Object.fromEntries(
      Object.entries(headers).filter(([name]) => !keyHeaders.has(name.toLowerCase())),
    );
    const payload = body === undefined ? undefined : JSON.stringify(body);
    const deadline = AbortSignal.timeout(timeoutMs);
    const combined = signal ? AbortSignal.any([signal, deadline]) : deadline;
    let response;
    try {
      response = await access.fetchImpl(parsed.href, {
        method,
        headers: {
          Accept: "application/json",
          ...(payload === undefined ? {} : { "Content-Type": "application/json" }),
          ...sent,
        },
        body: payload,
        signal: combined,
      });
    } catch (error) {
      throw failure(error, combined);
    }
    let json;
    try {
      json = await readCapped(response);
    } catch (error) {
      throw error === TOO_LARGE ? tagged("tooLarge") : failure(error, combined);
    }
    return { status: response.status, json };
  };
}
