// The SFTP relay of one vault instance: a small SSH server on the instance's relay
// socket. A local client signs in with auth "none" and a login `<accessId>.<revision>`
// that names a password record; on its one `sftp` subsystem request the relay opens the
// real SSH connection itself, with the stored password and the pinned host key, and
// pipes the subsystem channel both ways. Nothing else is served: no shell, exec, pty,
// forwarding or second session. The client never sees the password; a failed back
// connection reaches it as one stderr line and an exit status (vault-relay-wire.js).
// Audit lines name the access and the outcome, never a host or a password.
//
// From vault protocol 10 on, the first line on a connection, before the SSH banner, is
// `<login> <key>` (vault-access-wire.js): the installation's access key and the one
// login the connection may sign in with. Without it (or with a wrong key) the relay
// closes the connection without a byte and audits `access-denied` (access-gate.mjs).
import ssh2 from "ssh2";
import { createAccessGate } from "./access-gate.mjs";
import { appendAudit } from "./audit.mjs";
import {
  ACCESS_FIRST_MS,
  RELAY_LINE_MAX,
  parseRelayAccessLine,
} from "../server/features/ssh/vault-access-wire.js";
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

// After its channel is done, a connection waits this long for the client to leave
// before the relay ends it. OpenSSH's ssh disconnects by itself once its last channel
// closes; a DISCONNECT from the relay that arrives first makes it exit 255.
export const closeGraceMs = 2_000;

const outcomes = {
  SFTP_UNREACHABLE: "unreachable",
  SFTP_HOST_KEY_MISMATCH: "host-key",
  SFTP_AUTH_FAILED: "auth",
  SFTP_TIMEOUT: "timeout",
  SFTP_FAILED: "failed",
};

// Whether a write to `stream` can still go out: ssh2 ends a channel's stderr when the
// client closes the channel, even with a write pending.
const writable = (stream) =>
  Boolean(stream?.writable && !stream.writableEnded && !stream.destroyed);

// Calls `done` once every write queued on the channel and its stderr went out, so an
// exit status sent then follows the data. A channel the client closed never calls back.
function afterWrites(channel, done) {
  const streams = [channel, channel.stderr].filter(writable);
  let pending = streams.length;
  if (pending === 0) return done();
  for (const stream of streams)
    stream.write(Buffer.alloc(0), () => --pending === 0 && done());
}

