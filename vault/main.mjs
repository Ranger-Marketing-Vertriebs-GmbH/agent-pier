// Entry point of the vault daemon: binds the agent socket and the SFTP relay, HTTP
// forwarder and mail relay sockets of each enrolled instance, drops root privileges, then
// serves. Imports of code that touches keys happen after the safety check, so nothing
// loads from a path an unprivileged user can write.
import { execFile, execFileSync } from "node:child_process";
import fs from "node:fs";
import { createRequire } from "node:module";
import net from "node:net";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";

const here = fileURLToPath(import.meta.url);
const codeRoot = path.resolve(path.dirname(here), "..");

function log(text) {
  process.stderr.write(`vault: ${text}\n`);
}

function fail(text) {
  log(text);
  process.exit(1);
}

// Returns the first component of the path (from the file up to /) that is not owned by
// root or is writable by group or others, or null. `stat` is injectable for tests.
// `trustedGroups` lists gids whose group-write bit is acceptable on ancestors (never on
// the path itself); world-writable is always refused.
export function findUntrustedComponent(
  file,
  { stat = fs.lstatSync, trustedGroups = [] } = {},
) {
  const start = path.resolve(file);
  let current = start;
  for (;;) {
    const info = stat(current);
    const groupOk = current !== start && trustedGroups.includes(info.gid);
    const writable = info.mode & (groupOk ? 0o002 : 0o022);
    if (info.uid !== 0 || writable !== 0) return current;
    const parent = path.dirname(current);
    if (parent === current) return null;
    current = parent;
  }
}

function parseArguments(argv) {
  const options = { drop: true, user: undefined };
  const names = new Map([
    ["--enrollment", "enrollment"],
    ["--state", "state"],
    ["--run-dir", "runDir"],
    ["--user", "user"],
  ]);
  for (let index = 0; index < argv.length; index++) {
    const argument = argv[index];
    if (argument === "--no-drop") options.drop = false;
    else if (names.has(argument) && argv[index + 1] !== undefined)
      options[names.get(argument)] = argv[++index];
    else fail(`unknown or incomplete argument ${argument}`);
  }
  for (const required of ["enrollment", "state", "runDir"])
    if (!options[required])
      fail(`missing --${required === "runDir" ? "run-dir" : required}`);
  return options;
}

function readEnrollment(file) {
  let data;
  try {
    data = JSON.parse(fs.readFileSync(file, "utf8"));
  } catch {
    return fail(`cannot read the enrollment file ${file}`);
  }
  if (!data || data.version !== 1 || !Array.isArray(data.instances))
    return fail(`the enrollment file ${file} is malformed`);
  return data.instances;
}

// An extra socket of the instance (relay, forwarder, mail relay): null with one log line
// when its path is too long or already taken.
function extraSocket(socket, seen, instanceId, what) {
  if (!socket) {
    log(`instance ${instanceId}: no ${what}, the socket path is too long`);
    return null;
  }
  if (seen.has(socket)) {
    log(`instance ${instanceId}: no ${what}, its socket path is taken`);
    return null;
  }
  seen.add(socket);
  return socket;
}

function validInstances(entries, runDir, relayFor, forwarderFor, mailFor) {
  const seen = new Set();
  const instances = [];
  entries.forEach((entry, index) => {
    const socket = typeof entry?.socket === "string" ? path.resolve(entry.socket) : "";
    const problem = !(Number.isInteger(entry?.uid) && entry.uid >= 0)
      ? "uid"
      : typeof entry.instanceId !== "string" ||
          !/^[A-Za-z0-9._-]+$/.test(entry.instanceId)
        ? "instanceId"
        : entry.instanceId.startsWith(".")
          ? "instanceId"
          : !socket || path.dirname(socket) !== runDir
            ? "socket outside the run directory"
            : seen.has(socket)
              ? "duplicate socket"
              : null;
    if (problem) {
      log(`skipping instance ${index}: invalid ${problem}`);
      return;
    }
    seen.add(socket);
    const { uid, instanceId } = entry;
    const relaySocket = extraSocket(relayFor(socket), seen, instanceId, "relay");
    const httpSocket = extraSocket(forwarderFor(socket), seen, instanceId, "forwarder");
    const mailSocket = extraSocket(mailFor(socket), seen, instanceId, "mail relay");
    instances.push({ uid, instanceId, socket, relaySocket, httpSocket, mailSocket });
  });
  return instances;
}

