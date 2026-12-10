import { selectedCommitIdentity } from "./commit-identity.js";
import { isMainModule } from "../../lib/is-main-module.js";
import { serverMessages } from "../../lib/i18n/de.js";
import { shellQuote as quote } from "../../lib/launch-serialization.js";
import fs from "node:fs";
import path from "node:path";
import * as toolDetection from "../accounts/account-store.js";
import { addGrant } from "../nono/sandbox-grants.js";
import { githubHelperLocation } from "./github-helper-location.js";
import {
  caBundle,
  folderHolder,
  ghVaultFiles,
  quitHelper,
  vaultGitConfig,
} from "./github-vault-launch.js";
import { problem } from "../../lib/storage.js";
import {
  ensureDir,
  readJson,
  writeJsonAtomic,
} from "../../../vendor/agentbus/core/fsx.js";
import {
  disabledToken,
  gitCredential,
  nativeHost,
  runGitCredentialCommand,
  validId,
} from "./session-git-credential.js";
import { isCodingCli } from "../clis/catalog.js";
import {
  recordedSelection,
  removeSelection,
  saveSelection,
  savedSelection,
} from "./github-selection-store.js";
export { gitCredential, runGitCredentialCommand };
const disabledConfig = "agentpier-disabled";

/**
 * The temporary git configuration that routes HTTPS authentication for each selected
 * host, and its gist.<host>, through AgentPier's helper alone: the owner's helpers
 * for that URL are cleared, ours answers, and the quit helper stops git if ours had no
 * credential. `location` is githubHelperLocation(), the stable entry point across
 * updates. With `session`, the helper finds the session folder through its
 * argument instead of GH_CONFIG_DIR (owner shells and agent shells). Sessions and
 * agent shells (prepareAgent) share it.
 */
export function gitCredentialConfig(selections, location, session = null) {
  const helper = `!${quote(location.node)} ${quote(location.script)} --git-credential${
    session ? ` --session ${quote(session)}` : ""
  }`;
  // gist.<host> serves the host's gists with the same token; without its own
  // entries the owner's global helper would answer from the session's gh folder.
  return selections.flatMap(({ host }) =>
    [host, `gist.${host}`].flatMap((url) =>
      ["", helper, quitHelper].map((value) => [
        `credential.https://${url}.helper`,
        value,
      ]),
    ),
  );
}
// Agent shells (AGENTPIER-129) keep their gh configuration in a session-style folder
// whose name marks it as an agent's, so the helper, sync() and rotation apply alike.
export const agentFolderName = (agentId) => `agent-${agentId}`;
export const agentShellFile = "shell-env.sh";

// Read access in an agent's shell (AGENTPIER-211): git rewrites pushes to the
// profile's host, over HTTPS or SSH, to this scheme, and the remote helper of that
// name in the folder's bin/ (on the agent's PATH) refuses them with the reason.
// Fetch, clone and pull keep their URLs. Best effort, not a sandbox: the shell runs
// as the owner, and an explicit remote pushurl or the agent's own git config can
// bypass the rewrite.
const readOnlyScheme = "agentpier-read-only";
export const readOnlyHelperFile = `git-remote-${readOnlyScheme}`;
export const readOnlyPushMessage =
  "AgentPier: this agent has Read access to GitHub; pushing is not allowed. Ask the owner for Read and write.";
const readOnlyHelper = `#!/bin/sh\n# Written by AgentPier: this agent's GitHub access is Read.\nprintf '%s\\n' ${quote(
  readOnlyPushMessage,
)} >&2\nexit 1\n`;

/** The git configuration that refuses pushes to `host` (and its gists) for Read. */
export function readOnlyPushConfig(host) {
  return [
    [host, [`https://${host}/`, `git@${host}:`, `ssh://git@${host}/`]],
    [`gist.${host}`, [`https://gist.${host}/`]],
  ].flatMap(([base, prefixes]) =>
    prefixes.map((prefix) => [`url.${readOnlyScheme}://${base}/.pushInsteadOf`, prefix]),
  );
}

const writeAtomic = (file, content, mode) => {
  const temporary = `${file}.${process.pid}.tmp`;
  fs.writeFileSync(temporary, content, { mode });
  fs.chmodSync(temporary, mode);
  fs.renameSync(temporary, file);
};

