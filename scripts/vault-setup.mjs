// Setup of the SSH key vault (scripts/vault.mjs): the fixed system locations, the
// options every subcommand takes, the enrollment file, the vault's system account and
// the install and status subcommands. Everything that differs between a real machine
// and a test arrives in one options object (`vaultOptions`).
import { execFileSync } from "node:child_process";
import { randomBytes, randomUUID } from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { VaultClient } from "../server/features/ssh/vault-client.js";
import { enrollmentFile, trustedStat } from "../server/features/ssh/vault-enrollment.js";
import { validAccessDigest } from "../server/features/ssh/vault-access-wire.js";
import { registerAccessDigests } from "./vault-access-key.mjs";
import { copyRuntime, verifyRuntime } from "./vault-runtime.mjs";
import {
  loadService,
  renderLaunchDaemon,
  renderSystemdUnit,
  requireServiceManager,
  serviceUnit,
  vaultLabel,
} from "./vault-service.mjs";
export const systemAccount = (platform) =>
  platform === "darwin" ? "_agentpier-vault" : "agentpier-vault";

/** Every system location of the vault; logFile is null where the journal keeps the log. */
export function vaultPaths(platform) {
  const shared = {
    runDir: "/var/run/agentpier-vault",
    enrollmentDir: path.dirname(enrollmentFile),
    enrollmentFile,
  };
  if (platform === "darwin")
    return {
      ...shared,
      codeDir: `/Library/PrivilegedHelperTools/${vaultLabel}`,
      stateDir: "/var/db/agentpier-vault",
      serviceFile: `/Library/LaunchDaemons/${vaultLabel}.plist`,
      logFile: `/var/log/${vaultLabel}.log`,
      systemdDir: null,
    };
  return {
    ...shared,
    codeDir: "/usr/local/libexec/agentpier-vault",
    stateDir: "/var/lib/agentpier-vault",
    serviceFile: `/etc/systemd/system/${serviceUnit}`,
    logFile: null,
    // Exists only when systemd is the init system (sd_booted(3)).
    systemdDir: "/run/systemd/system",
  };
}

/**
 * Runs `action` with the effective user and group of `owner`, so files it creates
 * belong to that user and no link the user planted can lead a root write elsewhere.
 * Synchronous actions only. The only code path that changes ids; tests inject a
 * pass-through, so it runs for real only as root.
 */
export function asUser({ uid, gid }, action) {
  const groups = process.getgroups();
  const egid = process.getegid();
  // The switch sits inside the try: a step that fails half-way is undone as well.
  try {
    process.setgroups([gid]);
    process.setegid(gid);
    process.seteuid(uid);
    return action();
  } finally {
    process.seteuid(0);
    process.setegid(egid);
    process.setgroups(groups);
  }
}

export function vaultOptions(overrides = {}) {
  const platform = overrides.platform ?? process.platform;
  const env = overrides.env ?? process.env;
  return {
    platform,
    env,
    // Synchronous, returns stdout; a non-zero exit throws.
    run: (command, args, extra = {}) =>
      execFileSync(command, args, {
        encoding: "utf8",
        stdio: ["ignore", "pipe", "pipe"],
        timeout: 120000,
        env,
        ...extra,
      }),
    fs,
    paths: vaultPaths(platform),
    getuid: () => process.getuid(),
    log: (text) => console.log(text),
    projectDir: path.resolve(import.meta.dirname, ".."),
    node: process.execPath,
    script: path.join(import.meta.dirname, "vault.mjs"),
    waitMs: 15000,
    sleep: (ms) => new Promise((resolve) => setTimeout(resolve, ms)),
    asUser,
    umask: (mask) => process.umask(mask),
    ...overrides,
  };
}

/** One POSIX shell word: bare when it is safe, single-quoted otherwise. */
export function shellQuote(word) {
  const text = String(word);
  return /^[A-Za-z0-9_/.,:=@%+-]+$/.test(text)
    ? text
    : `'${text.replaceAll("'", "'\\''")}'`;
}

export const shellCommand = (words) => words.map(shellQuote).join(" ");

export function realOrLiteral(fsImpl, target) {
  try {
    return fsImpl.realpathSync(target);
  } catch {
    return target;
  }
}