// The relay's own SSH host key, made once by ssh-keygen in a 0700 folder and kept across
// restarts. A missing file is made; a readable but unparsable one is replaced (logged);
// any other read error throws and deletes nothing, so a transient failure never changes
// the identity the sessions pinned. A new key is written beside the final name and
// renamed, so a crash never leaves a partial key there. The file never ends in ".key",
// so the key folder's listing and the export never take it for a user key. `keygen`,
// `timeoutMs` and `onGenerate` are for tests.
export async function ensureRelayHostKey(
  folder,
  {
    label = folder,
    keygen = "/usr/bin/ssh-keygen",
    timeoutMs = 10_000,
    onGenerate = () => {},
  } = {},
) {
  const { default: ssh2 } = await import("ssh2");
  ensureRealDirectory(folder, 0o700);
  fs.chmodSync(folder, 0o700);
  const file = path.join(folder, "host_ed25519");
  const fresh = `${file}.new`;
  const parse = (text) => {
    try {
      const key = ssh2.utils.parseKey(text);
      if (!key || key instanceof Error || Array.isArray(key) || !key.isPrivateKey())
        return null;
      const blob = key.getPublicSSH().toString("base64");
      return { privateText: text, publicLine: `${key.type} ${blob}` };
    } catch {
      return null;
    }
  };
  let text = null;
  try {
    text = fs.readFileSync(file, "utf8");
  } catch (error) {
    if (error.code !== "ENOENT") throw error;
  }
  if (text !== null) {
    const found = parse(text);
    if (found) return found;
    log(`${label}: the relay host key was unparsable; replaced`);
  }
  const clear = () => {
    for (const name of [fresh, `${fresh}.pub`]) fs.rmSync(name, { force: true });
  };
  clear();
  try {
    onGenerate(fresh);
    await promisify(execFile)(keygen, ["-q", "-t", "ed25519", "-N", "", "-f", fresh], {
      timeout: timeoutMs,
    });
    const made = parse(fs.readFileSync(fresh, "utf8"));
    if (!made) throw new Error("the relay host key is unusable");
    fs.renameSync(fresh, file);
    fs.rmSync(`${file}.pub`, { force: true });
    if (fs.existsSync(`${fresh}.pub`)) fs.renameSync(`${fresh}.pub`, `${file}.pub`);
    return made;
  } finally {
    clear();
  }
}

// Closes the given servers (agent, relay, forwarder and mail sockets), destroys the
// connections they still hold and removes their socket files. After the privilege drop
// the vault user cannot unlink in the root-owned run directory; the next start removes
// stale sockets.
export function closeAndRemove(entries, remove = fs.unlinkSync) {
  for (const { server, socket, waiting } of entries) {
    for (const client of waiting?.splice(0) ?? []) client.destroy();
    try {
      server.close();
    } catch {
      // Already closed.
    }
    try {
      remove(socket);
    } catch {
      // Best effort.
    }
  }
}

// Makes sure dir is a real directory (never a symlink); creates it when missing.
function ensureRealDirectory(dir, mode) {
  try {
    fs.mkdirSync(dir, { mode });
  } catch (error) {
    if (error.code !== "EEXIST") throw error;
  }
  if (!fs.lstatSync(dir).isDirectory()) throw new Error("not a directory");
}

// Root only touches the state folder itself; everything below it is created by the vault
// user after the drop, so nothing planted there can redirect a root-owned operation.
// 0711: anyone may pass through to the audit log (0644), nobody else may list the
// folder; the per-uid and key folders below are 0700.
function prepareStateRoot(state, owner) {
  fs.mkdirSync(path.dirname(state), { recursive: true });
  ensureRealDirectory(state, 0o711);
  if (owner) fs.lchownSync(state, owner.uid, owner.gid);
  fs.chmodSync(state, 0o711);
}

function openAuditLog(file) {
  const flags = fs.constants.O_WRONLY | fs.constants.O_APPEND | fs.constants.O_CREAT;
  const descriptor = fs.openSync(file, flags | fs.constants.O_NOFOLLOW, 0o644);
  try {
    fs.fchmodSync(descriptor, 0o644);
  } finally {
    fs.closeSync(descriptor);
  }
}

