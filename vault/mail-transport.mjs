// The connections of the vault's mail relay to a mail server: TLS 1.2 or later from
// the first byte or as an upgrade of a plain socket after STARTTLS, with the system's
// roots and the certificate checked against the bound host name. `ca` replaces the
// roots in tests only; the daemon uses `tlsTransport`.
import net from "node:net";
import tls from "node:tls";

const tlsCodes = /^(CERT_|ERR_TLS_|ERR_SSL_|DEPTH_ZERO_|SELF_SIGNED_|UNABLE_TO_)/;

/** The relay code of a failed connection: `tls-failed` or `unreachable`. */
export function transportFailure(error) {
  const code = typeof error?.code === "string" ? error.code : "";
  return code === "EPROTO" || tlsCodes.test(code) ? "tls-failed" : "unreachable";
}

// Resolves with the socket once `event` fired; rejects with the first error, after
// destroying the socket. The error listener stays, so a later error never goes
// unhandled.
function settle(socket, event) {
  return new Promise((resolve, reject) => {
    socket.on("error", (error) => {
      socket.destroy();
      reject(error);
    });
    socket.once(event, () => resolve(socket));
  });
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
    /** A connected socket: TLS from the first byte when `secure`, else plain. */
    open({ host, port, secure }) {
      if (secure) return settle(tls.connect({ ...options(host), port }), "secureConnect");
      return settle(net.connect({ host, port }), "connect");
    },
    /** The TLS socket over a connected plain `socket` (after STARTTLS). */
    secure(socket, host) {
      return settle(tls.connect({ ...options(host), socket }), "secureConnect");
    },
  };
}

export const tlsTransport = createTlsTransport();