/** The enrollment file's content; a missing file is an empty enrollment. */
export function loadEnrollment({ fs: fsImpl, paths }) {
  const file = paths.enrollmentFile;
  const malformed = () =>
    Object.assign(
      new Error(
        `The vault enrollment ${file} is malformed or not a regular file and was left unchanged. Inspect it with: sudo cat ${shellQuote(file)}`,
      ),
      { code: "VAULT_ENROLLMENT_MALFORMED" },
    );
  let text;
  try {
    if (!fsImpl.lstatSync(file).isFile()) throw malformed();
    text = fsImpl.readFileSync(file, "utf8");
  } catch (error) {
    if (error.code === "ENOENT") return { version: 1, instances: [] };
    throw error.code === "VAULT_ENROLLMENT_MALFORMED" ? error : malformed();
  }
  let data;
  try {
    data = JSON.parse(text);
  } catch {
    throw malformed();
  }
  if (data?.version !== 1 || !Array.isArray(data.instances)) throw malformed();
  return data;
}

export function syncDirectory(fsImpl, directory) {
  const descriptor = fsImpl.openSync(directory, "r");
  try {
    fsImpl.fsyncSync(descriptor);
  } catch (error) {
    if (!["EINVAL", "ENOTSUP", "EISDIR"].includes(error.code)) throw error;
  } finally {
    fsImpl.closeSync(descriptor);
  }
}

// Folders made on the way (identities/<id>, vault-export-orphans) become durable before
// the vault copy is deleted: each new folder's entry in its parent is synced as well.
export function makeDirectory(fsImpl, directory) {
  const first = fsImpl.mkdirSync(directory, { recursive: true, mode: 0o700 });
  if (!first) return;
  for (let made = directory; ; made = path.dirname(made)) {
    syncDirectory(fsImpl, path.dirname(made));
    if (made === first) break;
  }
}

/** Replaces `file` atomically with a root-owned file: temp file, fsync, rename. */
export function writeRootFile({ fs: fsImpl }, file, text, mode) {
  const temporary = path.join(
    path.dirname(file),
    `.${path.basename(file)}.${randomBytes(6).toString("hex")}.tmp`,
  );
  try {
    const descriptor = fsImpl.openSync(temporary, "wx", mode);
    try {
      fsImpl.writeFileSync(descriptor, text);
      fsImpl.fchmodSync(descriptor, mode);
      fsImpl.fchownSync(descriptor, 0, 0);
      fsImpl.fsyncSync(descriptor);
    } finally {
      fsImpl.closeSync(descriptor);
    }
    fsImpl.renameSync(temporary, file);
  } finally {
    fsImpl.rmSync(temporary, { force: true });
  }
  syncDirectory(fsImpl, path.dirname(file));
}

export const writeEnrollment = (options, data) =>
  writeRootFile(
    options,
    options.paths.enrollmentFile,
    `${JSON.stringify(data, null, 2)}\n`,
    0o644,
  );

const attempt = (run, command, args) => {
  try {
    return run(command, args);
  } catch {
    return null;
  }
};

function ensureLinuxAccount(run, name) {
  if (attempt(run, "id", ["-u", name]) !== null) return;
  const group =
    attempt(run, "getent", ["group", name]) !== null ? ["--gid", name] : ["--user-group"];
  run("useradd", [
    "--system",
    ...group,
    "--no-create-home",
    "--home-dir",
    "/nonexistent",
    "--shell",
    "/usr/sbin/nologin",
    name,
  ]);
}

// A hidden account with an id below 500, as macOS's own daemons have; the first id from
// 400 downwards that no user and no group uses.
function ensureDarwinAccount(run, name) {
  const read = (kind, key) =>
    attempt(run, "dscl", [".", "-read", `/${kind}/${name}`, key]);
  const userExists = read("Users", "RecordName") !== null;
  const groupExists = read("Groups", "RecordName") !== null;
  if (userExists && groupExists) return;
  const ids = (output) =>
    new Set(
      String(output)
        .split("\n")
        .map((line) => Number(line.trim().split(/\s+/)[1]))
        .filter(Number.isInteger),
    );
  const users = ids(run("dscl", [".", "-list", "/Users", "UniqueID"]));
  const groups = ids(run("dscl", [".", "-list", "/Groups", "PrimaryGroupID"]));
  const free = () => {
    for (let id = 400; id >= 200; id--) if (!users.has(id) && !groups.has(id)) return id;
    throw new Error("No free account id between 200 and 400 for the vault's account.");
  };
  const create = (record, ...attribute) =>
    run("dscl", [".", "-create", record, ...attribute]);
  let gid;
  if (groupExists) {
    gid = Number(/PrimaryGroupID:\s*(\d+)/.exec(read("Groups", "PrimaryGroupID"))?.[1]);
    if (!Number.isInteger(gid))
      throw new Error(`The group ${name} exists but has no PrimaryGroupID.`);
  } else {
    gid = free();
    groups.add(gid);
    create(`/Groups/${name}`);
    create(`/Groups/${name}`, "PrimaryGroupID", String(gid));
    create(`/Groups/${name}`, "Password", "*");
  }
  if (userExists) return;
  const uid = users.has(gid) ? free() : gid;
  const record = `/Users/${name}`;
  create(record);
  create(record, "UniqueID", String(uid));
  create(record, "PrimaryGroupID", String(gid));
  create(record, "UserShell", "/usr/bin/false");
  create(record, "NFSHomeDirectory", "/var/empty");
  create(record, "IsHidden", "1");
  create(record, "Password", "*");
}

