// Entry point of the vault daemon: binds one socket per enrolled instance, drops root
// privileges and only then serves. Imports of code that touches keys happen after the
// safety check, so nothing loads from a path an unprivileged user can write.
import { execFileSync } from "node:child_process";
import fs from "node:fs";
import { createRequire } from "node:module";
import net from "node:net";
import path from "node:path";
import { fileURLToPath } from "node:url";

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
export function findUntrustedComponent(file, stat = fs.lstatSync) {
  let current = path.resolve(file);
  for (;;) {
    const info = stat(current);
    if (info.uid !== 0 || (info.mode & 0o022) !== 0) return current;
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

function validInstances(entries, runDir) {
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
    if (problem) log(`skipping instance ${index}: invalid ${problem}`);
    else {
      seen.add(socket);
      instances.push({ uid: entry.uid, instanceId: entry.instanceId, socket });
    }
  });
  return instances;
}

function chownTree(target, uid, gid) {
  fs.lchownSync(target, uid, gid);
  if (!fs.lstatSync(target).isDirectory()) return;
  for (const name of fs.readdirSync(target)) chownTree(path.join(target, name), uid, gid);
}

function lookupUser(name) {
  const id = (flag) => Number(execFileSync("/usr/bin/id", [flag, name]).toString());
  try {
    return { uid: id("-u"), gid: id("-g") };
  } catch {
    return fail(`unknown user ${name}`);
  }
}

function trustedCodePaths() {
  const require = createRequire(import.meta.url);
  const manifest = JSON.parse(
    fs.readFileSync(path.join(path.dirname(here), "manifest.json")),
  );
  const files = manifest.files.map((file) => path.join(codeRoot, file));
  files.push(path.join(path.dirname(here), "manifest.json"));
  for (const name of manifest.modules)
    files.push(require.resolve(`${name}/package.json`));
  return [...files, process.execPath].map((file) => fs.realpathSync(file));
}

function refuseUntrustedCode() {
  for (const file of trustedCodePaths()) {
    const bad = findUntrustedComponent(file);
    if (bad)
      fail(`refusing to run: ${bad} (above ${file}) is writable by a non-root user`);
  }
}

function listen(server, socket) {
  return new Promise((resolve, reject) => {
    server.once("error", reject);
    server.listen(socket, () => {
      server.off("error", reject);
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
  const instances = validInstances(readEnrollment(options.enrollment), runDir);

  process.umask(0o077);
  fs.mkdirSync(runDir, { recursive: true, mode: 0o755 });
  if (options.drop) fs.chmodSync(runDir, 0o755);
  fs.mkdirSync(state, { recursive: true, mode: 0o700 });
  const auditFile = path.join(state, "audit.log");
  fs.closeSync(fs.openSync(auditFile, "a", 0o644));
  fs.chmodSync(auditFile, 0o644);
  for (const instance of instances) {
    instance.keyRoot = path.join(state, String(instance.uid), instance.instanceId);
    fs.mkdirSync(instance.keyRoot, { recursive: true, mode: 0o700 });
  }
  if (options.drop) chownTree(state, target.uid, target.gid);

  const bound = [];
  function cleanup() {
    for (const { server, socket } of bound) {
      server.close();
      fs.rmSync(socket, { force: true });
    }
  }
  for (const instance of instances) {
    removeStaleSocket(instance.socket);
    const server = net.createServer();
    const waiting = [];
    // Connections that arrive before the drop wait untouched until serving starts.
    server.on("connection", (client) => {
      client.pause();
      waiting.push(client);
    });
    try {
      await listen(server, instance.socket);
    } catch (error) {
      log(`cannot bind the socket of instance ${instance.instanceId}: ${error.code}`);
      continue;
    }
    bound.push({ ...instance, server, waiting });
    fs.chmodSync(instance.socket, 0o600);
    if (options.drop) fs.chownSync(instance.socket, instance.uid, -1);
  }

  if (options.drop && !dropPrivileges(target)) {
    cleanup();
    fail("could not drop privileges; not serving");
  }

  const { serveVault } = await import("./agent-server.mjs");
  const { KeyFiles } = await import("./key-files.mjs");
  for (const instance of bound) {
    instance.server.removeAllListeners("connection");
    serveVault({
      server: instance.server,
      keyFiles: new KeyFiles({ root: instance.keyRoot }),
      auditFile,
      uid: instance.uid,
      instanceId: instance.instanceId,
      log,
    });
    for (const client of instance.waiting) {
      instance.server.emit("connection", client);
      client.resume();
    }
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
  main().catch((error) => fail(`fatal: ${error.code ?? "error"}`));
}
