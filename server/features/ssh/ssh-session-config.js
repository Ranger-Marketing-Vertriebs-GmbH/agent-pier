// Files that let a coding session reach its granted SSH hosts with plain OpenSSH: one
// alias per host in a generated ssh_config, a pinned known_hosts, the public keys the
// session agent serves, and `ssh`/`scp`/`sftp` wrappers that add `-F <config>` only
// when the destination (or a `-J` jump host) is a session alias. The config holds
// nothing but alias `Host` blocks, so it can also be included from a `Match exec`
// block of the user's config. A password SFTP access whose password the vault holds
// gets a block whose ProxyCommand joins ssh to the server's relay door
// (vault-relay-proxy.js, ssh-relay-door.js), which joins it to the vault's relay. The
// wrappers live in ssh-session-wrappers.js.
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { shellQuote } from "../../lib/launch-serialization.js";
import { privateFolder, writePrivateText } from "../../lib/storage.js";
import {
  AGENT_FOLDER,
  assertOwner,
  codedError,
  foldersBetween,
  keyIdPattern,
  validOwner,
} from "./ssh-agent-shared.js";
import { legacyOptions } from "./ssh-legacy-algorithms.js";
import { endpoint, publicKeyValue } from "./ssh-keys.js";
import { MAX_SOCKET_PATH_BYTES, parseRelayLogin } from "./vault-relay-wire.js";
import {
  HELPER_FILE,
  HELPER_KNOWN_HOSTS,
  helperHosts,
  renderHelperFile,
  renderHelperKnownHosts,
} from "./ssh-helper-file.js";
import {
  binaryNames,
  renderWrapper,
  reservedAlias,
  validAlias,
} from "./ssh-session-wrappers.js";

export {
  hostPortPatterns,
  jumpPatterns,
  renderWrapper,
  resolveOpenSshBinaries,
  targetFunction,
  uriPatterns,
  wrapperRules,
} from "./ssh-session-wrappers.js";

/** The ProxyCommand helper of relay blocks, run with the server's own node. */
export const relayProxyScript = fileURLToPath(
  new URL("./vault-relay-proxy.js", import.meta.url),
);
const defaultProxy = { node: process.execPath, script: relayProxyScript };

const aliasLength = 40;
// The session's capability file is read, not connected to: a path bound, not a socket's.
const maxCapabilityPathBytes = 1024;
const accessIdPattern = /^[0-9a-f-]{36}$/;
const slug = (value) => value.replace(/[^a-z0-9]+/g, "-").replace(/^-+|-+$/g, "");
const cut = (value, length) => slug(value.slice(0, length));

/** The DNS-safe alias a host name suggests, before collisions are resolved. */
export function aliasBase(name, accessId) {
  const base = cut(slug(String(name ?? "").toLowerCase()), aliasLength);
  if (!base) return slug(`host-${String(accessId ?? "").slice(0, 8)}`.toLowerCase());
  return reservedAlias(base) ? cut(`host-${base}`, aliasLength) : base;
}

const byAge = (a, b) => {
  const ageA = String(a.createdAt ?? "");
  const ageB = String(b.createdAt ?? "");
  if (ageA !== ageB) return ageA < ageB ? -1 : 1;
  return a.accessId < b.accessId ? -1 : a.accessId > b.accessId ? 1 : 0;
};

/**
 * One alias per host, keyed by access id; none for an interactive-shell host. A host
 * keeps its previous alias while it is present; new hosts take their base alias or the
 * next free `-2`, `-3`, … in order of `createdAt`, then access id.
 */