function lookupUid(run, user) {
  const unknown = () => new Error(`The user ${user} does not exist.`);
  if (!/^[A-Za-z0-9_][A-Za-z0-9_.-]*$/.test(user)) throw unknown();
  const output = attempt(run, "id", ["-u", user]);
  const uid = Number(String(output ?? "").trim());
  if (output === null || !Number.isInteger(uid) || uid < 0) throw unknown();
  return uid;
}

function ownedDirectory(fsImpl, dataDir, uid, user) {
  let real;
  let stat = null;
  try {
    real = fsImpl.realpathSync(path.resolve(dataDir));
    stat = fsImpl.statSync(real);
  } catch {
    // Reported below.
  }
  if (!stat?.isDirectory())
    throw new Error(`The data directory ${dataDir} is not an existing directory.`);
  if (stat.uid !== uid)
    throw new Error(`The data directory ${real} is not owned by ${user}.`);
  return real;
}

function rootDirectory(fsImpl, directory, mode) {
  fsImpl.mkdirSync(path.dirname(directory), { recursive: true, mode: 0o755 });
  try {
    fsImpl.mkdirSync(directory, { mode });
  } catch (error) {
    if (error.code !== "EEXIST") throw error;
  }
  if (!fsImpl.lstatSync(directory).isDirectory())
    throw new Error(`${directory} is not a directory.`);
  fsImpl.chownSync(directory, 0, 0);
  fsImpl.chmodSync(directory, mode);
}

function prepareDirectories({ fs: fsImpl, paths }) {
  rootDirectory(fsImpl, paths.enrollmentDir, 0o755);
  fsImpl.mkdirSync(path.dirname(paths.codeDir), { recursive: true, mode: 0o755 });
  // The daemon gives the state root to the vault user at start; an existing one is its.
  // 0711 as the daemon keeps it: the audit log below is readable, the folder not listable.
  if (!fsImpl.existsSync(paths.stateDir)) rootDirectory(fsImpl, paths.stateDir, 0o711);
}

function installRuntime({ platform, run, fs: fsImpl, paths, projectDir, node }) {
  // The libraries of the running Node first: a runtime that would be refused never
  // replaces the installed one. (No ownership check here: it applies to the copy.)
  verifyRuntime({ target: paths.codeDir, node, run, platform, getuid: () => undefined });
  // The new copy is checked beside the installed one before it replaces it, so a copy
  // that fails leaves a working runtime in place. It is root-owned only when this
  // process really is root (copyRuntime), so ownership is checked against the real uid.
  return copyRuntime({
    projectDir,
    target: paths.codeDir,
    node,
    fsImpl,
    verify: (staging) =>
      verifyRuntime({
        target: staging,
        node: path.join(staging, "bin/node"),
        run,
        platform,
      }),
  });
}

function hasPasswordlessSudo(run, user) {
  try {
    run("sudo", ["-n", "-u", user, "sudo", "-n", "true"], { timeout: 15000 });
    return true;
  } catch {
    return false;
  }
}

// { version, relaySocket, relayHostKey, passwords, forwarderSocket, tokens }
// (VaultClient.versionInfo), or null
// when the vault does not answer.
async function vaultVersion(socket, timeoutMs) {
  try {
    return await new VaultClient({ socket, timeoutMs }).versionInfo();
  } catch {
    return null;
  }
}

async function waitForVault({ waitMs, sleep }, socket) {
  const deadline = Date.now() + waitMs;
  for (;;) {
    const version = (await vaultVersion(socket, 1000))?.version ?? null;
    if (version !== null || Date.now() >= deadline) return version;
    await sleep(250);
  }
}

export const vaultLogHint = ({ platform, paths }) =>
  platform === "darwin" ? paths.logFile : `journalctl -u ${serviceUnit}`;

