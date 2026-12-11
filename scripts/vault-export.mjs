// The way back out of the SSH key vault (scripts/vault.mjs): `export` writes one
// instance's keys back to its data directory as identity files and unenrolls it;
// `remove` takes the whole vault off a machine once no instance is enrolled.
import fs from "node:fs";
import path from "node:path";
import { readJSON } from "../server/lib/storage.js";
import { keyIdPattern } from "../server/features/ssh/ssh-agent-shared.js";
import { SshCatalog } from "../server/features/ssh/ssh-catalog.js";
import { nameOf, parsePrivate } from "../vault/key-files.mjs";
import { relaySocketFor } from "../server/features/ssh/vault-relay-wire.js";
import { forwarderSocketFor } from "../server/features/ssh/vault-token-wire.js";
import { mailSocketFor } from "../server/features/ssh/vault-mail-wire.js";
import { accessKeyFolder } from "../server/features/ssh/vault-access-key.js";
import {
  mailAccountRows,
  mailLines,
  readVaultMail,
  writeVaultMail,
} from "./vault-export-mail.mjs";
import {
  passwordLines,
  readVaultPasswords,
  writeVaultPasswords,
} from "./vault-export-passwords.mjs";
import { readVaultTokens, tokenLines, writeVaultTokens } from "./vault-export-tokens.mjs";
import {
  loadEnrollment,
  makeDirectory,
  realOrLiteral,
  shellCommand,
  syncDirectory,
  systemAccount,
  writeEnrollment,
} from "./vault-setup.mjs";
import { serviceUnit, startService, stopService, vaultLabel } from "./vault-service.mjs";

const maxKeyBytes = 65536;
const { O_CREAT, O_EXCL, O_NOFOLLOW, O_RDONLY, O_WRONLY } = fs.constants;

const publicPart = (line) =>
  String(line ?? "")
    .trim()
    .split(/\s+/)
    .slice(0, 2)
    .join(" ");

function readPlainFile(fsImpl, file) {
  const descriptor = fsImpl.openSync(file, O_RDONLY | O_NOFOLLOW);
  try {
    const stat = fsImpl.fstatSync(descriptor);
    if (!stat.isFile() || stat.size > maxKeyBytes)
      throw new Error(`${file} is not a regular key file.`);
    return fsImpl.readFileSync(descriptor, "utf8");
  } finally {
    fsImpl.closeSync(descriptor);
  }
}

// The key folder belongs to the vault user: no link on the way is followed, so root
// reads nothing but files in that folder. A file that is not a usable key stops the
// export, because the folder is deleted afterwards.
function readVaultKeys(fsImpl, stateDir, keyFolder) {
  for (const directory of [stateDir, path.dirname(keyFolder), keyFolder]) {
    let stat;
    try {
      stat = fsImpl.lstatSync(directory);
    } catch (error) {
      if (error.code === "ENOENT") return [];
      throw error;
    }
    if (!stat.isDirectory())
      throw new Error(`${directory} is not a directory; no key is read through it.`);
  }
  const keys = [];
  for (const name of fsImpl.readdirSync(keyFolder).sort()) {
    if (!name.endsWith(".key")) continue;
    const file = path.join(keyFolder, name);
    let parsed;
    let text;
    try {
      text = readPlainFile(fsImpl, file);
      parsed = parsePrivate(text);
    } catch {
      throw new Error(`${file} is not a usable SSH private key.`);
    }
    keys.push({ name: nameOf(parsed.blob), text, publicKey: parsed.publicKey });
  }
  return keys;
}

// The catalog, read as the server reads it (no write, no migration): its key rows and
// its SFTP access rows (whose current password revisions the export writes).
function catalogRows(dataDir) {
  const catalog = new SshCatalog({ dataDir });
  if (fs.existsSync(catalog.file)) {
    const { keys, sftpHosts } = catalog.read();
    return { keys, sftpHosts };
  }
  return { keys: readJSON(path.join(catalog.root, "keys.json"), []), sftpHosts: [] };
}