export function sessionAliases(hosts, previous = {}) {
  const taken = new Set();
  const assigned = new Map();
  const ordered = [...hosts].filter(aliasHost).sort(byAge);
  for (const host of ordered) {
    const alias = previous?.[host.accessId];
    if (validAlias(alias) && !taken.has(alias)) {
      taken.add(alias);
      assigned.set(host.accessId, alias);
    }
  }
  for (const host of ordered) {
    if (assigned.has(host.accessId)) continue;
    const base = aliasBase(host.name, host.accessId);
    let alias = base;
    for (let n = 2; taken.has(alias); n += 1)
      alias = `${cut(base, aliasLength - `-${n}`.length)}-${n}`;
    taken.add(alias);
    assigned.set(host.accessId, alias);
  }
  return Object.fromEntries(
    hosts.map((host) => [host.accessId, assigned.get(host.accessId)]),
  );
}

// One ProxyCommand word: single-quoted for the shell, `%` doubled against tokens. A
// backslash (ends a quote early for ssh's line parser) or control character is refused.
function proxyWord(value) {
  if (typeof value !== "string" || /[\x00-\x1f\x7f\\]/.test(value))
    throw new Error("Unsupported word for the relay ProxyCommand");
  return shellQuote(value).replaceAll("%", "%%");
}

const absoluteWithin = (value, bytes) =>
  typeof value === "string" &&
  path.isAbsolute(value) &&
  Buffer.byteLength(value) <= bytes;

// A relay host (relayHosts) whose login, door socket, capability file, access id and
// host key fit into config lines. The login stays the user name; the door derives its
// own from the access id and never takes this one.
function renderableRelay(host, alias, proxy) {
  const { login, accessId, socket, capabilityFile, hostKey } = host.relay;
  if (
    parseRelayLogin(login)?.accessId !== accessId ||
    accessId !== host.accessId ||
    !accessIdPattern.test(accessId) ||
    !absoluteWithin(socket, MAX_SOCKET_PATH_BYTES) ||
    !absoluteWithin(capabilityFile, maxCapabilityPathBytes) ||
    !absoluteWithin(proxy.node, Infinity) ||
    !absoluteWithin(proxy.script, Infinity)
  )
    return null;
  const proxyCommand = [proxy.node, proxy.script, socket, capabilityFile, accessId]
    .map(proxyWord)
    .join(" ");
  return {
    accessId: host.accessId,
    alias,
    login,
    proxyCommand,
    hostKey: publicKeyValue(hostKey),
  };
}

// A host whose fields all fit into config lines, or null. Catalog rows are validated
// on write already; this keeps a damaged row from ever adding a config line.
function renderable(host, aliases, proxy = defaultProxy) {
  const alias = aliases?.[host?.accessId];
  if (!validAlias(alias)) return null;
  if (!host.relay && (typeof host.keyId !== "string" || !keyIdPattern.test(host.keyId)))
    return null;
  try {
    if (host.relay) return renderableRelay(host, alias, proxy);
    const { host: hostName, port, username } = endpoint(host);
    if (!username) return null;
    return {
      accessId: host.accessId,
      alias,
      hostName,
      port,
      username,
      keyId: host.keyId,
      publicKey: publicKeyValue(host.publicKey),
      hostKey: publicKeyValue(host.hostKey),
      legacy: host.legacy === true,
    };
  } catch {
    return null;
  }
}

// An interactive-shell host gets no alias: only the manual helper reaches it.
const aliasHost = (host) => host?.interactive !== true;

// Hosts that can be rendered, each alias once (the first host keeps it).
function renderableHosts(hosts, aliases, proxy) {
  const seen = new Set();
  return (Array.isArray(hosts) ? hosts : [])
    .filter(aliasHost)
    .map((host) => renderable(host, aliases, proxy))
    .filter((host) => host && !seen.has(host.alias) && seen.add(host.alias));
}

// A double-quoted ssh_config path: `%` is escaped from token expansion; `${` (env
// expansion), control characters and relative paths are refused.
function configPath(value) {
  if (
    typeof value !== "string" ||
    !path.isAbsolute(value) ||
    /[\x00-\x1f\x7f]/.test(value) ||
    value.includes("${")
  )
    throw new Error("Unsupported path for the session SSH config");
  return `"${value.replace(/[\\"]/g, "\\$&").replaceAll("%", "%%")}"`;
}

