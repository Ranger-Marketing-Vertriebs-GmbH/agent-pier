// A WebSocket opened through the vault's forwarder socket (vault/forwarder-upgrade.mjs)
// with the control header naming the token record: the vault opens the record's
// origin itself and places the secret into the handshake, so this side never holds
// it. The options are those dictation uses (dictation-service.js). No error carries the
// URL: its query may name what the caller dictates with. The control header carries the
// vault's access key first when the vault requires it (vault-access.js); a handshake the
// vault refuses for the key is not repeated, it has the access probed again for the next.
import WebSocket from "ws";
import { accessForSocket, accessReady, forwardAccessProblem } from "./vault-access.js";
import { keyedControlValue } from "./vault-access-wire.js";
import { VAULT_TOKEN_HEADER } from "./vault-token-wire.js";

// The HTTP scheme a WebSocket scheme upgrades from.
const httpSchemes = { "wss:": "https:", "ws:": "http:" };

/**
 * `connect(url, options)` for the token record `ref` on the forwarder `socket`; it
 * resolves the WebSocket once the vault's access is known (vault-fetch.js does the
 * same), so a first handshake after a start carries the key. When `origin()` answers a
 * string, a URL of another origin is refused before anything is sent (`wss:` counts
 * as `https:`, `ws:` as `http:`). `access` is the vault's access state, by default
 * the socket's.
 */
export function createVaultWebSocket({
  socket,
  ref,
  origin = () => null,
  access = accessForSocket(socket),
}) {
  return async function connect(url, options = {}) {
    let target;
    try {
      target = new URL(url);
    } catch {
      throw new TypeError("Invalid URL");
    }
    const expected = origin();
    if (typeof expected === "string") {
      const scheme = httpSchemes[target.protocol] ?? target.protocol;
      let actual = null;
      try {
        actual = new URL(`${scheme}//${target.host}`).origin;
      } catch {
        // Not a URL with an origin: refused below.
      }
      if (actual !== expected)
        throw Object.assign(new TypeError("The request leaves the token's origin"), {
          code: "VAULT_FETCH_ORIGIN",
        });
    }
    await accessReady(access);
    const key = access?.key() ?? null;
    const ws = new WebSocket(`ws+unix:${socket}:${target.pathname}${target.search}`, {
      headers: { [VAULT_TOKEN_HEADER]: key ? keyedControlValue(key, [ref]) : ref },
      handshakeTimeout: 10000,
      maxPayload: 1 << 20,
      perMessageDeflate: false,
      ...options,
    });
    // ws names a refused handshake's status in its error; the vault's refusals are 403
    // (access-denied) and 400 (a keyed value an older vault cannot read).
    if (access)
      ws.once("error", (error) => {
        const status = /^Unexpected server response: (\d+)$/.exec(error?.message)?.[1];
        const code = { 403: "access-denied", 400: "bad-request" }[status];
        if (forwardAccessProblem(code, key !== null)) access.refresh().catch(() => {});
      });
    return ws;
  };
}