function sameText(fsImpl, file, text) {
  try {
    return readPlainFile(fsImpl, file) === text;
  } catch {
    return false;
  }
}

// Never through a link at the target or its folder. A file with the same key text is
// left; a different one (another key a row still pointed at) is renamed aside, never
// deleted.
function writeKeyFile(fsImpl, file, text, owner) {
  const directory = path.dirname(file);
  makeDirectory(fsImpl, directory);
  if (!fsImpl.lstatSync(directory).isDirectory())
    throw new Error(`${directory} is a symlink or not a directory`);
  fsImpl.lchownSync(directory, owner.uid, owner.gid);
  fsImpl.chmodSync(directory, 0o700);
  let existing = null;
  try {
    existing = fsImpl.lstatSync(file);
  } catch (error) {
    if (error.code !== "ENOENT") throw error;
  }
  if (existing?.isSymbolicLink()) throw new Error(`${file} is a symlink`);
  if (existing && sameText(fsImpl, file, text)) return null;
  let aside = null;
  if (existing) {
    const stamp = new Date().toISOString().replace(/[-:.]/g, "");
    aside = `${file}.before-export-${stamp}`;
    if (fsImpl.existsSync(aside)) throw new Error(`${aside} exists already`);
    fsImpl.renameSync(file, aside);
  }
  const descriptor = fsImpl.openSync(
    file,
    O_WRONLY | O_CREAT | O_EXCL | O_NOFOLLOW,
    0o600,
  );
  try {
    fsImpl.writeFileSync(descriptor, text);
    fsImpl.fchmodSync(descriptor, 0o600);
    fsImpl.fchownSync(descriptor, owner.uid, owner.gid);
    fsImpl.fsyncSync(descriptor);
  } finally {
    fsImpl.closeSync(descriptor);
  }
  syncDirectory(fsImpl, directory);
  return aside;
}

function validInstance(entry) {
  return (
    Number.isInteger(entry.uid) &&
    entry.uid > 0 &&
    typeof entry.instanceId === "string" &&
    /^[A-Za-z0-9._-]+$/.test(entry.instanceId) &&
    !entry.instanceId.startsWith(".")
  );
}

// The group the exported files get: the user's, or the data directory's when the user
// no longer exists.
function ownerOf({ run, fs: fsImpl, log }, entry) {
  let gid = null;
  try {
    gid = Number(String(run("id", ["-g", String(entry.uid)])).trim());
  } catch {
    // Reported below.
  }
  if (Number.isInteger(gid) && gid >= 0) return { uid: entry.uid, gid };
  gid = fsImpl.statSync(entry.dataDir).gid;
  log(
    `Note: no user with uid ${entry.uid} exists any more; the exported files get the group of the data directory (gid ${gid}).`,
  );
  return { uid: entry.uid, gid };
}

// Resolves `target` one component at a time without realpath, so every link followed on
// the way is seen: each must belong to root or to `uid`, and the directory reached to
// `uid`. Otherwise another user's link to an enrolled directory would let an
// administrator's export unenroll an instance that is not the link owner's.
function assertOwnedPath(fsImpl, target, uid) {
  const refuse = (reason) => new Error(`${reason}; nothing was changed.`);
  const pending = target.split("/").filter(Boolean);
  let current = "/";
  let links = 0;
  while (pending.length > 0) {
    const part = pending.shift();
    if (part === ".") continue;
    if (part === "..") {
      current = path.dirname(current);
      continue;
    }
    const next = path.join(current, part);
    let stat;
    try {
      stat = fsImpl.lstatSync(next);
    } catch {
      throw refuse(`${next} cannot be read`);
    }
    if (!stat.isSymbolicLink()) {
      current = next;
      continue;
    }
    if (stat.uid !== 0 && stat.uid !== uid)
      throw refuse(`${next} is a link owned by uid ${stat.uid}, not by uid ${uid}`);
    if (++links > 40) throw refuse(`${target} has too many links`);
    const destination = fsImpl.readlinkSync(next);
    if (path.isAbsolute(destination)) current = "/";
    pending.unshift(...destination.split("/").filter(Boolean));
  }
  const stat = fsImpl.lstatSync(current);
  if (!stat.isDirectory() || stat.uid !== uid)
    throw refuse(`${current} is not a directory owned by uid ${uid}`);
}