// What every block shares: a pinned host key, no forwarding, no multiplexing.
const pinned = (knownHosts) => [
  "BatchMode yes",
  "StrictHostKeyChecking yes",
  `UserKnownHostsFile ${knownHosts}`,
  "GlobalKnownHostsFile /dev/null",
  "UpdateHostKeys no",
  "CheckHostIP no",
  "VerifyHostKeyDNS no",
  "ForwardAgent no",
  "ForwardX11 no",
  "ControlMaster no",
  "ControlPath none",
];
const limits = [
  "GatewayPorts no",
  "ExitOnForwardFailure yes",
  "ConnectTimeout 10",
  "ConnectionAttempts 1",
  "ServerAliveInterval 30",
];

const keyBlock = (host, { agent, folder, knownHosts }) => [
  `Host ${host.alias}`,
  `HostName ${host.hostName.replaceAll("%", "%%")}`,
  `Port ${host.port}`,
  `User ${host.username}`,
  `HostKeyAlias ${host.alias}`,
  `IdentityAgent ${agent}`,
  `IdentityFile ${configPath(path.join(folder, "keys", `${host.keyId}.pub`))}`,
  "IdentitiesOnly yes",
  ...pinned(knownHosts),
  "ProxyCommand none",
  "ProxyJump none",
  "PermitLocalCommand no",
  "PasswordAuthentication no",
  "KbdInteractiveAuthentication no",
  "PreferredAuthentications publickey",
  ...limits,
  ...(host.legacy ? legacyOptions.map((option) => option.replace("=", " ")) : []),
];

// A relay alias: ssh signs in with auth `none` as the relay login, the relay signs in to
// the target with the password. LogLevel ERROR keeps OpenSSH 10.1+ from warning about
// the relay's key exchange; WarnWeakCrypto would fail every alias on older ssh.
const relayBlock = (host, { knownHosts }) => [
  `Host ${host.alias}`,
  `User ${host.login}`,
  `HostKeyAlias ${host.alias}`,
  `ProxyCommand ${host.proxyCommand}`,
  "LogLevel ERROR",
  "PreferredAuthentications none",
  "PubkeyAuthentication no",
  "PasswordAuthentication no",
  "KbdInteractiveAuthentication no",
  "IdentityAgent none",
  "IdentitiesOnly yes",
  ...pinned(knownHosts),
  "PermitLocalCommand no",
  ...limits,
];

/** The session ssh_config: one hardened block per alias, nothing else. */
export function renderSshConfig({ hosts, aliases, folder, socketPath, proxy }) {
  const paths = {
    agent: configPath(socketPath),
    folder,
    knownHosts: configPath(path.join(folder, "known_hosts")),
  };
  return renderableHosts(hosts, aliases, proxy)
    .map((host) =>
      (host.login ? relayBlock : keyBlock)(host, paths)
        .map((line, index) => (index ? `  ${line}` : line))
        .join("\n"),
    )
    .map((block) => `${block}\n`)
    .join("\n");
}

/** The pinned known_hosts: `<alias> <host key>` per alias (a relay's for relay hosts). */
export function renderKnownHosts({ hosts, aliases, proxy }) {
  return renderableHosts(hosts, aliases, proxy)
    .map((host) => `${host.alias} ${host.hostKey}\n`)
    .join("");
}

/**
 * `<dataDir>/ssh-agents/<id>` for a session, `<dataDir>/ssh-agents/_agents/<id>` for
 * an agent; throws `SSH_AGENT_OWNER_INVALID` for any other owner before a path is
 * built. It lies outside `<dataDir>/ssh`, which sandboxed sessions with the SSH tools
 * may write.
 */
export function ownerFolder(dataDir, owner) {
  assertOwner(owner);
  const root = path.join(path.resolve(dataDir), "ssh-agents");
  return owner.kind === "agent"
    ? path.join(root, AGENT_FOLDER, owner.id)
    : path.join(root, owner.id);
}

