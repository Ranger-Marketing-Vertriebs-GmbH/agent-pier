import net from "node:net";
import { PassThrough } from "node:stream";
import ssh2 from "ssh2";
import { isSftpProblem, sftpProblem } from "./sftp-errors.js";
import { assertAgentReachable, HostKeyAgent } from "./sftp-key-agent.js";
import {
  authHandler,
  connectFailureCode,
  hostKeyAlgorithms,
  passwordMethods,
  pinnedKey,
} from "./sftp-sign-in.js";
import {
  isKeyBackendProblem,
  passwordNotInVault,
  vaultAccessDenied,
  vaultNoRelay,
  vaultUnreachable,
} from "../ssh/ssh-errors.js";
import { relayProblemCode } from "../ssh/vault-relay-wire.js";

// Pure-JS SFTP client: credentials stay in this process (no argv, env or helper
// process) and the server must present exactly the pinned host key. A password in the
// vault never reaches it: the vault's relay signs in instead.
const { Client } = ssh2;
const { STATUS_CODE } = ssh2.utils.sftp;

function connectProblem(error, hostRejected) {
  if (isSftpProblem(error) || isKeyBackendProblem(error)) return error;
  return sftpProblem(connectFailureCode(error, hostRejected));
}

function authMethods({ username, password, privateKey, agent }) {
  if (privateKey) return [{ type: "publickey", username, key: privateKey }];
  if (agent) {
    const { publicKey, sign } = agent;
    return [{ type: "agent", username, agent: new HostKeyAgent({ publicKey, sign }) }];
  }
  return passwordMethods(username, password);
}

function entryType(attrs) {
  if (attrs?.isSymbolicLink?.()) return "link";
  if (attrs?.isDirectory?.()) return "dir";
  if (attrs?.isFile?.()) return "file";
  return "other";
}

function metadata(attrs) {
  return {
    type: entryType(attrs),
    size: Number(attrs?.size || 0),
    mtimeMs: Number(attrs?.mtime || 0) * 1000,
  };
}

class SftpSession {
  #client;
  #sftp;
  #idleMs;
  #signal;
  #onAbort;
  #reason = null;
  #pending = new Set();
  #streams = new Map();