export async function exportVault(options, { dataDir }) {
  const { fs: fsImpl, paths, log } = options;
  // Stored data directories are real paths written by install; they are compared as
  // text, never resolved as root.
  const literal = path.resolve(dataDir);
  const resolved = realOrLiteral(fsImpl, literal);
  const data = loadEnrollment(options);
  const entry = data.instances.find(
    (candidate) => candidate?.dataDir === resolved || candidate?.dataDir === literal,
  );
  if (!entry) {
    log(`${resolved} is not enrolled in the key vault; there is nothing to export.`);
    return 0;
  }
  const real = entry.dataDir;
  if (!validInstance(entry))
    throw new Error(`The enrollment of ${real} is invalid; nothing was changed.`);
  // Before anything is stopped or read: the directory given, and every link on the way
  // to it, must be the enrolled user's.
  assertOwnedPath(fsImpl, literal, entry.uid);
  const owner = ownerOf(options, entry);
  const keyFolder = path.join(paths.stateDir, String(entry.uid), entry.instanceId);
  // Stopped, the daemon cannot store a key in the folder between reading and deleting
  // it. It starts again however the export ends.
  log(
    "Stopping the key vault: other enrolled AgentPier instances cannot use their keys, SFTP passwords, email passwords and API tokens until it is back in a few seconds.",
  );
  stopService(options);
  let lines;
  try {
    lines = moveKeys(options, { real, entry, owner, keyFolder, data });
  } finally {
    // The export itself is complete either way; other instances need the vault back.
    if (!(await restart(options)))
      log(
        `Warning: the vault service did not start again. Start it with: ${startHint(options)}`,
      );
  }
  lines.push("Restart AgentPier.");
  log(lines.join("\n"));
  return 0;
}

async function restart(options) {
  try {
    await startService(options);
    return true;
  } catch {
    return false;
  }
}

const startHint = ({ platform, paths }) =>
  platform === "darwin"
    ? shellCommand(["sudo", "launchctl", "bootstrap", "system", paths.serviceFile])
    : `sudo systemctl start ${serviceUnit}`;

