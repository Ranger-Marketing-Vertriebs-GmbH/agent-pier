// Launch wiring of GitHub connections whose tokens are in the key vault.
import { createHash } from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { physicalPath } from "../ssh/ssh-root.js";
import { githubOrigins } from "./github-token-vault.js";
import { writePrivateText } from "../../lib/storage.js";

// sun_path is 104 bytes on macOS and 108 on Linux; the SSH agent sockets keep 100.
const maxSocketPath = 100;

const hashOf = (value, length) =>
  createHash("sha256").update(value).digest("hex").slice(0, length);

/**
 * Where the gh door of `holder` listens (gh's `http_unix_socket`):
 * ~/.agentpier-gh/<hash8 of the physical data dir>/<hash16 of holder>.sock, or
 * /tmp/agentpier-gh-<uid>-<hash20 of the physical data dir>/<hash16>.sock when the
 * first is longer than 100 bytes. The broker makes the folders (0700).
 */
export function ghSocketLocation(dataDir, holder, { home = os.homedir() } = {}) {
  const data = physicalPath(path.resolve(dataDir));
  const name = `${hashOf(String(holder), 16)}.sock`;
  if (typeof home === "string" && path.isAbsolute(home)) {
    const socketPath = path.join(
      path.resolve(home),
      ".agentpier-gh",
      hashOf(data, 8),
      name,
    );
    if (Buffer.byteLength(socketPath) <= maxSocketPath) return socketPath;
  }
  return `/tmp/agentpier-gh-${process.getuid?.() ?? "user"}-${hashOf(data, 20)}/${name}`;
}

// Runs after the helpers git is told to use for a host. git consults it only when they
// returned no credential (revoked token, unreadable session files, helper failure, a 401
// through the broker's door) and then fails at once instead of prompting for a user name
// inside the agent's pane. The comment swallows the operation git appends and names the
// cause in git's "told us to quit" error. Other hosts keep the user's own git behaviour.
export const quitHelper =
  "!echo quit=1 # AgentPier helper returned no credential for this host; see docs/github-agents.md";

// The hosts git talks to for a connection to `host`: the host and, where githubOrigins
// lists it, gist.<host>. git never asks api.<host> or uploads.<host>; ghe.com has no
// gist host.
function gitHosts(host) {
  const known = new Set(githubOrigins(`https://${host}`).map((o) => new URL(o).hostname));
  return [host, `gist.${host}`].filter((name) => known.has(name));
}

/**
 * The git configuration (`[key, value]` pairs for GIT_CONFIG_KEY_n/VALUE_n) that sends
 * each host's HTTPS traffic through the broker's git door: the proxy with the access
 * token, the CA that signs the door's certificates and none of the user's credential
 * helpers (the door adds the token), only the quit helper, so that a 401 fails at once.
 * Scoped to those hosts; every other remote keeps the user's setup. The proxy's own
 * helpers are cleared too: after a successful request git hands the proxy credential
 * (the access token) to the configured helpers to store, which would put it into the
 * owner's keychain or ~/.git-credentials.
 */
export function vaultGitConfig(hosts, { port, token, caFile }) {
  const entries = hosts.flatMap((host) =>
    gitHosts(host).flatMap((name) => [
      [`http.https://${name}/.proxy`, `http://x:${token}@127.0.0.1:${port}`],
      [`http.https://${name}/.sslCAInfo`, caFile],
      [`http.https://${name}/.proxyAuthMethod`, "basic"],
      [`credential.https://${name}.helper`, ""],
      [`credential.https://${name}.helper`, quitHelper],
    ]),
  );
  return entries.length
    ? [...entries, [`credential.http://127.0.0.1:${port}.helper`, ""]]
    : entries;
}

/** gh's hosts.yml entries (the access token) and config.yml (the holder's gh socket). */
export function ghVaultFiles(hosts, { token, socket }) {
  return {
    hosts: Object.fromEntries(
      hosts.map((host) => [host, { oauth_token: token, git_protocol: "https" }]),
    ),
    config: { version: 1, http_unix_socket: socket },
  };
}

/**
 * The CA file git trusts for the broker's hosts. An inherited GIT_SSL_CAINFO would
 * override the scoped sslCAInfo, so with one the session gets <folder>/ca-bundle.pem:
 * the inherited file's certificates and the broker CA, for every host.
 */
export function caBundle({ inherited, caFile, folder }) {
  if (!inherited) return caFile;
  let own = "";
  try {
    own = fs.readFileSync(inherited, "utf8");
  } catch {
    /* An unreadable file trusted nothing before either. */
  }
  const bundle = path.join(folder, "ca-bundle.pem");
  const text = [own, fs.readFileSync(caFile, "utf8")]
    .filter(Boolean)
    .map((part) => (part.endsWith("\n") ? part : `${part}\n`))
    .join("");
  // The session may write its folder: a fresh exclusive temporary name, never a link.
  writePrivateText(bundle, text);
  return bundle;
}

/** The broker holder of a github-sessions/<name> folder (agent-<id>: an agent's shell). */
export const folderHolder = (name) =>
  name.startsWith("agent-") ? `agent:${name.slice("agent-".length)}` : `session:${name}`;

/**
 * The broker's `retain` filter at the server's start: session and agent holders only
 * while their github-sessions folder exists, no `server:` holder (no clone runs yet; one
 * left by a crash would keep a live token), MCP pairs left alone.
 */
export function keepFolderHolders(directory) {
  let names = [];
  try {
    names = fs.readdirSync(directory);
  } catch {
    /* No folders: no session or agent holder stays. */
  }
  const holders = new Set(names.map(folderHolder));
  return (holder) =>
    !holder.startsWith("server:") &&
    (!/^(session|agent):/.test(holder) || holders.has(holder));
}