/** `<dataDir>/ssh-agents/<sessionId>`; throws for an id that is not a plain name. */
export function sessionFolder(dataDir, sessionId) {
  return ownerFolder(dataDir, { kind: "session", id: sessionId });
}

const unsafeFolder = () => codedError("SSH_FOLDER_UNSAFE", "Unsafe session SSH folder");

// A folder created or verified by `privateFolder`, with a `check()` that re-verifies,
// before each write or unlink, that the path is still that very directory (same
// device and inode, not a link). Defence in depth against a swap after the check.
// Unlike `foldersBetween` (ssh-agent-shared.js), which only lists the folders of a
// path for a one-shot walk, this pins each folder it creates, because the writer
// re-checks the whole chain before every file it writes.
function pinnedFolder(dir, parents = []) {
  privateFolder(dir, unsafeFolder);
  const { dev, ino } = fs.lstatSync(dir);
  const check = () => {
    for (const parent of parents) parent.check();
    const stat = fs.lstatSync(dir);
    if (
      stat.isSymbolicLink() ||
      !stat.isDirectory() ||
      stat.dev !== dev ||
      stat.ino !== ino
    )
      throw unsafeFolder();
    return dir;
  };
  return { dir, check };
}

function writeIn(folder, name, text, mode) {
  writePrivateText(path.join(folder.check(), name), text, mode);
}

// Unlink one file or link of a verified folder (a link is never followed).
function removeFile(folder, name) {
  const entry = path.join(folder.check(), name);
  let stat;
  try {
    stat = fs.lstatSync(entry);
  } catch {
    return;
  }
  if (!stat.isDirectory()) fs.unlinkSync(entry);
}

// Unlink entries of a verified folder that are not in `keep`. Files and symlinks are
// unlinked (a link is never followed); directories are left alone.
function removeOthers(folder, keep) {
  for (const name of fs.readdirSync(folder.check())) {
    if (keep.has(name)) continue;
    const entry = path.join(folder.check(), name);
    if (!fs.lstatSync(entry).isDirectory()) fs.unlinkSync(entry);
  }
}

// Every folder of `chain` (from `root` down) created or verified and pinned.
function pinnedChain(root, chain) {
  fs.mkdirSync(path.dirname(root), { recursive: true, mode: 0o700 });
  const pinned = [];
  for (const dir of chain) pinned.push(pinnedFolder(dir, [...pinned]));
  return pinned;
}

/**
 * Writes one private file (0600) named `name` into `folder` below `root`, through
 * the same pinned folders as `writeOwnerFiles` (an agent's `state.json`).
 */
export function writeOwnerFile(root, folder, name, text) {
  if (typeof name !== "string" || !name || name !== path.basename(name))
    throw unsafeFolder();
  const pinned = pinnedChain(root, foldersBetween(root, folder, unsafeFolder));
  writeIn(pinned.at(-1), name, text, 0o600);
}

/**
 * Write an owner's config, known_hosts, public keys, alias map and wrappers into
 * `folder`, which must lie below `root` (`<dataDir>/ssh-agents`), plus `shell-env.sh`
 * (0600) when `shellEnv` is a string; otherwise a stale one is unlinked. Every folder
 * from `root` down is created without following symlinks, refused when one is planted
 * and re-checked before each write; every file goes through an exclusive temp name
 * and a rename; keys and wrappers no longer needed are unlinked. Returns the access
 * ids of hosts that could not be rendered (invalid fields, no alias or a duplicate
 * alias), which get no alias; interactive-shell hosts get none by design and are not
 * reported. `proxy` names the node and helper of relay blocks. With `helper` (a
 * session's folder) the manual helper's files (ssh-helper-file.js) list the SSH hosts;
 * otherwise stale ones are unlinked, and the public keys of its hosts join `keys/`.
 */
