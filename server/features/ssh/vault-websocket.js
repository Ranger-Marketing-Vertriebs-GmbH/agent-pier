// A WebSocket opened through the vault's forwarder socket (vault/forwarder-upgrade.mjs)
// with the control header naming the token record: the vault opens the record's
// origin itself and places the secret into the handshake, so this side never holds
// it. The options are those dictation uses (dictation-service.js). No error carries the
// URL: its query may name what the caller dictates with.
import WebSocket from "ws";
import { VAULT_TOKEN_HEADER } from "./vault-token-wire.js";

// The HTTP scheme a WebSocket scheme upgrades from.
const httpSchemes = { "wss:": "https:", "ws:": "http:" };

/**
 * `connect(url, options)` for the token record `ref` on the forwarder `socket`. When
 * `origin()` answers a string, a URL of another origin is refused before anything is
 * sent (`wss:` counts as `https:`, `ws:` as `http:`).
 */
export function createVaultWebSocket({ socket, ref, origin = () => null }) {
  return function connect(url, options = {}) {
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
    return new WebSocket(`ws+unix:${socket}:${target.pathname}${target.search}`, {
      headers: { [VAULT_TOKEN_HEADER]: ref },
      handshakeTimeout: 10000,
      maxPayload: 1 << 20,
      perMessageDeflate: false,
      ...options,
    });
  };
}
