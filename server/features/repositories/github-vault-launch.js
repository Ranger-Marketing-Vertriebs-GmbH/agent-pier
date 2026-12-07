// Launch wiring of GitHub connections whose tokens are in the key vault.
import { createHash } from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { physicalPath } from "../ssh/ssh-root.js";
import { githubOrigins } from "./github-token-vault.js";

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
 * token, the CA that signs the door's certificates and no credential helper (the door
 * adds the token). Scoped to those hosts; every other remote keeps the user's setup.
 */
export function vaultGitConfig(hosts, { port, token, caFile }) {
  return hosts.flatMap((host) =>
    gitHosts(host).flatMap((name) => [
      [`http.https://${name}/.proxy`, `http://x:${token}@127.0.0.1:${port}`],
      [`http.https://${name}/.sslCAInfo`, caFile],
      [`http.https://${name}/.proxyAuthMethod`, "basic"],
      [`credential.https://${name}.helper`, ""],
    ]),
  );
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
  const temporary = `${bundle}.${process.pid}.tmp`;
  fs.writeFileSync(temporary, text, { mode: 0o600 });
  fs.renameSync(temporary, bundle);
  return bundle;
}

/** The broker holder of a github-sessions/<name> folder (agent-<id>: an agent's shell). */
export const folderHolder = (name) =>
  name.startsWith("agent-") ? `agent:${name.slice("agent-".length)}` : `session:${name}`;

/**
 * A `retain` filter for the broker: session and agent holders only while their
 * github-sessions folder exists; other holders (MCP pairs, the server) are left alone.
 */
export function keepFolderHolders(directory) {
  let names = [];
  try {
    names = fs.readdirSync(directory);
  } catch {
    /* No folders: no session or agent holder stays. */
  }
  const holders = new Set(names.map(folderHolder));
  return (holder) => !/^(session|agent):/.test(holder) || holders.has(holder);
}
