// The connections of the vault's mail relay to a mail server: TLS 1.2 or later from
// the first byte or as an upgrade of a plain socket after STARTTLS, with the default
// (bundled) roots of the vault's Node and the certificate checked against the bound
// host name. `ca` replaces the roots in tests only; the daemon uses `tlsTransport`.
import net from "node:net";
import tls from "node:tls";

const tlsCodes = /^(CERT_|ERR_TLS_|ERR_SSL_|DEPTH_ZERO_|SELF_SIGNED_|UNABLE_TO_)/;

/** The relay code of a failed connection: `tls-failed` or `unreachable`. */
export function transportFailure(error) {
  const code = typeof error?.code === "string" ? error.code : "";
  return code === "EPROTO" || tlsCodes.test(code) ? "tls-failed" : "unreachable";
}

// The socket at once, so the relay can destroy it at any moment, with `ready`: resolved
// once `event` fired, rejected by the first error (the socket is destroyed then) or by a
// close before it. The error listener stays, so a later error never goes unhandled.
function opening(socket, event) {
  const ready = new Promise((resolve, reject) => {
    socket.on("error", (error) => {
      socket.destroy();
      reject(error);
    });
    socket.once("close", () => reject(new Error("closed")));
    socket.once(event, resolve);
  });
  return { socket, ready };
}

export function createTlsTransport({ ca } = {}) {
  const options = (host) => ({
    host,
    // A name for SNI and the certificate check; an address is checked as one.
    servername: net.isIP(host) ? undefined : host,
    minVersion: "TLSv1.2",
    rejectUnauthorized: true,
    ...(ca && { ca }),
  });
  return {
    /** `{ socket, ready }`: TLS from the first byte when `secure`, else plain. */
    open({ host, port, secure }) {
      if (secure)
        return opening(tls.connect({ ...options(host), port }), "secureConnect");
      return opening(net.connect({ host, port }), "connect");
    },
    /** `{ socket, ready }`: the TLS socket over a connected plain `socket` (STARTTLS). */
    secure(socket, host) {
      return opening(tls.connect({ ...options(host), socket }), "secureConnect");
    },
  };
}

export const tlsTransport = createTlsTransport();
