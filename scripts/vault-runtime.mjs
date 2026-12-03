// The vault's own copy of the code it runs as root: the Node binary, the files and
// modules of vault/manifest.json. The copy is built beside the target and renamed into
// place, so a running service never loads a half-installed runtime.
import { randomBytes } from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { findUntrustedComponent } from "../vault/main.mjs";

const compiledDirectories = new Set(["build", "prebuilds"]);
const systemPrefixes = ["/usr/lib/", "/System/Library/"];

function unsafe(message) {
  return Object.assign(new Error(message), { code: "VAULT_RUNTIME_UNSAFE" });
}

function copyTree(fsImpl, source, destination) {
  fsImpl.mkdirSync(destination, { recursive: true });
  for (const entry of fsImpl.readdirSync(source, { withFileTypes: true })) {
    const from = path.join(source, entry.name);
    const to = path.join(destination, entry.name);
    // Symlinks are skipped so a package cannot pull in files from outside itself.
    if (entry.isSymbolicLink()) continue;
    if (entry.isDirectory()) {
      if (!compiledDirectories.has(entry.name)) copyTree(fsImpl, from, to);
    } else if (entry.isFile() && !entry.name.endsWith(".node")) {
      copyFile(fsImpl, from, to, 0o644);
    }
  }
}

function copyFile(fsImpl, from, to, mode) {
  fsImpl.mkdirSync(path.dirname(to), { recursive: true, mode: 0o755 });
  fsImpl.copyFileSync(from, to);
  fsImpl.chmodSync(to, mode);
}

// Directories made on the way get the umask's mode; set the layout explicitly. When
// running as root every entry also becomes root-owned.
function finalizeTree(fsImpl, directory, owner) {
  fsImpl.chmodSync(directory, 0o755);
  if (owner) fsImpl.chownSync(directory, 0, 0);
  for (const entry of fsImpl.readdirSync(directory, { withFileTypes: true })) {
    const full = path.join(directory, entry.name);
    if (entry.isDirectory()) finalizeTree(fsImpl, full, owner);
    else if (owner) fsImpl.chownSync(full, 0, 0);
  }
}

// `verify(staging)` runs on the finished copy before it replaces the installed one; a
// copy it refuses is removed and the installed runtime stays.
export function copyRuntime({
  projectDir,
  target,
  node = process.execPath,
  fsImpl = fs,
  verify = () => {},
}) {
  const manifest = JSON.parse(
    fsImpl.readFileSync(path.join(projectDir, "vault/manifest.json"), "utf8"),
  );
  const suffix = randomBytes(6).toString("hex");
  const staging = `${target}.new-${suffix}`;
  const previous = `${target}.old-${suffix}`;
  fsImpl.mkdirSync(path.dirname(target), { recursive: true, mode: 0o755 });
  try {
    fsImpl.mkdirSync(staging, { mode: 0o755 });
    copyFile(fsImpl, node, path.join(staging, "bin/node"), 0o755);
    // The daemon reads its manifest at start; it does not list itself.
    for (const file of new Set(["vault/manifest.json", ...manifest.files]))
      copyFile(fsImpl, path.join(projectDir, file), path.join(staging, file), 0o644);
    for (const name of manifest.modules)
      copyTree(
        fsImpl,
        path.join(projectDir, "node_modules", name),
        path.join(staging, "node_modules", name),
      );
    finalizeTree(fsImpl, staging, process.getuid?.() === 0);
    verify(staging);
  } catch (error) {
    fsImpl.rmSync(staging, { recursive: true, force: true });
    throw error;
  }
  let movedAside = false;
  try {
    if (fsImpl.existsSync(target)) {
      fsImpl.renameSync(target, previous);
      movedAside = true;
    }
    fsImpl.renameSync(staging, target);
  } catch (error) {
    if (movedAside && !fsImpl.existsSync(target)) fsImpl.renameSync(previous, target);
    fsImpl.rmSync(staging, { recursive: true, force: true });
    throw error;
  }
  if (movedAside) fsImpl.rmSync(previous, { recursive: true, force: true });
  return {
    node: path.join(target, "bin/node"),
    main: path.join(target, "vault/main.mjs"),
  };
}

const maxLinkHops = 40;
const isLink = (info) => (info.mode & 0o170000) === 0o120000;

// Follows the path one component at a time. A symlink's own mode bits do not matter;
// what matters is who can replace it, so the directory holding each link must be
// trusted, and so must the final real file and its directories. Returns the first
// untrusted path or null; a missing component throws ENOENT.
function findUntrustedPath(file, { stat, readlink }) {
  const pending = path.resolve(file).split("/").filter(Boolean);
  let current = "/";
  let hops = 0;
  while (pending.length > 0) {
    const name = pending.shift();
    if (name === ".") continue;
    if (name === "..") {
      current = path.dirname(current);
      continue;
    }
    const next = path.join(current, name);
    if (!isLink(stat(next))) {
      current = next;
      continue;
    }
    if (++hops > maxLinkHops) return next;
    const holder = findUntrustedComponent(current, { stat });
    if (holder) return holder;
    const target = readlink(next);
    if (path.isAbsolute(target)) current = "/";
    pending.unshift(...target.split("/").filter(Boolean));
  }
  return findUntrustedComponent(current, { stat });
}

function libraryPaths(output, platform, hint) {
  const paths = [];
  for (const line of String(output).split("\n")) {
    if (platform === "darwin") {
      const match = /^\s+(\S.*?) \(compatibility version/.exec(line);
      if (!match) continue;
      if (!path.isAbsolute(match[1]))
        throw unsafe(
          `The Node.js runtime loads ${match[1]}, which is not an absolute path. ${hint}`,
        );
      paths.push(match[1]);
    } else {
      if (/not found/.test(line))
        throw unsafe(
          `The Node.js runtime needs a library that is missing: ${line.trim()}. ${hint}`,
        );
      if (/linux-vdso|not a dynamic executable|statically linked/.test(line)) continue;
      const match = /(?:=>\s*|^\s*)(\/\S+)\s+\(0x[0-9a-f]+\)/i.exec(line);
      if (match) paths.push(match[1]);
    }
  }
  return paths;
}

export function verifyRuntime({
  target,
  node,
  run,
  platform = process.platform,
  stat = fs.lstatSync,
  readlink = fs.readlinkSync,
  getuid = () => process.getuid?.(),
}) {
  const hint =
    "The vault needs an official Node.js build that links only system libraries.";
  const check = (file, what) => {
    let bad;
    if (file.split("/").includes("..")) bad = file;
    else {
      const clean = path.normalize(file);
      try {
        bad = findUntrustedPath(clean, { stat, readlink });
      } catch (error) {
        if (error.code !== "ENOENT")
          throw unsafe(`${what} ${file} cannot be checked (${error.code}). ${hint}`);
        // macOS system libraries live in the dyld shared cache and are not files.
        if (platform === "darwin" && systemPrefixes.some((p) => clean.startsWith(p)))
          return;
        throw unsafe(`${what} ${file} does not exist. ${hint}`);
      }
    }
    if (bad)
      throw unsafe(
        `${what} ${file} is not trustworthy: ${bad} is not root-owned, is writable by others or is a symlink loop. ${hint}`,
      );
  };
  const command = platform === "darwin" ? ["otool", ["-L", node]] : ["ldd", [node]];
  for (const library of libraryPaths(run(command[0], command[1]), platform, hint))
    check(library, "The Node.js runtime loads the library");
  if (getuid() === 0) {
    check(path.join(target, "bin/node"), "The copied runtime file");
    check(path.join(target, "vault/main.mjs"), "The copied runtime file");
  }
}