/**
 * Serves the relay on `server` (a bound net.Server). `hostKey` is the relay's own
 * OpenSSH private key text. `open()` counts the live back connections; `connections()`
 * lists the ssh2 objects of each signed-in connection, for tests.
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
  // The digest of the installation's access key: no connection is served without it.
  accessDigest = null,
  // How long a connection may take to send its first line.
  firstLineMs = ACCESS_FIRST_MS,
}) {
  const backs = new Set();
  const live = new Set();
  const handshakeTimers = new WeakMap();
  // The login the first line of each connection pinned.
  const pinnedLogins = new WeakMap();
  const gate = createAccessGate({
    digest: accessDigest,
    kind: "relay",
    auditFile,
    uid,
    instanceId,
    log,
  });

  function audit(details) {
    try {
      appendAudit(auditFile, { action: "relay", uid, instanceId, ...details });
    } catch {
      log(`relay of instance ${instanceId}: cannot write the audit log`);
    }
  }

  const ssh = new Server({ hostKeys: [hostKey] }, (front) => {
    try {
      serveConnection(front);
    } catch {
      log(`relay of instance ${instanceId}: cannot serve a connection`);
      front._sock?.destroy();
    }
  });
  ssh.on("error", () => {});

  server.maxConnections = limits.maxConnections;
  server.on("connection", (socket) => {
    socket.on("error", () => {});
    // Until the client has signed in; cleared on "ready".
    const timer = setTimeout(() => socket.destroy(), limits.handshakeMs);
    handshakeTimers.set(socket, timer);
    socket.once("close", () => clearTimeout(timer));
    readFirstLine(socket);
  });

  // Reads `<login> <key>\n` from the raw socket; a connection whose line does not carry
  // the access key goes without a byte. The bytes after the line are SSH.
  function readFirstLine(socket) {
    let buffered = Buffer.alloc(0);
    const deadline = setTimeout(() => socket.destroy(), firstLineMs);
    socket.once("close", () => clearTimeout(deadline));
    const read = (chunk) => {
      buffered = Buffer.concat([buffered, chunk]);
      const end = buffered.subarray(0, RELAY_LINE_MAX).indexOf(0x0a);
      if (end === -1 && buffered.length < RELAY_LINE_MAX) return;
      socket.off("data", read);
      socket.pause();
      clearTimeout(deadline);
      const line =
        end === -1
          ? null
          : parseRelayAccessLine(buffered.subarray(0, end).toString("latin1"));
      if (!line || !gate.accepts(line.key)) {
        gate.deny();
        return socket.destroy();
      }
      pinnedLogins.set(socket, line.login);
      const rest = buffered.subarray(end + 1);
      buffered = null;
      if (rest.length) socket.unshift(rest);
      try {
        ssh.injectSocket(socket);
      } catch {
        log(`relay of instance ${instanceId}: cannot serve a connection`);
        socket.destroy();
      }
    };
    socket.on("data", read);
  }

  function serveConnection(front) {
    // ssh2 keeps the socket it serves as `_sock` (pinned by the relay's tests). Without
    // it the connection cannot be timed out or torn down: refuse it. With no listener
    // for "authentication" ssh2 refuses every sign-in; the handshake timer closes it.
    const socket = front._sock;
    front.on("error", () => {});
    if (!socket) {
      log(`relay of instance ${instanceId}: ssh2 gave no socket; connection refused`);
      return;
    }

    // The record the login named at sign-in; the password is read again only when the
    // sftp request comes, so a record removed in between is refused.
    let ids = null;
    let audited = false;
    let sessions = 0;
    let back = null;
    let idle = null;
    let closed = false;
    // Whether the bridge runs: a back error then tears the connection down at once.
    let bridged = false;
    const entry = { front, back: null };
    const touch = () => idle?.refresh();

    function outcome(name) {
      if (audited || !ids) return;
      audited = true;
      audit({ ...ids, outcome: name });
    }

    // The one way a connection ends on an error: both legs go.
    function teardown() {
      if (closed) return;
      closed = true;
      clearTimeout(idle);
      back?.destroy();
      socket.destroy();
    }

    // Every emitter the relay obtains gets an error listener at once.
    function guard(emitter) {
      emitter?.on("error", teardown);
      return emitter;
    }

    // ssh2 calls these: a throw would escape into its parser or a timer.
    const safe =
      (fn) =>
      (...args) => {
        try {
          return fn(...args);
        } catch {
          log(`relay of instance ${instanceId}: connection failed`);
          teardown();
        }
      };

    guard(front);
    front.on(
      "authentication",
      safe((ctx) => {
        // ssh2 never lists "none" (RFC 4252), so a refusal offers no method at all.
        if (ctx.method !== "none") return ctx.reject(["none"]);
        const named = parseRelayLogin(ctx.username);
        // Only the login the first line named signs in.
        const pinned = ctx.username === pinnedLogins.get(socket);
        const found =
          named && pinned ? passwords.get(named.accessId, named.revision) : null;
        if (!found) {
          audit({ ...named, outcome: "refused" });
          return ctx.reject(["none"]);
        }
        ids = { accessId: found.accessId, revision: found.revision };
        ctx.accept();
      }),
    );
    front.on(
      "ready",
      safe(() => {
        clearTimeout(handshakeTimers.get(socket));
        live.add(entry);
        idle = setTimeout(teardown, limits.idleMs);
      }),
    );
    front.on("close", () => {
      live.delete(entry);
      outcome("aborted");
      teardown();
    });
    front.on(
      "session",
      safe((accept, reject) => {
        if (sessions++ > 0) return reject();
        const session = guard(accept());
        if (!session) return;
        // Stock sftp and scp send one exec or subsystem request per session; a second
        // one (which ssh2 would leave unanswered) ends the connection.
        let used = false;
        session.on(
          "exec",
          safe((acceptExec) => {
            if (used) return teardown();
            used = true;
            const channel = acceptExec();
            if (!channel) return teardown();
            guard(channel);
            guard(channel.stderr);
            outcome("exec-refused");
            refuse(channel, relayExecRefusal, 1);
          }),
        );
        session.on(
          "subsystem",
          safe((acceptSubsystem, rejectSubsystem, info) => {
            if (used) return teardown();
            if (info.name !== "sftp") return rejectSubsystem?.();
            used = true;
            // At once: when the client's EOF came in the same read, the session is
            // ending by the time any later accept() runs, and it would return nothing.
            const channel = acceptSubsystem();
            if (!channel) return teardown();
            guard(channel);
            guard(channel.stderr);
            channel.pause();
            relay(channel);
          }),
        );
      }),
    );

    // Ends the connection once the channel's last packets went out and the client had
    // closeGraceMs to leave by itself.
    function endAfter(channel) {
      const end = () => {
        const timer = setTimeout(
          safe(() => front.end()),
          closeGraceMs,
        );
        front.once("close", () => clearTimeout(timer));
      };
      if (channel.writableFinished || !channel.writable) return end();
      channel.once("finish", end);
    }

    // Writes `line` to stderr, then the exit status, then EOF/close, then ends.
    function refuse(channel, line, status) {
      const finish = safe(() => {
        channel.exit(status);
        if (writable(channel)) channel.end();
        endAfter(channel);
      });
      if (writable(channel.stderr)) channel.stderr.write(line, finish);
      else finish();
    }

    function relay(channel) {
      const record = ids ? passwords.get(ids.accessId, ids.revision) : null;
      if (!record) {
        outcome("refused");
        return refuse(channel, relayFailureLine("SFTP_FAILED"), RELAY_EXIT.SFTP_FAILED);
      }
      const { host, port, username, hostKey: pinned, password } = record;
      const pin = pinnedKey(pinned);
      let settled = false;
      let hostRejected = false;
      const settle = safe((code, backChannel) => {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        if (closed) return;
        if (code) {
          outcome(outcomes[code]);
          log(`relay of instance ${instanceId}: ${code}`);
          back?.destroy();
          return refuse(channel, relayFailureLine(code), RELAY_EXIT[code]);
        }
        outcome("ok");
        bridged = true;
        bridge(channel, backChannel);
      });
      const timer = setTimeout(() => settle("SFTP_TIMEOUT"), limits.connectMs);
      channel.once("close", () => {
        settled = true;
        clearTimeout(timer);
        back?.destroy();
      });
      if (!pin) return settle("SFTP_FAILED");

      back = new Client();
      entry.back = back;
      const current = back;
      // Its own error listener, at once: before the bridge an error is the failure
      // reply, while it runs both legs go.
      current.on("error", (error) => {
        if (!settled) settle(connectFailureCode(error, hostRejected));
        else if (bridged) teardown();
      });
      backs.add(current);
      current.once("close", () => {
        backs.delete(current);
        // An orderly close while the bridge runs drains: the data already received, then
        // the exit status, reach the front before it ends (bounded by the idle timer).
        settle(hostRejected ? "SFTP_HOST_KEY_MISMATCH" : "SFTP_UNREACHABLE");
      });
      current.once(
        "ready",
        safe(() =>
          current.subsys("sftp", (error, backChannel) => {
            guard(backChannel);
            guard(backChannel?.stderr);
            if (error) settle("SFTP_FAILED");
            else settle(null, backChannel);
          }),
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
          authHandler: authHandler(passwordMethods(username, password)),
        });
      } catch {
        settle("SFTP_FAILED");
      }
    }

    // Pipes the front channel and the back subsystem both ways with backpressure. When
    // the back channel is done its exit status follows the last data, then EOF/close.
    // A pipe write to a stream ssh2 already ended errors, and its error listener tears
    // the connection down.
    function bridge(frontChannel, backChannel) {
      frontChannel.on("data", touch);
      backChannel.on("data", touch);
      frontChannel.pipe(backChannel, { end: false });
      frontChannel.once(
        "end",
        safe(() => backChannel.eof()),
      );
      backChannel.pipe(frontChannel, { end: false });
      backChannel.stderr.pipe(frontChannel.stderr, { end: false });
      let exit = null;
      let waiting = 3;
      backChannel.on("exit", (...status) => (exit = status));
      const finish = safe(() => {
        if (--waiting > 0) return;
        back?.end();
        afterWrites(
          frontChannel,
          safe(() => {
            const [code, signal, dumped, description] = exit ?? [];
            if (typeof code === "number") frontChannel.exit(code);
            else if (signal)
              frontChannel.exit(signal.replace(/^SIG/, ""), !!dumped, description || "");
            if (writable(frontChannel)) frontChannel.end();
            endAfter(frontChannel);
          }),
        );
      });
      backChannel.once("end", finish);
      backChannel.stderr.once("end", finish);
      backChannel.once("close", finish);
      frontChannel.once(
        "close",
        safe(() => backChannel.close()),
      );
    }
  }

  return { open: () => backs.size, connections: () => [...live] };
}