// Runs with the vault stopped: reads the key folder (keys; password, mail and token
// records) as root, writes them as the instance user in one asUser call, then unenrolls
// the instance and deletes its key folder (records, relay host key and all) and its
// socket files.
function moveKeys(options, { real, entry, owner, keyFolder, data }) {
  const { fs: fsImpl, paths, asUser } = options;
  const stopped = (reason) =>
    new Error(
      `Export stopped: ${reason}. Keys, passwords and HTTP tokens may already be written to ${path.join(real, "ssh")}, ${path.join(real, "mail")} and ${path.join(real, "vault-export")}; the vault and its enrollment are unchanged.`,
    );
  // Read before any write: a key or record that is not usable stops the export here.
  let vaultKeys;
  let records;
  let tokenRecords;
  let mailRecords;
  try {
    vaultKeys = readVaultKeys(fsImpl, paths.stateDir, keyFolder);
    records = readVaultPasswords(fsImpl, keyFolder);
    tokenRecords = readVaultTokens(fsImpl, keyFolder);
    mailRecords = readVaultMail(fsImpl, keyFolder);
  } catch (error) {
    throw new Error(
      `Export stopped: ${error.message.replace(/\.$/, "")}. Nothing was written; the vault and its enrollment are unchanged.`,
    );
  }
  const written = [];
  const orphans = [];
  let passwords;
  let tokens;
  let mail;
  try {
    asUser(owner, () => {
      const rows = catalogRows(real);
      for (const key of vaultKeys) {
        const matches = rows.keys.filter(
          (row) =>
            keyIdPattern.test(row?.id ?? "") &&
            publicPart(row.publicKey) === key.publicKey,
        );
        for (const row of matches) {
          const file = path.join(real, "ssh", "identities", row.id, "identity");
          const aside = writeKeyFile(fsImpl, file, key.text, owner);
          written.push({ id: row.id, file, aside });
        }
        if (matches.length === 0) {
          const file = path.join(real, "ssh", "vault-export-orphans", key.name);
          writeKeyFile(fsImpl, file, key.text, owner);
          orphans.push(file);
        }
      }
      passwords = writeVaultPasswords(options, {
        real,
        owner,
        records,
        rows: rows.sftpHosts,
      });
      tokens = writeVaultTokens(options, { real, owner, records: tokenRecords });
      mail = writeVaultMail(options, {
        real,
        owner,
        records: mailRecords,
        rows: mailAccountRows(fsImpl, real),
      });
    });
  } catch (error) {
    throw stopped(error.message);
  }
  data.instances = data.instances.filter((candidate) => candidate !== entry);
  writeEnrollment(options, data);
  fsImpl.rmSync(keyFolder, { recursive: true, force: true });
  try {
    fsImpl.rmdirSync(path.dirname(keyFolder));
  } catch {
    // Another instance of the same user still has keys there.
  }
  removeSockets(options, entry);
  const keyLines = removeAccessKey(options, { real, owner });
  const lines = [`Exported ${vaultKeys.length} key(s) of ${real} from the key vault.`];
  for (const { id, file, aside } of written) {
    lines.push(`  key ${id}: ${file}`);
    if (aside) lines.push(`    the different file that was there is kept as ${aside}`);
  }
  if (orphans.length) {
    lines.push("Keys without a catalog entry were written to:");
    for (const file of orphans) lines.push(`  ${file}`);
  }
  lines.push(...passwordLines(passwords), ...mailLines(mail), ...tokenLines(tokens));
  lines.push(...keyLines);
  return lines;
}

// The unenrolled instance no longer needs its access key (<data>/vault-access/key,
// vault-access-key.js): removed as the instance user, in a real folder of that user's
// only, never through a link (unlink takes a linked key file itself, not its target).
// The folder goes once empty. A failure is named and leaves the export complete; a
// later install makes a new key.
function removeAccessKey({ fs: fsImpl, asUser }, { real, owner }) {
  const folder = accessKeyFolder(real);
  const notRemoved = (reason) =>
    `The vault access key in ${folder} was not removed (${reason}); delete the folder by hand.`;
  try {
    return asUser(owner, () => {
      let stat;
      try {
        stat = fsImpl.lstatSync(folder);
      } catch (error) {
        return error?.code === "ENOENT" ? [] : [notRemoved("read-failed")];
      }
      if (!stat.isDirectory()) return [notRemoved("folder-type")];
      if (stat.uid !== owner.uid) return [notRemoved("folder-owner")];
      let removed = true;
      try {
        fsImpl.unlinkSync(path.join(folder, "key"));
      } catch (error) {
        if (error?.code !== "ENOENT") return [notRemoved("delete-failed")];
        removed = false;
      }
      try {
        fsImpl.rmdirSync(folder);
      } catch {
        // Other files stay with their folder.
      }
      return removed ? [`Removed the vault access key in ${folder}.`] : [];
    });
  } catch {
    return [notRemoved("delete-failed")];
  }
}

