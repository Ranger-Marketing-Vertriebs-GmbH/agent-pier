import http from "node:http";
import {
  accessForSocket,
  forwardAccessProblem,
  sendWithAccess,
} from "../ssh/vault-access.js";
import { keyedControlValue } from "../ssh/vault-access-wire.js";
import {
  VAULT_ERROR_HEADER,
  VAULT_GENERATION_HEADER,
  VAULT_RENEW_HEADER,
  VAULT_TOKEN_HEADER,
} from "../ssh/vault-token-wire.js";
import {
  MAX_REDIRECTS,
  REDIRECTS,
  RedirectRefused,
  redirectedRequest,
} from "./upstream-request.js";

// A request of AgentPier's MCP proxy (mcp-proxy.js) to a header server whose values are
// in the key vault: it goes as plain HTTP over the vault's forwarder socket with the
// control header naming the server's records (several refs, comma-separated); the vault
// adds every header value and sends the request to the records' origin. The proxy never
// holds a value. A redirect is followed on that origin only (at most `MAX_REDIRECTS`,
// with fetch's method rules); the records are bound to it, so another origin could
// never get them and is refused. The vault's own failures come back in
// `AgentPier-Vault-Error` and are thrown with their code. For an OAuth login `renew` asks
// the vault to renew the generation the server refused (`AgentPier-Vault-Renew`). The
// control header carries the vault's access key first when the vault requires it; the
// buffered body lets a request be sent once more after an access denial.

const errorHeader = VAULT_ERROR_HEADER.toLowerCase();
// The vault's control, renewal and failure headers: never what a client sent.
const controlHeaders = [
  VAULT_TOKEN_HEADER,
  VAULT_RENEW_HEADER,
  VAULT_GENERATION_HEADER,
  errorHeader,
].map((name) => name.toLowerCase());
const withoutControl = (headers) =>
  Object.fromEntries(
    Object.entries(headers).filter(
      ([name]) => !controlHeaders.includes(name.toLowerCase()),
    ),
  );

function discard(response) {
  response.on("error", () => {});
  response.resume();
}

const unreachable = () =>
  Object.assign(new Error("The key vault is not reachable."), {
    code: "VAULT_UNREACHABLE",
  });

/**
 * `(target, { method, headers, body, signal, renew })` for the vault forwarder at `socket`
 * with the records `refs` bound to `origin`: `{ response }` with Node's response of the
 * last hop (its body still streaming). Throws `RedirectRefused`, `{ code:
 * "VAULT_FORWARD", vaultCode }` for an answer of the vault itself, or `{ code:
 * "VAULT_UNREACHABLE" }` when the socket fails. `request` replaces http.request;
 * `access` is the vault's access state (vault-access.js), by default the socket's.
 */
export function vaultUpstream({
  socket,
  refs,
  origin,
  request = http.request,
  access = accessForSocket(socket),
}) {
  const sendOnce = (url, { method, headers, body, signal, renew }, key) =>
    new Promise((resolve, reject) => {
      let req;
      try {
        req = request(
          {
            socketPath: socket,
            method,
            path: `${url.pathname}${url.search}`,
            headers: {
              ...withoutControl(headers),
              ...(body !== undefined && { "content-length": String(body.length) }),
              [VAULT_TOKEN_HEADER]: key ? keyedControlValue(key, refs) : refs.join(","),
              ...(renew !== undefined && { [VAULT_RENEW_HEADER]: String(renew) }),
            },
            agent: false,
            signal,
          },
          resolve,
        );
      } catch {
        return reject(unreachable());
      }
      req.on("error", (error) =>
        reject(error?.name === "AbortError" ? error : unreachable()),
      );
      req.end(body);
    });
  const send = (url, options) =>
    sendWithAccess(access, (key) => sendOnce(url, options, key), {
      problem: (response, keyed) =>
        forwardAccessProblem(response.headers[errorHeader], keyed),
      discard,
    });
  return async (target, { method, headers = {}, body, signal, renew }) => {
    let url = new URL(target);
    if (url.origin !== origin) throw new RedirectRefused("origin", url);
    let next = { method, headers, body };
    for (let hop = 0; ; hop++) {
      // The renewal is asked for on the first hop only.
      const response = await send(url, {
        ...next,
        signal,
        ...(hop === 0 && renew !== undefined && { renew }),
      });
      const failure = response.headers[errorHeader];
      if (failure !== undefined) {
        discard(response);
        throw Object.assign(new Error("The key vault refused the request."), {
          code: "VAULT_FORWARD",
          vaultCode: String(failure),
        });
      }
      const location = REDIRECTS.has(response.statusCode) && response.headers.location;
      if (!location) return { response };
      discard(response);
      let moved;
      try {
        moved = new URL(location, url);
      } catch {
        throw new RedirectRefused("location", null);
      }
      if (moved.origin !== origin) throw new RedirectRefused("origin", moved);
      if (hop >= MAX_REDIRECTS) throw new RedirectRefused("hops", moved);
      next = redirectedRequest(response.statusCode, next);
      moved.hash = "";
      url = moved;
    }
  };
}
