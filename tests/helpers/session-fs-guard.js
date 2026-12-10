// Loaded with `--import` into a session-side child process in tests, so the child
// cannot read what a session must not reach. `AGENTPIER_TEST_FS_GUARD` holds
// `{ deny, allow, exact }` (absolute paths): every `fs` call and every Unix socket
// connect on a path in or below a `deny` folder fails with EACCES, unless the path is
// in or below an `allow` folder or is exactly one of `exact` (a folder's own metadata,
// as a sandbox shows it). Each refusal is also written to stderr as one line starting
// with `GUARD_MARK`, so a test sees attempts that the child's code caught.
import fs from "node:fs";
import net from "node:net";
import path from "node:path";
import { syncBuiltinESMExports } from "node:module";
import { fileURLToPath } from "node:url";

export const GUARD_MARK = "AGENTPIER-FS-GUARD refused";

const config = JSON.parse(process.env.AGENTPIER_TEST_FS_GUARD || "null");
const writeSync = fs.writeSync;
const under = (file, folder) => file === folder || file.startsWith(folder + path.sep);

function asPath(value) {
  if (typeof value === "string") return value;
  if (value instanceof URL)
    return value.protocol === "file:" ? fileURLToPath(value) : null;
  if (Buffer.isBuffer(value)) return value.toString();
  return null;
}

function refusedPath(value) {
  const file = asPath(value);
  if (file === null) return null;
  const absolute = path.resolve(file);
  if (!config.deny.some((folder) => under(absolute, folder))) return null;
  if (config.allow.some((folder) => under(absolute, folder))) return null;
  if (config.exact.includes(absolute)) return null;
  return absolute;
}

function check(name, values) {
  for (const value of values) {
    const refused = refusedPath(value);
    if (refused === null) continue;
    writeSync(2, `${GUARD_MARK} ${name} ${refused}\n`);
    throw Object.assign(new Error(`EACCES: guarded path, ${name}`), {
      code: "EACCES",
      errno: -13,
    });
  }
}

// Functions whose second argument is a path as well.
const twoPaths = new Set(["rename", "copyFile", "link", "symlink", "cp"]);
const skipped = new Set(["length", "name", "prototype"]);

function wrapped(name, original) {
  const base = name.replace(/Sync$/, "");
  const wrapper = function (...args) {
    check(name, twoPaths.has(base) ? args.slice(0, 2) : args.slice(0, 1));
    return original.apply(this, args);
  };
  for (const [key, descriptor] of Object.entries(
    Object.getOwnPropertyDescriptors(original),
  ))
    if (!skipped.has(key)) Object.defineProperty(wrapper, key, descriptor);
  return wrapper;
}

function guardAll(target) {
  for (const name of Object.keys(target)) {
    const value = target[name];
    // Classes (Stats, ReadStream, ...) and the promises namespace stay as they are.
    if (typeof value !== "function" || /^[A-Z]/.test(name)) continue;
    const guarded = wrapped(name, value);
    if (typeof value.native === "function")
      guarded.native = wrapped(`${name}.native`, value.native);
    target[name] = guarded;
  }
}

if (config) {
  guardAll(fs);
  guardAll(fs.promises);
  const connect = net.Socket.prototype.connect;
  net.Socket.prototype.connect = function (...args) {
    const [first] = args;
    const target = Array.isArray(first) ? first[0] : first;
    const socketPath = typeof target === "object" && target ? target.path : target;
    if (typeof socketPath === "string") check("connect", [socketPath]);
    return connect.apply(this, args);
  };
  syncBuiltinESMExports();
}