export async function installVault(options, { user, dataDir }) {
  const { platform, run, fs: fsImpl, paths, log } = options;
  const uid = lookupUid(run, user);
  if (uid === 0)
    throw new Error("The key vault is not for root: name the user AgentPier runs as.");
  const realDataDir = ownedDirectory(fsImpl, dataDir, uid, user);
  // A malformed enrollment or a missing service manager stops the install before
  // anything changes.
  const data = loadEnrollment(options);
  requireServiceManager(options);

  const account = systemAccount(platform);
  if (platform === "darwin") ensureDarwinAccount(run, account);
  else ensureLinuxAccount(run, account);
  prepareDirectories(options);
  const runtime = installRuntime(options);

  const passwordlessSudo = hasPasswordlessSudo(run, user);
  let entry = data.instances.find(
    (candidate) =>
      candidate?.uid === uid &&
      typeof candidate.dataDir === "string" &&
      realOrLiteral(fsImpl, candidate.dataDir) === realDataDir,
  );
  if (entry) entry.passwordlessSudo = passwordlessSudo;
  else {
    const instanceId = randomUUID();
    entry = {
      uid,
      dataDir: realDataDir,
      instanceId,
      socket: path.join(paths.runDir, `${uid}-${instanceId}.sock`),
      passwordlessSudo,
      enrolledAt: new Date().toISOString(),
    };
    data.instances.push(entry);
  }
  // Every enrolled instance it can read, not only this one (vault-access-key.mjs).
  const keys = registerAccessDigests(options, data);
  writeEnrollment(options, data);
  if (passwordlessSudo)
    log(
      `Warning: ${user} can run sudo without a password. An agent running as ${user} could become root and read the vault, so on this machine the vault does not protect the keys and SFTP passwords as intended. The install continues.`,
    );

  const render = platform === "darwin" ? renderLaunchDaemon : renderSystemdUnit;
  const service = render({
    node: runtime.node,
    main: runtime.main,
    enrollment: paths.enrollmentFile,
    state: paths.stateDir,
    runDir: paths.runDir,
    user: account,
  });
  fsImpl.mkdirSync(path.dirname(paths.serviceFile), { recursive: true, mode: 0o755 });
  writeRootFile(options, paths.serviceFile, service, 0o644);
  await loadService(options);

  const version = await waitForVault(options, entry.socket);
  if (version === null) {
    log(
      `The vault did not answer on ${entry.socket} within ${Math.round(options.waitMs / 1000)} s. The instance stays enrolled. See the vault's log: ${vaultLogHint(options)}`,
    );
    return 1;
  }
  log(
    [
      `The key vault is installed for ${user} (uid ${uid}).`,
      `  data directory  ${realDataDir}`,
      `  instance        ${entry.instanceId}`,
      `  socket          ${entry.socket}`,
      `  runtime         ${paths.codeDir}`,
      `  service         ${paths.serviceFile}`,
      `The vault answers with protocol version ${version}.`,
      `Access keys registered for ${keys.registered} of ${keys.registered + keys.skipped} instances.`,
      "Restart AgentPier to move the keys, SFTP passwords and API tokens into the vault.",
    ].join("\n"),
  );
  return 0;
}

/**
 * The vault's state as one object (`status --json`):
 * { platform, serviceFile, serviceInstalled, enrollmentFile, enrollmentPresent,
 *   enrollmentTrusted (root-owned, not writable by others, as the server requires),
 *   enrollmentValid, instances: [{ uid, dataDir, instanceId, socket, socketPresent,
 *   passwordlessSudo, checked (asked the vault: own instances, all as root),
 *   reachable (null when not checked), protocolVersion (null unless reachable),
 *   relaySocket (the SFTP relay the vault serves, null without one or unless
 *   reachable), passwords (how many password records it holds, null likewise),
 *   forwarderSocket (the HTTP forwarder it serves, null likewise), tokens (how many
 *   token records it holds, null likewise), accessKeyRegistered (the entry holds the
 *   digest of an access key), accessKeyKnown (the vault says it knows one, null
 *   unless reachable) }] }
 * Counts only: nothing of a record (host, user, access id, ref, origin) is shown.
 */