const tokenKeys = [
  "GH_TOKEN",
  "GITHUB_TOKEN",
  "GH_ENTERPRISE_TOKEN",
  "GITHUB_ENTERPRISE_TOKEN",
  "GH_HOST",
  "GH_REPO",
  "GH_DEBUG",
];
export class GithubCredentials {
  /**
   * `broker` (a GithubBroker; null: file mode) serves connections whose token is in the
   * key vault; the vault wiring sets it (github-vault-wiring.js). `environment` is the
   * server's own, which agent shells inherit (their GIT_SSL_CAINFO).
   */
  constructor({
    dataDir,
    repositories,
    resolveGh,
    helperLocation,
    broker = null,
    log = console,
    environment = process.env,
  } = {}) {
    this.dataDir = fs.realpathSync(dataDir);
    this.directory = path.join(this.dataDir, "github-sessions");
    this.repositories = repositories;
    this.broker = broker;
    this.log = log;
    this.environment = environment;
    this.helperLocation = helperLocation || (() => githubHelperLocation());
    this.resolveGh =
      resolveGh ||
      ((env) =>
        toolDetection
          .detectUtilities?.(env)
          ?.find((tool) => tool.id === "gh" && tool.installed)?.path || null);
  }
  folder(id) {
    if (!validId(id)) throw problem(serverMessages.common.invalidSessionId);
    return path.join(this.directory, id);
  }
  selections(cwd) {
    const selected = new Map();
    const entries = this.repositories.listCredentials();
    for (const entry of entries) {
      const host = nativeHost(entry.host);
      if (host && entry.agentDefault) selected.set(host, entry.id);
    }
    const candidates = this.repositories
      .listProjects()
      .flatMap((project) => {
        try {
          const root = fs.realpathSync(project.path);
          return cwd === root || cwd.startsWith(root + path.sep)
            ? [{ ...project, canonical: root }]
            : [];
        } catch {
          return [];
        }
      })
      .sort((a, b) => b.canonical.length - a.canonical.length);
    const project = candidates[0];
    if (project) {
      const entry = entries.find((item) => item.id === project.credentialId);
      let projectHost;
      try {
        projectHost = new URL(project.url).origin;
      } catch {}
      const host = entry && entry.host === projectHost && nativeHost(entry.host);
      if (host) selected.set(host, entry.id);
    }
    return [...selected].map(([host, credentialId]) => ({
      host,
      credentialId,
    }));
  }
  // Whether the connection's token is in the key vault and a broker serves it.
  inVault(credentialId) {
    return Boolean(this.broker && this.repositories.secret?.(credentialId)?.vaultRefs);
  }
  // hosts.yml and config.yml: a file token as it is; for a token in the vault the access
  // token of the folder's holder and its gh socket, or the disabled token without one.
  write(folder, selections) {
    const hosts = {};
    const vaultHosts = [];
    const entries = this.repositories.listCredentials();
    for (const selection of selections) {
      hosts[selection.host] = {
        oauth_token: disabledToken,
        git_protocol: "https",
      };
      const entry = entries.find((item) => item.id === selection.credentialId);
      if (!entry || nativeHost(entry.host) !== selection.host) continue;
      if (this.inVault(entry.id)) {
        vaultHosts.push(selection.host);
        continue;
      }
      try {
        const secret = readJson(this.repositories.secretFile(entry.id));
        if (
          typeof secret.token !== "string" ||
          !secret.token ||
          secret.token.length > 16384 ||
          /[\x00-\x1f\x7f]/.test(secret.token)
        )
          continue;
        hosts[selection.host] = {
          oauth_token: secret.token,
          git_protocol: "https",
        };
      } catch {
        /* Missing or replaced secrets revoke this session copy. */
      }
    }
    const holder = folderHolder(path.basename(folder));
    const token = vaultHosts.length ? this.broker?.token(holder) : null;
    const socket = token && this.broker.socket(holder);
    let config = { version: 1 };
    if (socket) {
      const files = ghVaultFiles(vaultHosts, { token, socket });
      Object.assign(hosts, files.hosts);
      config = files.config;
    }
    writeJsonAtomic(path.join(folder, "hosts.yml"), hosts);
    // Native schema version prevents automatic migration and username API calls.
    writeJsonAtomic(path.join(folder, "config.yml"), config);
  }
  /**
   * The broker side of a launch: the holder's access token with a grant for every
   * selected host (`sandboxed` as the launch runs), when a running broker serves at least
   * one of them, else the holder is revoked and null. `{ token, socket, hosts }`, where
   * `hosts` are the hosts in the vault.
   */
  async brokerSession(id, selections, sandboxed) {
    if (!this.broker) return null;
    const holder = folderHolder(id);
    let hosts = selections.filter((s) => this.inVault(s.credentialId)).map((s) => s.host);
    if (hosts.length && !this.broker.port) {
      this.log?.warn?.(
        "GitHub broker is not running yet: a session or agent shell starts without its GitHub connections in the key vault.",
      );
      hosts = [];
    }
    if (!hosts.length) {
      await this.broker.revoke(holder);
      return null;
    }
    const granted = Object.fromEntries(selections.map((s) => [s.host, s.credentialId]));
    const { token, socket } = await this.broker.issue(holder, {
      hosts: granted,
      sandboxed: Boolean(sandboxed),
    });
    return { token, socket, hosts };
  }
  // `sandboxed`: the launch runs in the nono sandbox (the broker's gh door then passes
  // granted hosts only).
  async prepare({
    id,
    account,
    cwd,
    launch,
    purpose,
    replace = false,
    sandboxed = false,
  } = {}) {
    // Login sessions only sign a CLI in.
    if (purpose === "login" || !(isCodingCli(account?.tool) || account?.tool === "shell"))
      return launch;
    const canonical = fs.realpathSync(cwd);
    const selections = this.selections(canonical);
    // A shell is the owner's own terminal: gh keeps the owner's login and git keeps
    // the owner's helpers, except for hosts with a selected profile, whose helper
    // finds the session folder through its argument instead of GH_CONFIG_DIR.
    const shell = account.tool === "shell";
    if (shell && !selections.length) return launch;
    const folder = this.folder(id);
    ensureDir(this.directory);
    if (fs.existsSync(folder) && !replace)
      throw problem(serverMessages.repositories.sessionConfigAlreadyExists, 409);
    if (replace) fs.rmSync(folder, { recursive: true, force: true });
    ensureDir(folder);
    const env = { ...launch.env };
    if (!shell) {
      for (const key of tokenKeys) delete env[key];
      // Always the session folder, even without a selected connection: an empty
      // hosts.yml keeps native gh logged out instead of using the owner's login.
      env.GH_CONFIG_DIR = folder;
      env.PATH = [
        ...(env.PATH || "").split(path.delimiter),
        path.join(this.dataDir, "clis/gh/bin"),
      ]
        .filter((value, index, items) => value && items.indexOf(value) === index)
        .join(path.delimiter);
    }
    // The folder's copy serves the git helper; sync() acts on the server's own.
    writeJsonAtomic(path.join(folder, "selection.json"), { id, selections });
    saveSelection(this.dataDir, id, selections);
    const vault = await this.brokerSession(id, selections, sandboxed);
    this.write(folder, selections);
    const gh = !shell && this.resolveGh(env);
    if (gh) {
      env.PATH = [path.dirname(gh), ...(env.PATH || "").split(path.delimiter)]
        .filter((value, index, items) => value && items.indexOf(value) === index)
        .join(path.delimiter);
    }
    const location = this.helperLocation();
    {
      let count = Number(env.GIT_CONFIG_COUNT || 0);
      if (!Number.isSafeInteger(count) || count < 0 || count > 256)
        throw problem(serverMessages.repositories.invalidTemporaryGitConfig);
      // Hosts in the vault go through the broker's git door, the others through our
      // helper. An inherited GIT_SSL_CAINFO would override the door's CA: a bundle of
      // both takes its place.
      if (vault) {
        vault.ca = caBundle({
          inherited: env.GIT_SSL_CAINFO,
          caFile: this.broker.caFile,
          folder,
        });
        if (env.GIT_SSL_CAINFO) env.GIT_SSL_CAINFO = vault.ca;
      }
      const viaBroker = new Set(vault?.hosts);
      for (const [key, value] of [
        ...gitCredentialConfig(
          selections.filter((s) => !viaBroker.has(s.host)),
          location,
          shell ? folder : null,
        ),
        ...(vault
          ? vaultGitConfig(vault.hosts, {
              port: this.broker.port,
              token: vault.token,
              caFile: vault.ca,
            })
          : []),
      ]) {
        env[`GIT_CONFIG_KEY_${count}`] = key;
        env[`GIT_CONFIG_VALUE_${count}`] = value;
        count++;
      }
      const identity = selectedCommitIdentity(this.repositories, canonical, selections);
      if (identity) {
        for (const [key, value] of [
          ["user.name", identity.name],
          ["user.email", identity.email],
        ]) {
          env[`GIT_CONFIG_KEY_${count}`] = key;
          env[`GIT_CONFIG_VALUE_${count}`] = value;
          count++;
        }
        env.GIT_AUTHOR_NAME = env.GIT_COMMITTER_NAME = identity.name;
        env.GIT_AUTHOR_EMAIL = env.GIT_COMMITTER_EMAIL = identity.email;
      }
      env.GIT_CONFIG_COUNT = String(count);
    }
    // git runs the credential helper as a node subprocess, and native gh reads the
    // session folder holding config.yml, selection.json and hosts.yml. With the broker:
    // the CA git trusts, gh's own socket (never the folder of every holder's socket)
    // and the git door's port for a sandbox that blocks the network.
    const prepared = vault
      ? {
          ...launch,
          env,
          openPorts: [...new Set([...(launch.openPorts || []), this.broker.port])],
        }
      : { ...launch, env };
    return [
      { access: "allow", path: folder },
      ...location.reads.map((target) => ({ access: "read", path: target })),
      ...(vault ? [{ access: "read", path: vault.ca }] : []),
      ...(vault && !shell ? [{ access: "socket", path: vault.socket }] : []),
    ].reduce((granted, grant) => addGrant(granted, grant), prepared);
  }
  /**
   * An agent shell's GitHub folder (AGENTPIER-129): the session layout for one
   * selected profile, plus `bin/`, the marker the exec wrapper finds on the agent's
   * PATH (exec-shell.js), and `shell-env.sh`, which the wrapper sources. That file
   * names the folder and the git helper; the token stays in hosts.yml, which only gh
   * and the helper read. A connection whose token is in the key vault goes through the
   * broker instead (holder `agent:<id>`, not sandboxed: agents do not run under nono):
   * git through its door with the access token, gh through the agent's socket; no
   * GitHub token is written. With `level` "read", git refuses pushes to the host
   * (readOnlyPushConfig); anything else is Read and write. Returns the marker
   * directory, or null for a profile whose host native gh cannot address (the
   * folder is removed then).
   */
  async prepareAgent(agentId, credentialId, level = "read") {
    const id = agentFolderName(agentId);
    const folder = this.folder(id);
    const entry = this.repositories.listCredentials().find((c) => c.id === credentialId);
    const host = entry && nativeHost(entry.host);
    if (!host) {
      await this.discardAgent(agentId);
      return null;
    }
    const selections = [{ host, credentialId }];
    ensureDir(this.directory);
    ensureDir(folder);
    ensureDir(path.join(folder, "bin"));
    writeJsonAtomic(path.join(folder, "config.yml"), { version: 1 });
    writeJsonAtomic(path.join(folder, "selection.json"), { id, selections });
    saveSelection(this.dataDir, id, selections);
    const vault = await this.brokerSession(id, selections, false);
    this.write(folder, selections);
    // An inherited GIT_SSL_CAINFO would override the door's CA in the agent's shell: a
    // bundle of both takes its place there, as for sessions.
    const inheritedCa = vault && this.environment.GIT_SSL_CAINFO;
    const caFile =
      vault && caBundle({ inherited: inheritedCa, caFile: this.broker.caFile, folder });
    const config = vault
      ? vaultGitConfig(vault.hosts, {
          port: this.broker.port,
          token: vault.token,
          caFile,
        })
      : gitCredentialConfig(selections, this.helperLocation(), folder);
    const identity = selectedCommitIdentity(this.repositories, folder, selections);
    if (identity)
      config.push(["user.name", identity.name], ["user.email", identity.email]);
    const readOnly = level !== "write";
    const helper = path.join(folder, "bin", readOnlyHelperFile);
    if (readOnly) {
      config.push(...readOnlyPushConfig(host));
      writeAtomic(helper, readOnlyHelper, 0o700);
    } else fs.rmSync(helper, { force: true });
    const lines = [
      "# Written by AgentPier for this agent's shell; it holds no GitHub token.",
      `export GH_CONFIG_DIR=${quote(folder)}`,
      "export GH_NO_UPDATE_NOTIFIER=1 GH_PROMPT_DISABLED=1 GIT_TERMINAL_PROMPT=0",
      `unset ${tokenKeys.join(" ")}`,
      ...(inheritedCa ? [`export GIT_SSL_CAINFO=${quote(caFile)}`] : []),
      // gh defaults to github.com; an Enterprise profile names its host.
      ...(host === "github.com" ? [] : [`export GH_HOST=${quote(host)}`]),
      ...config.flatMap(([key, value], index) => [
        `export GIT_CONFIG_KEY_${index}=${quote(key)}`,
        `export GIT_CONFIG_VALUE_${index}=${quote(value)}`,
      ]),
      `export GIT_CONFIG_COUNT=${config.length}`,
      ...(identity
        ? [
            `export GIT_AUTHOR_NAME=${quote(identity.name)} GIT_COMMITTER_NAME=${quote(identity.name)}`,
            `export GIT_AUTHOR_EMAIL=${quote(identity.email)} GIT_COMMITTER_EMAIL=${quote(identity.email)}`,
          ]
        : []),
    ];
    writeAtomic(path.join(folder, agentShellFile), `${lines.join("\n")}\n`, 0o600);
    return this.agentMarker(agentId);
  }
  /** The PATH marker of an agent shell's GitHub folder (it may not exist). */
  agentMarker(agentId) {
    return path.join(this.folder(agentFolderName(agentId)), "bin");
  }
  /**
   * Removes an agent shell's GitHub folder, its broker access token and gh socket;
   * nothing when there is none.
   */
  async discardAgent(agentId) {
    const id = agentFolderName(agentId);
    const folder = this.folder(id);
    try {
      if (fs.lstatSync(folder).isDirectory())
        fs.rmSync(folder, { recursive: true, force: true });
    } catch {
      /* Absent. */
    }
    removeSelection(this.dataDir, id);
    await this.broker?.revoke(folderHolder(id));
  }
  /** The agent ids that have a GitHub folder now. */
  agentFolders() {
    try {
      return fs
        .readdirSync(this.directory)
        .filter((name) => name.startsWith("agent-") && validId(name))
        .map((name) => name.slice("agent-".length));
    } catch {
      return [];
    }
  }
  disable(folder) {
    // Metadata is no longer trustworthy. First make native gh reject this config,
    // then remove every cached credential; retain only inert host placeholders.
    // A non-mapping root is rejected by every gh release as an invalid config file;
    // an unknown schema version stopped working once gh 2.101 retired migrations.
    ensureDir(folder);
    writeJsonAtomic(path.join(folder, "config.yml"), disabledConfig);
    let previous = {};
    try {
      previous = readJson(path.join(folder, "hosts.yml"));
    } catch {}
    const hosts = {};
    if (previous && typeof previous === "object")
      for (const host of Object.keys(previous))
        if (nativeHost(`https://${host}`) === host)
          hosts[host] = { oauth_token: disabledToken, git_protocol: "https" };
    writeJsonAtomic(path.join(folder, "hosts.yml"), hosts);
  }
  async sync() {
    let names;
    try {
      ensureDir(this.directory);
      names = fs.readdirSync(this.directory);
    } catch (error) {
      throw problem(serverMessages.repositories.sessionConfigUnavailable, 409);
    }
    let failed = false;
    for (const id of names) {
      if (!validId(id)) continue;
      const folder = this.folder(id);
      try {
        const stat = fs.lstatSync(folder);
        if (stat.isSymbolicLink() || !stat.isDirectory()) continue;
      } catch {
        continue;
      }
      // Never the folder's selection.json, which the session itself may write.
      const record =
        savedSelection(this.dataDir, id) ??
        recordedSelection(this.dataDir, id, (cwd) => this.selections(cwd));
      try {
        if (record) this.write(folder, record.selections);
        else this.disable(folder);
      } catch {
        failed = true;
      }
    }
    if (failed) throw problem(serverMessages.repositories.sessionConfigUpdateFailed, 409);
  }