function lookupUser(name) {
  const id = (flag) => Number(execFileSync("/usr/bin/id", [flag, name]).toString());
  try {
    return { uid: id("-u"), gid: id("-g") };
  } catch {
    return fail(`unknown user ${name}`);
  }
}

function trustedCodePaths(root, execPath) {
  const manifestFile = path.join(root, "vault/manifest.json");
  const require = createRequire(path.join(root, "vault/main.mjs"));
  const manifest = JSON.parse(fs.readFileSync(manifestFile));
  const files = manifest.files.map((file) => path.join(root, file));
  files.push(manifestFile);
  for (const name of manifest.modules)
    files.push(require.resolve(`${name}/package.json`));
  return [...files, execPath].map((file) => fs.realpathSync(file));
}

/**
 * The root-only start-up check of the code the daemon runs: every file of the manifest,
 * the manifest itself, its modules and the Node binary must sit in root-owned paths no
 * one else can write. Returns `{ bad, file }` for the first offender or null; a missing
 * file throws (ENOENT). `root`, `execPath` and `stat` are for tests on a copied tree.
 */
export function findUntrustedCode({
  root = codeRoot,
  execPath = process.execPath,
  stat = fs.lstatSync,
} = {}) {
  for (const file of trustedCodePaths(root, execPath)) {
    const bad = findUntrustedComponent(file, { stat });
    if (bad) return { bad, file };
  }
  return null;
}

function refuseUntrustedCode() {
  const found = findUntrustedCode();
  if (found)
    fail(
      `refusing to run: ${found.bad} (above ${found.file}) is writable by a non-root user`,
    );
}

// Once bound, a server keeps an `error` listener for good: a failed accept must not end
// the daemon. serveVault installs its own when serving starts; the relay keeps this one.
function listen(server, socket) {
  return new Promise((resolve, reject) => {
    server.once("error", reject);
    server.listen(socket, () => {
      server.off("error", reject);
      server.on("error", (error) => log(`socket error: ${error?.code ?? "unknown"}`));
      resolve();
    });
  });
}

function removeStaleSocket(socket) {
  try {
    if (fs.lstatSync(socket).isSocket()) fs.unlinkSync(socket);
  } catch {
    // Nothing to remove.
  }
}

// Hands the connections that waited for the drop to the server's new listener, up to
// the limit serving set; those beyond it are closed, as the limit would have refused
// them had it been set when they arrived.
export function release(server, waiting) {
  const limit = server.maxConnections ?? waiting.length;
  for (const client of waiting.splice(limit)) client.destroy();
  for (const client of waiting.splice(0)) {
    server.emit("connection", client);
    client.resume();
  }
}

// Serves the instance's relay with its host key and password records; returns the host
// key, or null after closing the relay socket when the relay cannot be served.
async function serveRelayOf(instance, passwords, auditFile, serveRelay) {
  const { relay, instanceId, uid } = instance;
  try {
    if (!passwords) throw new Error("no password records");
    const hostKey = await ensureRelayHostKey(path.join(instance.keyRoot, "relay"), {
      label: `instance ${instanceId}`,
    });
    // The relay server keeps the permanent error listener bound in listen().
    relay.server.off("connection", relay.hold);
    serveRelay({
      server: relay.server,
      hostKey: hostKey.privateText,
      passwords,
      auditFile,
      uid,
      instanceId,
      log,
    });
    release(relay.server, relay.waiting);
    return hostKey;
  } catch (error) {
    // The code only (EACCES, ETIMEDOUT, a signal, …): a message could carry a path.
    const cause = error?.code ?? error?.signal ?? "unknown";
    log(`cannot serve the relay of instance ${instanceId}: ${cause}`);
    closeAndRemove([relay]);
    instance.relay = null;
    return null;
  }
}