export async function vaultStatus(options) {
  const { platform, fs: fsImpl, paths, getuid } = options;
  const exists = (file) => {
    try {
      fsImpl.lstatSync(file);
      return true;
    } catch {
      return false;
    }
  };
  const status = {
    platform,
    serviceFile: paths.serviceFile,
    serviceInstalled: exists(paths.serviceFile),
    enrollmentFile: paths.enrollmentFile,
    enrollmentPresent: exists(paths.enrollmentFile),
    enrollmentTrusted: false,
    enrollmentValid: false,
    instances: [],
  };
  if (!status.enrollmentPresent) return status;
  try {
    status.enrollmentTrusted =
      trustedStat(fsImpl.lstatSync(paths.enrollmentFile), { directory: false }) &&
      trustedStat(fsImpl.lstatSync(paths.enrollmentDir), { directory: true });
  } catch {
    // Not trusted.
  }
  let entries;
  try {
    entries = loadEnrollment(options).instances;
    status.enrollmentValid = true;
  } catch {
    return status;
  }
  const uid = getuid();
  for (const entry of entries) {
    if (!entry || typeof entry !== "object") continue;
    const socket = typeof entry.socket === "string" ? entry.socket : null;
    const checked = Boolean(socket) && (uid === 0 || entry.uid === uid);
    const info = checked ? await vaultVersion(socket, 2000) : null;
    status.instances.push({
      uid: entry.uid,
      dataDir: entry.dataDir,
      instanceId: entry.instanceId,
      socket,
      socketPresent: Boolean(socket) && exists(socket),
      passwordlessSudo: entry.passwordlessSudo === true,
      checked,
      reachable: checked ? info !== null : null,
      protocolVersion: info?.version ?? null,
      relaySocket: info?.relaySocket ?? null,
      passwords: info?.passwords ?? null,
      forwarderSocket: info?.forwarderSocket ?? null,
      tokens: info?.tokens ?? null,
      mailSocket: info?.mailSocket ?? null,
      mailPasswords: info?.mailPasswords ?? null,
      accessKeyRegistered: validAccessDigest(entry.accessDigest),
      accessKeyKnown: info ? (info.digestKnown ?? null) : null,
    });
  }
  return status;
}

// Registered in the enrollment, and whether the running vault knows a key.
function accessKeyLine({ accessKeyRegistered, accessKeyKnown }) {
  if (!accessKeyRegistered) return "not registered";
  if (accessKeyKnown === true) return "registered, known to the running vault";
  if (accessKeyKnown === false)
    return "registered, NOT known to the running vault (run install again)";
  return "registered";
}

export function formatStatus(status) {
  const enrollment = !status.enrollmentPresent
    ? "missing"
    : !status.enrollmentValid
      ? "malformed"
      : status.enrollmentTrusted
        ? "present, trusted"
        : "present, NOT trusted (must be root-owned and writable by nobody else)";
  const lines = [
    `Key vault (${status.platform})`,
    `  service file  ${status.serviceFile} (${status.serviceInstalled ? "installed" : "missing"})`,
    `  enrollment    ${status.enrollmentFile} (${enrollment})`,
  ];
  if (status.instances.length === 0) lines.push("  instances     none");
  for (const instance of status.instances) {
    const vault = !instance.checked
      ? "not checked (another user's instance)"
      : instance.reachable
        ? `answers, protocol version ${instance.protocolVersion}`
        : "does not answer";
    lines.push(
      `  - uid ${instance.uid}, data directory ${instance.dataDir}`,
      `    instance ${instance.instanceId}`,
      `    socket ${instance.socket} (${instance.socketPresent ? "present" : "missing"})`,
      `    vault: ${vault}`,
      `    access key       ${accessKeyLine(instance)}`,
    );
    const count = instance.passwords;
    const stored = `${count} stored password${count === 1 ? "" : "s"}`;
    if (instance.relaySocket) lines.push(`    relay ${instance.relaySocket} (${stored})`);
    else if (Number.isInteger(count)) lines.push(`    relay: none (${stored})`);
    else if (instance.reachable)
      lines.push("    relay: none (SFTP passwords stay in files)");
    const tokens = `${instance.tokens} stored token${instance.tokens === 1 ? "" : "s"}`;
    if (instance.forwarderSocket)
      lines.push(`    forwarder ${instance.forwarderSocket} (${tokens})`);
    else if (Number.isInteger(instance.tokens))
      lines.push(`    forwarder: none (${tokens})`);
    else if (instance.reachable)
      lines.push("    forwarder: none (HTTP tokens stay in files)");
    const mail = `${instance.mailPasswords} stored password${instance.mailPasswords === 1 ? "" : "s"}`;
    if (instance.mailSocket)
      lines.push(`    mail relay ${instance.mailSocket} (${mail})`);
    else if (Number.isInteger(instance.mailPasswords))
      lines.push(`    mail relay: none (${mail})`);
    else if (instance.reachable)
      lines.push("    mail relay: none (email passwords stay in files)");
    if (instance.passwordlessSudo)
      lines.push("    warning: this user can run sudo without a password");
  }
  return lines.join("\n");
}
