// A `fetch` look-alike that sends each request through the vault's forwarder socket
// (vault/forwarder.mjs) with the control header naming the token record; the vault
// sends it on to the record's origin with the token in place. The request body is
// buffered (the stores that use it hold their bodies in memory already); the response
// streams. No rejection carries the URL: a path placement's path names the token.
// Unlike fetch, it sets no Accept-Encoding and decompresses nothing: the vault asks the
// destination for identity, so the body arrives as the destination sent it.
// The control header carries the vault's access key first when the vault requires it
// (vault-access.js); after an access denial the buffered request is sent once more.
import http from "node:http";
import { Readable } from "node:stream";
import { codedError } from "./ssh-agent-shared.js";
import { accessForSocket, accessReady, forwardAccessProblem } from "./vault-access.js";
import { keyedControlValue } from "./vault-access-wire.js";
import { unreachable } from "./vault-client.js";
import {
  VAULT_ERROR_HEADER,
  VAULT_ERRORS,
  VAULT_TOKEN_HEADER,
} from "./vault-token-wire.js";

// Request headers the caller does not set: the vault's own and the framing.
const dropped = new Set([
  VAULT_TOKEN_HEADER.toLowerCase(),
  VAULT_ERROR_HEADER.toLowerCase(),
  "host",
  "connection",
  "keep-alive",
  "content-length",
  "transfer-encoding",
]);
const nullBody = new Set([204, 205, 304]);
// What global fetch reports for a request that failed on the way.
const fetchFailed = () => new TypeError("fetch failed");

function forwardFailed(value) {
  const reason = Object.hasOwn(VAULT_ERRORS, value) ? value : "unknown";
  return Object.assign(
    codedError("VAULT_FORWARD_FAILED", "The vault could not forward the request"),
    { reason },
  );
}

function responseHeaders(rawHeaders) {
  const headers = new Headers();
  for (let index = 0; index < rawHeaders.length; index += 2) {
    try {
      headers.append(rawHeaders[index], rawHeaders[index + 1]);
    } catch {
      // A header the Fetch API cannot hold is left out.
    }
  }
  return headers;
}

/**
 * `fetchImpl(input, init)` for the token record `ref` on the forwarder `socket`. When
 * `origin()` answers a string, a request for another origin is refused before anything
 * is sent. `onReachability(reachable)` hears whether the vault answered. `access` is the
 * vault's access state (vault-access.js), by default the socket's.
 */
export function createVaultFetch({
  socket,
  ref,
  origin = () => null,
  onReachability = null,
  access = accessForSocket(socket),
}) {
  const report = (reachable) => {
    try {
      onReachability?.(reachable);
    } catch {
      // A listener never fails a request.
    }
  };

  return async function vaultFetch(input, init) {
    let request;
    try {
      request = new Request(input, init);
    } catch {
      // Its own message would quote the URL.
      throw new TypeError("Invalid request");
    }
    const url = new URL(request.url);
    const expected = origin();
    if (typeof expected === "string" && url.origin !== expected)
      throw Object.assign(new TypeError("The request leaves the token's origin"), {
        code: "VAULT_FETCH_ORIGIN",
      });
    const { signal } = request;
    signal.throwIfAborted();
    const body = request.body ? Buffer.from(await request.arrayBuffer()) : null;
    signal.throwIfAborted();
    const headers = {};
    for (const [name, value] of request.headers)
      if (!dropped.has(name)) headers[name] = value;
    if (body) headers["Content-Length"] = body.length;
    const send = (key) =>
      exchange(request, url, body, {
        ...headers,
        [VAULT_TOKEN_HEADER]: key ? keyedControlValue(key, [ref]) : ref,
      });
    if (!access) return send(null);
    await accessReady(access);
    let keyed = false;
    return access.run(
      (key) => {
        signal.throwIfAborted();
        keyed = key !== null;
        return send(key);
      },
      {
        isAccessProblem: (error) =>
          error?.code === "VAULT_FORWARD_FAILED" &&
          forwardAccessProblem(error.reason, keyed),
        // Only a denial means the vault refuses the key; a keyed bad request does not.
        isDenial: (error) =>
          error?.code === "VAULT_FORWARD_FAILED" &&
          forwardAccessProblem(error.reason, false),
      },
    );
  };

  // One request on the forwarder; resolves the destination's answer.
  function exchange(request, url, body, headers) {
    const { signal } = request;
    return new Promise((resolve, reject) => {
      let settled = false;
      let response = null;
      const onAbort = () => {
        req.destroy();
        response?.destroy(signal.reason);
        if (!settled) {
          settled = true;
          reject(signal.reason);
        }
      };
      const done = () => signal.removeEventListener("abort", onAbort);
      signal.addEventListener("abort", onAbort, { once: true });
      const fail = (error) => {
        done();
        if (settled) return;
        settled = true;
        reject(error);
      };
      const req = http.request(
        {
          socketPath: socket,
          method: request.method,
          path: url.pathname + url.search,
          headers,
          agent: false,
        },
        (res) => {
          report(true);
          const status = res.statusCode;
          const failure = res.headers[VAULT_ERROR_HEADER.toLowerCase()];
          if (
            failure !== undefined ||
            (status >= 300 && status < 400 && status !== 304)
          ) {
            res.destroy();
            return fail(failure !== undefined ? forwardFailed(failure) : fetchFailed());
          }
          const empty = nullBody.has(status) || request.method === "HEAD";
          let answer;
          try {
            // Throws for a status the Fetch API does not know (outside 200 to 599).
            answer = new Response(empty ? null : Readable.toWeb(res), {
              status,
              statusText: res.statusMessage,
              headers: responseHeaders(res.rawHeaders),
            });
          } catch {
            res.destroy();
            return fail(fetchFailed());
          }
          response = res;
          res.once("close", done);
          settled = true;
          resolve(answer);
          if (empty) res.resume();
        },
      );
      req.on("error", () => {
        if (settled || signal.aborted) return;
        report(false);
        fail(unreachable());
      });
      req.end(body ?? undefined);
    });
  }
}
