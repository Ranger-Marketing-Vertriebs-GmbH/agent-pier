// The SFTP relay of one vault instance: a small SSH server on the instance's relay
// socket. A local client signs in with auth "none" and a login `<accessId>.<revision>`
// that names a password record; on its one `sftp` subsystem request the relay opens the
// real SSH connection itself, with the stored password and the pinned host key, and
// pipes the subsystem channel both ways. Nothing else is served: no shell, exec, pty,
// forwarding or second session. The client never sees the password; a failed back
// connection reaches it as one stderr line and an exit status (vault-relay-wire.js).
// Audit lines name the access and the outcome, never a host or a password.
import ssh2 from "ssh2";
import { appendAudit } from "./audit.mjs";
import {
  parseRelayLogin,
  RELAY_EXIT,
  relayExecRefusal,
  relayFailureLine,
} from "../server/features/ssh/vault-relay-wire.js";
import {
  authHandler,
  connectFailureCode,
  hostKeyAlgorithms,
  passwordMethods,
  pinnedKey,
} from "../server/features/sftp/sftp-sign-in.js";

const { Client, Server } = ssh2;

export const relayLimits = Object.freeze({
  maxConnections: 16,
  handshakeMs: 10_000,
  connectMs: 10_000,
  keepaliveMs: 15_000,
  idleMs: 900_000,
});

const outcomes = {
  SFTP_UNREACHABLE: "unreachable",
  SFTP_HOST_KEY_MISMATCH: "host-key",
  SFTP_AUTH_FAILED: "auth",
  SFTP_TIMEOUT: "timeout",
  SFTP_FAILED: "failed",
};

// Calls `done` once every write queued on the channel and its stderr went out, so an
// exit status sent then follows the data. A channel the client closed never calls back.
function afterWrites(channel, done) {
  let pending = 2;
  const next = () => --pending === 0 && done();
  channel.write(Buffer.alloc(0), next);
  channel.stderr.write(Buffer.alloc(0), next);
}

/**
 * Serves the relay on `server` (a bound net.Server). `hostKey` is the relay's own
 * OpenSSH private key text. `open()` counts the live back connections.
 */