// The vault cannot unlink its sockets after dropping privileges, and an unenrolled
// instance's are never bound again: its agent, relay, forwarder and mail socket files go
// here (root's run folder; only sockets, only directly in it).
function removeSockets({ fs: fsImpl, paths }, entry) {
  const sockets = [
    entry.socket,
    relaySocketFor(entry.socket),
    forwarderSocketFor(entry.socket),
    mailSocketFor(entry.socket),
  ];
  for (const socket of sockets) {
    if (typeof socket !== "string" || path.dirname(socket) !== paths.runDir) continue;
    try {
      if (fsImpl.lstatSync(socket).isSocket()) fsImpl.unlinkSync(socket);
    } catch {
      // Gone already.
    }
  }
}

// Key files, password and mail records (passwords/<accessId>/<revision>.json,
// mail/<accountId>/<revision>.json) and token records (tokens/<ref>.json): all are lost
// when the state directory is deleted, so remove lists them and refuses.
const recordFile = /^[0-9a-f-]{36}\.json$/;
function secretFilesBelow(fsImpl, directory) {
  let entries;
  try {
    entries = fsImpl.readdirSync(directory, { withFileTypes: true });
  } catch (error) {
    if (error.code === "ENOENT" || error.code === "ENOTDIR") return [];
    throw error;
  }
  return entries.flatMap((entry) => {
    const file = path.join(directory, entry.name);
    if (entry.isDirectory()) return secretFilesBelow(fsImpl, file);
    if (entry.name.endsWith(".key")) return [file];
    const record =
      recordFile.test(entry.name) &&
      (["passwords", "mail"].includes(path.basename(path.dirname(directory))) ||
        path.basename(directory) === "tokens");
    return record ? [file] : [];
  });
}

export async function removeVault(options) {
  const { platform, run, fs: fsImpl, paths, log } = options;
  const enrolled = loadEnrollment(options).instances.filter(
    (entry) => entry && typeof entry === "object",
  );
  if (enrolled.length) {
    const lines = ["Instances are still enrolled in the key vault. Export each first:"];
    for (const entry of enrolled)
      lines.push(
        `  uid ${entry.uid}, data directory ${entry.dataDir}`,
        `    ${shellCommand(["sudo", options.node, options.script, "export", "--data-dir", entry.dataDir])}`,
      );
    log(lines.join("\n"));
    return 1;
  }
  const keys = secretFilesBelow(fsImpl, paths.stateDir);
  if (keys.length) {
    log(
      [
        "The vault's state directory still holds keys, SFTP passwords, email passwords or HTTP tokens; nothing was removed:",
        ...keys.map((file) => `  ${file}`),
        "Run export again for the data directory these belong to, or delete the folder knowingly (its keys, passwords and tokens are then lost).",
      ].join("\n"),
    );
    return 1;
  }
  const attempt = (command, args) => {
    try {
      run(command, args);
      return true;
    } catch {
      return false;
    }
  };
  if (platform === "darwin") attempt("launchctl", ["bootout", `system/${vaultLabel}`]);
  else attempt("systemctl", ["disable", "--now", serviceUnit]);
  fsImpl.rmSync(paths.serviceFile, { force: true });
  if (platform !== "darwin") attempt("systemctl", ["daemon-reload"]);
  for (const target of [
    paths.codeDir,
    paths.runDir,
    paths.stateDir,
    paths.enrollmentFile,
    paths.enrollmentDir,
    paths.logFile,
  ])
    if (target) fsImpl.rmSync(target, { recursive: true, force: true });
  const name = systemAccount(platform);
  if (platform === "darwin") {
    for (const kind of ["Users", "Groups"])
      if (attempt("dscl", [".", "-read", `/${kind}/${name}`, "RecordName"]))
        run("dscl", [".", "-delete", `/${kind}/${name}`]);
  } else {
    if (attempt("id", ["-u", name])) run("userdel", [name]);
    if (attempt("getent", ["group", name])) run("groupdel", [name]);
  }
  log("The key vault is removed.");
  return 0;
}