  constructor(client, sftp, { signal, idleMs }) {
    this.#client = client;
    this.#sftp = sftp;
    this.#idleMs = idleMs;
    this.#signal = signal;
    this.#onAbort = () => this.#shut("SFTP_CANCELLED");
    signal?.addEventListener("abort", this.#onAbort, { once: true });
    const lost = () => this.#shut("SFTP_UNREACHABLE");
    client.on("close", lost);
    client.on("end", lost);
    client.on("error", lost);
    sftp.on("close", lost);
    if (signal?.aborted) this.#onAbort();
  }

  get closed() {
    return this.#reason !== null;
  }

  #shut(code) {
    if (this.#reason) return;
    this.#reason = code;
    this.#signal?.removeEventListener("abort", this.#onAbort);
    for (const fail of this.#pending) fail(sftpProblem(code));
    this.#pending.clear();
    // A destroyed stream may never emit "close" once the channel is gone.
    for (const [stream, disarm] of this.#streams) {
      disarm();
      stream.destroy(sftpProblem(code));
    }
    this.#streams.clear();
    this.#client.destroy();
  }

  #problem(error) {
    if (this.#reason) return sftpProblem(this.#reason);
    if (isSftpProblem(error)) return error;
    if (error?.code === STATUS_CODE.NO_SUCH_FILE) return sftpProblem("SFTP_NOT_FOUND");
    if (error?.code === STATUS_CODE.PERMISSION_DENIED)
      return sftpProblem("SFTP_PERMISSION");
    return sftpProblem("SFTP_FAILED");
  }

  #call(run) {
    if (this.#reason) return Promise.reject(sftpProblem(this.#reason));
    return new Promise((resolve, reject) => {
      let timer = null;
      const finish = (error, value) => {
        if (!this.#pending.delete(finish)) return;
        clearTimeout(timer);
        if (error) reject(error);
        else resolve(value);
      };
      this.#pending.add(finish);
      timer = setTimeout(() => {
        finish(sftpProblem("SFTP_TIMEOUT"));
        this.#shut("SFTP_TIMEOUT");
      }, this.#idleMs);
      try {
        run((error, value) => finish(error ? this.#problem(error) : null, value));
      } catch (error) {
        finish(this.#problem(error));
      }
    });
  }

  // Arms the idle timer only while a request waits on the server, so a paused
  // consumer never counts as an unresponsive host.
  #watch(stream, readable) {
    let timer = null;
    const arm = () => {
      clearTimeout(timer);
      timer = setTimeout(() => {
        this.#shut("SFTP_TIMEOUT");
        stream.destroy(sftpProblem("SFTP_TIMEOUT"));
      }, this.#idleMs);
    };
    const disarm = () => clearTimeout(timer);
    if (readable) {
      const read = stream._read;
      const push = stream.push;
      stream._read = function (size) {
        arm();
        return read.call(this, size);
      };
      stream.push = function (...args) {
        disarm();
        return push.apply(this, args);
      };
    } else {
      for (const name of ["_write", "_writev"]) {
        const write = stream[name];
        stream[name] = function (...args) {
          const done = args.pop();
          arm();
          return write.call(this, ...args, (error) => {
            disarm();
            done(error);
          });
        };
      }
    }
    // Server status texts may name remote paths: keep only the bare code visible.
    stream.prependListener("error", (error) => {
      if (isSftpProblem(error) && error.message === error.code) return;
      const problem = this.#problem(error);
      Object.defineProperty(error, "detail", { value: error.message, enumerable: false });
      Object.assign(error, {
        code: problem.code,
        status: problem.status,
        message: problem.code,
        stack: problem.stack,
      });
    });
    const release = () => {
      disarm();
      this.#streams.delete(stream);
    };
    stream.once("close", release);
    stream.once("error", release);
    this.#streams.set(stream, disarm);
    return stream;
  }

  #stream(create, readable) {
    if (this.#reason) {
      const stream = new PassThrough();
      stream.destroy(sftpProblem(this.#reason));
      return stream;
    }
    return this.#watch(create(), readable);
  }

  realpath(remote) {
    return this.#call((done) => this.#sftp.realpath(remote, done));
  }

  async lstat(remote) {
    try {
      return metadata(await this.#call((done) => this.#sftp.lstat(remote, done)));
    } catch (error) {
      if (error.code === "SFTP_NOT_FOUND") return null;
      throw error;
    }
  }

  async readdir(remote) {
    const list = await this.#call((done) => this.#sftp.readdir(remote, done));
    return list
      .filter(({ filename }) => filename !== "." && filename !== "..")
      .map(({ filename, attrs }) => ({ name: filename, ...metadata(attrs) }));
  }

  async mkdir(remote) {
    await this.#call((done) => this.#sftp.mkdir(remote, done));
  }

  async rename(from, to, { overwrite = false } = {}) {
    if (overwrite && (await this.#posixRename(from, to))) return;
    try {
      await this.#call((done) => this.#sftp.rename(from, to, done));
    } catch (error) {
      if (!overwrite || error.code !== "SFTP_FAILED") throw error;
      // Without posix-rename a plain RENAME refuses an existing target. Replace
      // only a regular file: unlink it, then rename. Between the two calls the
      // target briefly does not exist; a directory or link is never removed.
      const target = await this.lstat(to);
      if (!target) throw error;
      if (target.type !== "file") throw sftpProblem("SFTP_TYPE_CONFLICT");
      await this.unlink(to);
      await this.#call((done) => this.#sftp.rename(from, to, done));
    }
  }

  // Resolves false when the server does not advertise posix-rename@openssh.com
  // (ssh2 then throws synchronously before sending anything).
  async #posixRename(from, to) {
    let supported = true;
    await this.#call((done) => {
      try {
        this.#sftp.ext_openssh_rename(from, to, done);
      } catch (error) {
        if (!/does not support/.test(String(error?.message))) throw error;
        supported = false;
        done(null);
      }
    });
    return supported;
  }

  async unlink(remote) {
    await this.#call((done) => this.#sftp.unlink(remote, done));
  }

  async rmdir(remote) {
    await this.#call((done) => this.#sftp.rmdir(remote, done));
  }

  async setTimes(remote, mtimeMs) {
    const seconds = Math.floor(Number(mtimeMs) / 1000);
    await this.#call((done) => this.#sftp.utimes(remote, seconds, seconds, done));
  }

  readStream(remote) {
    return this.#stream(() => this.#sftp.createReadStream(remote), true);
  }

  writeStream(remote) {
    return this.#stream(() => this.#sftp.createWriteStream(remote), false);
  }

  close() {
    this.#shut("SFTP_CANCELLED");
  }
}

/**
 * Opens an SFTP session with `connection` (sftpConnection). A key sign-in
 * (`connection.agent`) first checks that the key backend answers and holds the key, so a
 * stopped vault or a missing key fails with its own translated problem instead of a
 * refused sign-in. A password in the vault (`connection.relay`) is reached through the
 * vault's SFTP relay (relayTarget).
 */
export async function openSftp(connection, options = {}) {
  if (connection?.relay) {
    const target = await relayTarget(connection.relay, options.signal);
    try {
      return await connect(target, { connectMs: RELAY_CONNECT_MS, ...options });
    } catch (error) {
      throw await busyOrRefused(connection.relay, error, options.signal);
    }
  }
  if (connection?.agent && !options.signal?.aborted)
    await assertAgentReachable(connection.agent);
  return connect(
    {
      host: connection?.host,
      port: connection?.port || 22,
      username: connection?.username,
      hostKey: connection?.hostKey,
      methods: authMethods(connection ?? {}),
    },
    options,
  );
}

// Longer than the relay's 10 s back timeout, so the client hears the relay's reason.
const RELAY_CONNECT_MS = 15000;

/**
 * The relay as a connect target: its Unix socket, its own host key from the vault's
 * version reply, pinned like any host key, and the login `<accessId>.<revision>` with
 * authentication `none` only, so no password or key ever goes to the relay. A vault
 * that does not answer fails with SSH_VAULT_UNREACHABLE, one without a relay with
 * SSH_VAULT_NO_RELAY (the password is in the vault, which cannot use it now); neither
 * falls back to a file. `info()` may add a `preamble` (a session's tools reach the relay
 * through the server's door, which reads one line first: ssh-relay-door-wire.js).
 */
async function relayTarget(relay, signal) {
  if (signal?.aborted) throw sftpProblem("SFTP_CANCELLED");
  let info;
  try {
    info = await relay.info();
  } catch {
    throw vaultUnreachable();
  }
  if (!info) throw vaultNoRelay();
  if (!pinnedKey(info.hostKey)) throw vaultUnreachable();
  return {
    relay: true,
    socket: info.socket,
    ...(typeof info.preamble === "string" ? { preamble: info.preamble } : {}),
    username: relay.login,
    refusesAccess: () => relay.refusesAccess?.() === true,
    hostKey: info.hostKey,
    methods: [{ type: "none", username: relay.login }],
  };
}

// Over the relay the client only meets the vault: a refused login names a password the
// vault does not hold; a relay that takes the connection and drops it before the
// handshake refused the access key when the vault is known to refuse it, and is at its
// connection limit otherwise; any other failure before the handshake, or
// another host key than the vault named, means the vault does not answer. A failed
// back connection arrives later, as the exit status of the SFTP channel.
function relayConnectProblem(error, { hostRejected, handshaken, dropped, refused }) {
  if (isSftpProblem(error) || isKeyBackendProblem(error)) return error;
  if (error?.level === "client-authentication") return passwordNotInVault();
  if (hostRejected) return vaultUnreachable();
  if (!handshaken && dropped())
    return refused() ? vaultAccessDenied() : sftpProblem("SFTP_BUSY");
  if (!handshaken) return vaultUnreachable();
  return sftpProblem(connectFailureCode(error, false));
}

// A relay that dropped the connection unanswered is busy or refused the access key.
// When nothing told the server of a refusal yet (the first attempt after a start), one
// short keyed check asks the vault; a check that fails leaves the busy answer. A
// cancelled call (`signal`) does not wait for the check.
async function busyOrRefused(relay, error, signal) {
  if (error?.code !== "SFTP_BUSY" || typeof relay.checkAccess !== "function")
    return error;
  if (signal?.aborted) return sftpProblem("SFTP_CANCELLED");
  let stop;
  const aborted = new Promise((resolve) => {
    stop = resolve;
    signal?.addEventListener("abort", stop, { once: true });
  });
  try {
    await Promise.race([relay.checkAccess(), aborted]);
  } catch {
    // A denial marked the access refused; any other failure leaves it as it was.
  } finally {
    signal?.removeEventListener("abort", stop);
  }
  if (signal?.aborted) return sftpProblem("SFTP_CANCELLED");
  return relay.refusesAccess?.() === true ? vaultAccessDenied() : error;
}

function channelProblem(target, error) {
  if (target.relay && Number.isInteger(error?.code))
    return sftpProblem(relayProblemCode(error.code));
  return sftpProblem("SFTP_FAILED");
}

function connect(target, { signal, connectMs = 10000, idleMs = 60000 } = {}) {
  if (signal?.aborted) return Promise.reject(sftpProblem("SFTP_CANCELLED"));
  const pin = pinnedKey(target.hostKey);
  if (!pin) return Promise.reject(sftpProblem("SFTP_HOST_KEY_MISMATCH"));
  return new Promise((resolve, reject) => {
    const client = new Client();
    const sock = target.relay ? net.connect(target.socket) : null;
    let hostRejected = false;
    let handshaken = false;
    let settled = false;
    const finish = (error, session) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      signal?.removeEventListener("abort", onAbort);
      if (error) {
        // Also ends the relay's Unix socket, which holds one of its connection slots.
        client.destroy();
        sock?.destroy();
        reject(error);
      } else resolve(session);
    };
    let connected = false;
    // Registered before ssh2's own listener, so the preamble precedes its version line.
    sock?.once("connect", () => {
      connected = true;
      if (target.preamble) sock.write(target.preamble);
    });
    // Connected, then closed by the relay before it sent anything back.
    const dropped = () => connected && !sock.bytesRead;
    const refused = () => target.refusesAccess?.() === true;
    const problem = (error) =>
      target.relay
        ? relayConnectProblem(error, { hostRejected, handshaken, dropped, refused })
        : connectProblem(error, hostRejected);
    const onAbort = () => finish(sftpProblem("SFTP_CANCELLED"));
    // A relay that takes the connection and stays silent is a vault that does not answer.
    const timer = setTimeout(
      () =>
        finish(
          target.relay && !handshaken ? vaultUnreachable() : sftpProblem("SFTP_TIMEOUT"),
        ),
      connectMs,
    );
    signal?.addEventListener("abort", onAbort, { once: true });
    client.on("handshake", () => (handshaken = true));
    client.on("error", (error) => finish(problem(error)));
    client.on("close", () => {
      if (target.relay && (hostRejected || !handshaken))
        finish(relayConnectProblem(null, { hostRejected, handshaken, dropped, refused }));
      finish(sftpProblem(hostRejected ? "SFTP_HOST_KEY_MISMATCH" : "SFTP_UNREACHABLE"));
    });
    client.on("ready", () =>
      client.sftp((error, sftp) => {
        if (error) return finish(channelProblem(target, error));
        if (settled) return client.destroy();
        finish(null, new SftpSession(client, sftp, { signal, idleMs }));
      }),
    );
    try {
      client.connect({
        ...(target.relay ? { sock } : { host: target.host, port: target.port }),
        username: target.username,
        readyTimeout: connectMs,
        keepaliveInterval: 0,
        algorithms: { serverHostKey: hostKeyAlgorithms(pin.type) },
        hostVerifier: (key) => {
          const trusted = Buffer.isBuffer(key) && key.equals(pin.blob);
          hostRejected = !trusted;
          return trusted;
        },
        authHandler: authHandler(target.methods),
      });
    } catch {
      finish(sftpProblem("SFTP_FAILED"));
    }
  });
}