export function serveRelay({
  server,
  hostKey,
  passwords,
  auditFile,
  uid,
  instanceId,
  log,
  limits = relayLimits,
}) {
  const backs = new Set();
  const handshakeTimers = new WeakMap();

  function audit(details) {
    try {
      appendAudit(auditFile, { action: "relay", uid, instanceId, ...details });
    } catch {
      log(`relay of instance ${instanceId}: cannot write the audit log`);
    }
  }

  const ssh = new Server({ hostKeys: [hostKey] }, serveConnection);
  ssh.on("error", () => {});

  server.maxConnections = limits.maxConnections;
  server.on("connection", (socket) => {
    socket.on("error", () => {});
    // Until the client has signed in; cleared on "ready".
    const timer = setTimeout(() => socket.destroy(), limits.handshakeMs);
    handshakeTimers.set(socket, timer);
    socket.once("close", () => clearTimeout(timer));
    ssh.injectSocket(socket);
  });

  function serveConnection(front) {
    // The record named by the login, held from sign-in until the back sign-in.
    let record = null;
    let sessions = 0;
    let back = null;
    let idle = null;
    let closed = false;
    const touch = () => idle?.refresh();
    // ssh2 keeps the socket it serves as `_sock` (pinned by the relay's tests).
    const socket = front._sock;

    front.on("error", () => {});
    front.on("authentication", (ctx) => {
      // ssh2 never lists "none" (RFC 4252), so a refusal offers no method at all.
      if (ctx.method !== "none") return ctx.reject(["none"]);
      const ids = parseRelayLogin(ctx.username);
      const found = ids ? passwords.get(ids.accessId, ids.revision) : null;
      if (!found) {
        audit({ ...ids, outcome: "refused" });
        return ctx.reject(["none"]);
      }
      record = found;
      ctx.accept();
    });
    front.on("ready", () => {
      clearTimeout(handshakeTimers.get(socket));
      idle = setTimeout(() => {
        back?.destroy();
        socket.destroy();
      }, limits.idleMs);
    });
    front.on("close", () => {
      closed = true;
      clearTimeout(idle);
      record = null;
      back?.destroy();
    });
    front.on("session", (accept, reject) => {
      if (sessions++ > 0) return reject();
      const session = accept();
      session.on("exec", (acceptExec) => {
        const channel = acceptExec();
        if (!channel) return;
        channel.stderr.write(relayExecRefusal, () => {
          channel.exit(1);
          channel.end();
        });
      });
      session.on("subsystem", (acceptSubsystem, rejectSubsystem, info) => {
        if (info.name !== "sftp") return rejectSubsystem?.();
        // At once: when the client's EOF came in the same read, the session is ending
        // by the time any later accept() runs, and it would return nothing.
        const channel = acceptSubsystem();
        if (!channel) return;
        channel.pause();
        relay(channel);
      });
    });

    // Ends the connection once the channel's last packets went out.
    function endAfter(channel) {
      if (channel.writableFinished) return front.end();
      channel.once("finish", () => front.end());
    }

    function refuse(channel, code) {
      channel.stderr.write(relayFailureLine(code), () => {
        channel.exit(RELAY_EXIT[code]);
        channel.end();
        endAfter(channel);
      });
    }

    function relay(channel) {
      const { accessId, revision, host, port, username, hostKey: pinned } = record ?? {};
      const pin = record ? pinnedKey(pinned) : null;
      let settled = false;
      let hostRejected = false;
      const settle = (code, backChannel) => {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        record = null;
        if (closed) return;
        if (code) {
          audit({ accessId, revision, outcome: outcomes[code] });
          log(`relay of instance ${instanceId}: ${code}`);
          back?.destroy();
          return refuse(channel, code);
        }
        audit({ accessId, revision, outcome: "ok" });
        bridge(channel, backChannel);
      };
      const timer = setTimeout(() => settle("SFTP_TIMEOUT"), limits.connectMs);
      channel.once("close", () => {
        settled = true;
        clearTimeout(timer);
        back?.destroy();
      });
      if (!pin) return settle("SFTP_FAILED");

      back = new Client();
      const current = back;
      backs.add(current);
      current.once("close", () => {
        backs.delete(current);
        settle(hostRejected ? "SFTP_HOST_KEY_MISMATCH" : "SFTP_UNREACHABLE");
      });
      current.on("error", (error) => settle(connectFailureCode(error, hostRejected)));
      current.once("ready", () =>
        current.subsys("sftp", (error, backChannel) =>
          error ? settle("SFTP_FAILED") : settle(null, backChannel),
        ),
      );
      try {
        current.connect({
          host,
          port,
          username,
          readyTimeout: limits.connectMs,
          keepaliveInterval: limits.keepaliveMs,
          algorithms: { serverHostKey: hostKeyAlgorithms(pin.type) },
          hostVerifier: (key) => {
            const trusted = Buffer.isBuffer(key) && key.equals(pin.blob);
            hostRejected = !trusted;
            return trusted;
          },
          authHandler: authHandler(passwordMethods(username, record.password)),
        });
      } catch {
        settle("SFTP_FAILED");
      }
    }

    // Pipes the front channel and the back subsystem both ways with backpressure. When
    // the back channel is done its exit status follows the last data, then EOF/close.
    function bridge(frontChannel, backChannel) {
      frontChannel.on("data", touch);
      backChannel.on("data", touch);
      frontChannel.pipe(backChannel, { end: false });
      frontChannel.once("end", () => backChannel.eof());
      backChannel.pipe(frontChannel, { end: false });
      backChannel.stderr.pipe(frontChannel.stderr, { end: false });
      let exit = null;
      let waiting = 3;
      backChannel.on("exit", (...status) => (exit = status));
      const finish = () => {
        if (--waiting > 0) return;
        back?.end();
        afterWrites(frontChannel, () => {
          const [code, signal, dumped, description] = exit ?? [];
          if (typeof code === "number") frontChannel.exit(code);
          else if (signal)
            frontChannel.exit(signal.replace(/^SIG/, ""), !!dumped, description || "");
          frontChannel.end();
          endAfter(frontChannel);
        });
      };
      backChannel.once("end", finish);
      backChannel.stderr.once("end", finish);
      backChannel.once("close", finish);
      frontChannel.once("close", () => backChannel.close());
    }
  }

  return { open: () => backs.size };
}