  /** The session's selected profiles with their last token check, without tokens. */
  status(id) {
    const record = validId(id) ? savedSelection(this.dataDir, id) : null;
    if (!record) return { configured: false, hosts: [] };
    const entries = this.repositories.listCredentials();
    return {
      configured: true,
      hosts: record.selections.slice(0, 100).map(({ host, credentialId }) => {
        const entry = entries.find(
          (item) => item.id === credentialId && nativeHost(item.host) === host,
        );
        return {
          host,
          ...(entry ? { credentialId, name: entry.name } : {}),
          tokenState: entry ? entry.tokenCheck?.state || null : "removed",
        };
      }),
    };
  }

  async discard(id) {
    const folder = this.folder(id);
    try {
      const stat = fs.lstatSync(folder);
      if (stat.isSymbolicLink() || !stat.isDirectory()) return;
      fs.rmSync(folder, { recursive: true, force: true });
    } catch (error) {
      if (error.code !== "ENOENT")
        throw problem(serverMessages.repositories.sessionConfigRemoveFailed, 409);
    } finally {
      removeSelection(this.dataDir, id);
      // The session's access token and gh socket go with it.
      await this.broker?.revoke(folderHolder(id));
    }
  }
}
if (isMainModule(import.meta.url) && process.argv[2] === "--git-credential") {
  // Sessions configured before the helper moved to server/github-credentials.js.
  await runGitCredentialCommand();
}