export function writeOwnerFiles(
  root,
  folder,
  {
    hosts,
    aliases,
    socketPath,
    binaries,
    shellEnv,
    helper = false,
    proxy = defaultProxy,
  },
) {
  const chain = foldersBetween(root, folder, unsafeFolder);
  const list = Array.isArray(hosts) ? hosts : [];
  const usable = renderableHosts(list, aliases, proxy);
  const helperRows = helperHosts(list);
  const config = path.join(folder, "ssh_config");
  const configText = renderSshConfig({ hosts: list, aliases, folder, socketPath, proxy });
  const wrappers = binaryNames
    .filter((name) => typeof binaries?.[name] === "string")
    .filter((name) => path.isAbsolute(binaries[name]))
    .map((name) => [
      name,
      renderWrapper({
        tool: name,
        realPath: binaries[name],
        configPath: config,
        aliases: usable.map((host) => host.alias),
      }),
    ]);
  const pinned = pinnedChain(root, chain);
  const owner = pinned.at(-1);
  const keys = pinnedFolder(path.join(folder, "keys"), pinned);
  const bin = pinnedFolder(path.join(folder, "bin"), pinned);
  const keyFiles = new Set();
  const helperKeys = helper ? helperRows : [];
  for (const host of [...usable.filter((item) => item.keyId), ...helperKeys]) {
    const name = `${host.keyId}.pub`;
    if (keyFiles.has(name)) continue;
    keyFiles.add(name);
    writeIn(keys, name, `${host.publicKey}\n`);
  }
  removeOthers(keys, keyFiles);
  writeIn(owner, "known_hosts", renderKnownHosts({ hosts: list, aliases, proxy }));
  writeIn(owner, "ssh_config", configText);
  for (const [name, script] of wrappers) writeIn(bin, name, script, 0o700);
  removeOthers(bin, new Set(wrappers.map(([name]) => name)));
  const written = Object.fromEntries(usable.map((host) => [host.accessId, host.alias]));
  writeIn(owner, "aliases.json", `${JSON.stringify(written, null, 2)}\n`);
  if (typeof shellEnv === "string") writeIn(owner, "shell-env.sh", shellEnv, 0o600);
  else removeFile(owner, "shell-env.sh");
  if (helper) {
    writeIn(owner, HELPER_KNOWN_HOSTS, renderHelperKnownHosts(helperRows));
    writeIn(owner, HELPER_FILE, renderHelperFile(helperRows));
  } else for (const name of [HELPER_FILE, HELPER_KNOWN_HOSTS]) removeFile(owner, name);
  const rendered = new Set(usable.map((host) => host.accessId));
  return {
    skipped: list
      .filter(aliasHost)
      .map((host) => host?.accessId)
      .filter((id) => !rendered.has(id)),
  };
}

/** A session's files, the helper's too: `writeOwnerFiles` below the folder's parent. */
export function writeSessionFiles(folder, files) {
  return writeOwnerFiles(path.dirname(folder), folder, { helper: true, ...files });
}

/** The alias map of an owner's folder; empty when missing, unreadable or invalid. */
export function readOwnerAliases(dataDir, owner) {
  if (!validOwner(owner)) return {};
  let value;
  let fd;
  try {
    const file = path.join(ownerFolder(dataDir, owner), "aliases.json");
    fd = fs.openSync(file, fs.constants.O_RDONLY | fs.constants.O_NOFOLLOW);
    value = JSON.parse(fs.readFileSync(fd, "utf8"));
  } catch {
    return {};
  } finally {
    if (fd !== undefined) fs.closeSync(fd);
  }
  if (!value || typeof value !== "object" || Array.isArray(value)) return {};
  return Object.fromEntries(
    Object.entries(value).filter(([, alias]) => validAlias(alias)),
  );
}

/** The alias map of a session's folder; empty when missing, unreadable or invalid. */
export function readSessionAliases(dataDir, sessionId) {
  return readOwnerAliases(dataDir, { kind: "session", id: sessionId });
}