// Serves the instance's forwarder with its token records; returns them, or null after
// closing the forwarder socket when the token folder cannot be used.
function serveForwarderOf(instance, auditFile, { TokenFiles, serveForwarder }) {
  const { forwarder, instanceId, uid } = instance;
  try {
    const tokens = new TokenFiles({ root: path.join(instance.keyRoot, "tokens") });
    // serveForwarder installs its own permanent error listener.
    forwarder.server.removeAllListeners("error");
    forwarder.server.off("connection", forwarder.hold);
    serveForwarder({ server: forwarder.server, tokens, auditFile, uid, instanceId, log });
    release(forwarder.server, forwarder.waiting);
    return tokens;
  } catch {
    log(`instance ${instanceId}: no forwarder, the token folder cannot be used`);
    closeAndRemove([forwarder]);
    instance.forwarder = null;
    return null;
  }
}

function dropPrivileges({ uid, gid }) {
  try {
    process.setgroups([]);
    process.setgid(gid);
    process.setuid(uid);
  } catch {
    return false;
  }
  if (process.getuid() === 0 || process.geteuid() === 0) return false;
  try {
    process.setuid(0);
    return false;
  } catch {
    return true;
  }
}

async function main() {
  const options = parseArguments(process.argv.slice(2));
  const root = process.getuid() === 0;
  if (!options.drop && root) fail("--no-drop is refused when running as root");
  if (options.drop && !root)
    fail("must run as root to drop privileges (or pass --no-drop)");
  if (options.drop) refuseUntrustedCode();

  const runDir = path.resolve(options.runDir);
  const state = path.resolve(options.state);
  const target = options.drop
    ? lookupUser(
        options.user ??
          (process.platform === "darwin" ? "_agentpier-vault" : "agentpier-vault"),
      )
    : null;
  // Loaded only after the code check, like everything else outside node's builtins.
  const { relaySocketFor } = await import("../server/features/ssh/vault-relay-wire.js");
  const { forwarderSocketFor } =
    await import("../server/features/ssh/vault-token-wire.js");
  const { mailSocketFor } = await import("../server/features/ssh/vault-mail-wire.js");
  const instances = validInstances(
    readEnrollment(options.enrollment),
    runDir,
    relaySocketFor,
    forwarderSocketFor,
    mailSocketFor,
  );

  process.umask(0o077);
  fs.mkdirSync(runDir, { recursive: true, mode: 0o755 });
  if (options.drop) {
    // A run directory the vault user or anyone else controls could swap a socket for a
    // symlink before root changes its owner.
    fs.lchownSync(runDir, 0, 0);
    fs.chmodSync(runDir, 0o755);
    const bad = findUntrustedComponent(fs.realpathSync(runDir), {
      // /private/var/run is root:daemon 0775 on macOS; the daemon group has no members.
      trustedGroups: [0, 1],
    });
    if (bad) fail(`refusing to run: ${bad} (above the run directory) is not root-only`);
  }
  try {
    prepareStateRoot(state, target);
  } catch {
    fail(`cannot use the state directory ${state}`);
  }

  const bound = [];
  // Every bound socket of an instance: its agent socket and its relay, forwarder and
  // mail sockets, if any.
  const socketsOf = (instance) => [
    instance,
    ...[instance.relay, instance.forwarder, instance.mail].filter(Boolean),
  ];
  const cleanup = () => closeAndRemove(bound.flatMap(socketsOf));
  // Binds `socket` for the instance's user, 0600. Connections that arrive before the
  // drop wait untouched until serving starts. Null, after logging `<failure>: <code>`,
  // when it cannot be bound or given to the user; only a socket bound here is removed.
  async function bind(socket, uid, failure) {
    if (!socket) return null;
    removeStaleSocket(socket);
    const server = net.createServer();
    const waiting = [];
    const hold = (client) => {
      client.pause();
      // A waiting connection must not take the daemon down with an unhandled error.
      client.on("error", () => client.destroy());
      waiting.push(client);
    };
    server.on("connection", hold);
    let listening = false;
    try {
      await listen(server, socket);
      listening = true;
      fs.chmodSync(socket, 0o600);
      if (options.drop) fs.chownSync(socket, uid, -1);
      return { server, socket, waiting, hold };
    } catch (error) {
      log(`${failure}: ${error.code ?? "unknown"}`);
      if (listening) closeAndRemove([{ server, socket, waiting }]);
      return null;
    }
  }
  for (const instance of instances) {
    const { uid, instanceId } = instance;
    const id = `instance ${instanceId}`;
    const agent = await bind(instance.socket, uid, `cannot bind the socket of ${id}`);
    if (!agent) continue;
    const relay = await bind(
      instance.relaySocket,
      uid,
      `cannot bind the relay socket of ${id}`,
    );
    const forwarder = await bind(
      instance.httpSocket,
      uid,
      `${id}: no forwarder, cannot bind its socket`,
    );
    const mail = await bind(
      instance.mailSocket,
      uid,
      `${id}: no mail relay, cannot bind its socket`,
    );
    bound.push({ ...instance, ...agent, relay, forwarder, mail });
  }

  if (options.drop && !dropPrivileges(target)) {
    cleanup();
    fail("could not drop privileges; not serving");
  }

  // Running as the vault user from here on: the audit log and key folders are created
  // without ever following a link planted below the state directory.
  const auditFile = path.join(state, "audit.log");
  try {
    openAuditLog(auditFile);
  } catch {
    cleanup();
    fail(`cannot use the audit log ${auditFile}`);
  }
  const { serveVault } = await import("./agent-server.mjs");
  const { KeyFiles } = await import("./key-files.mjs");
  const { PasswordFiles } = await import("./password-files.mjs");
  const { serveRelay } = await import("./relay.mjs");
  const { TokenFiles } = await import("./token-files.mjs");
  const { serveForwarder } = await import("./forwarder.mjs");
  const { serveMailOf } = await import("./mail-relay.mjs");
  for (const instance of [...bound]) {
    try {
      instance.keyRoot = path.join(state, String(instance.uid), instance.instanceId);
      // Explicit modes: an existing folder keeps whatever it had otherwise.
      for (const folder of [path.dirname(instance.keyRoot), instance.keyRoot]) {
        ensureRealDirectory(folder, 0o700);
        fs.chmodSync(folder, 0o700);
      }
    } catch {
      log(`cannot use the key folder of instance ${instance.instanceId}`);
      closeAndRemove(socketsOf(instance));
      bound.splice(bound.indexOf(instance), 1);
      continue;
    }
    // Passwords, the relays and the forwarder are extras of an instance: when they cannot
    // be set up, its keys are still served.
    let passwords = null;
    try {
      passwords = new PasswordFiles({ root: path.join(instance.keyRoot, "passwords") });
    } catch {
      log(`cannot use the password folder of instance ${instance.instanceId}`);
    }
    const hostKey = instance.relay
      ? await serveRelayOf(instance, passwords, auditFile, serveRelay)
      : null;
    const tokens = instance.forwarder
      ? serveForwarderOf(instance, auditFile, { TokenFiles, serveForwarder })
      : null;
    const mail = instance.mail
      ? serveMailOf(instance, auditFile, { log, closeAndRemove, release })
      : null;
    instance.server.removeAllListeners("connection");
    instance.server.removeAllListeners("error");
    serveVault({
      server: instance.server,
      keyFiles: new KeyFiles({ root: instance.keyRoot }),
      auditFile,
      uid: instance.uid,
      instanceId: instance.instanceId,
      log,
      passwords,
      relay: instance.relay
        ? { socket: instance.relay.socket, hostKey: hostKey.publicLine }
        : null,
      tokens,
      forwarder: instance.forwarder ? { socket: instance.forwarder.socket } : null,
      mail,
      mailRelay: instance.mail ? { socket: instance.mail.socket } : null,
    });
    release(instance.server, instance.waiting);
  }

  function stop() {
    cleanup();
    process.exit(0);
  }
  process.on("SIGTERM", stop);
  process.on("SIGINT", stop);
  // The enrollment file is read once: after the drop new sockets cannot be bound, so a
  // reload is a restart by the service manager.
  process.on("SIGHUP", stop);
  // Keeps an idle daemon without instances alive.
  setInterval(() => {}, 1 << 30);
  log(`serving ${bound.length} instance(s)`);
}

if (process.argv[1] && fs.realpathSync(process.argv[1]) === fs.realpathSync(here)) {
  // Start-up errors concern files and sockets, never key material: naming the call and
  // the path tells the administrator what is missing.
  main().catch((error) =>
    fail(
      `fatal: ${[error.code ?? "error", error.syscall, error.path].filter(Boolean).join(" ")}`,
    ),
  );
}
