import { commitIdentity as identityValue } from "./commit-identity.js";
import { serverMessages } from "../../lib/i18n/de.js";
import { shellQuote } from "../../lib/launch-serialization.js";
import fs from "node:fs";
import path from "node:path";
import os from "node:os";
import { randomUUID } from "node:crypto";
import { fileURLToPath } from "node:url";
import {
  discoverAccessibleRepositories,
  discoveryApiBase,
  validRepositoryComponent,
} from "./repository-discovery.js";
import { cloneEnvironment, runClone, vaultCloneSetup } from "./repository-clone.js";
import {
  checkGithubToken,
  githubApiBase,
  remoteRepositories,
  tokenType,
} from "./github-token-check.js";
import { validRef } from "../ssh/vault-token-wire.js";
import { inside } from "../projects/deletion-paths.js";
import {
  privateDirectory,
  writePrivate,
  readJSON,
  problem,
  nameValue,
} from "../../lib/storage.js";

export function httpsOrigin(value) {
  if (
    typeof value !== "string" ||
    !value ||
    /[\s\\?#]/.test(value) ||
    /[\x00-\x1f\x7f]/.test(value)
  )
    throw problem(serverMessages.repositories.validHttpsHostRequired);
  const source = value.includes("://") ? value : `https://${value}`;
  if (!/^https:\/\/[^/]+\/?$/i.test(source))
    throw problem(serverMessages.repositories.httpsHostRequired);
  let url;
  try {
    url = new URL(source);
  } catch {
    throw problem(serverMessages.repositories.invalidHttpsHost);
  }
  if (url.protocol !== "https:" || url.username || url.password || !url.hostname)
    throw problem(serverMessages.repositories.invalidHttpsHost);
  return url.origin;
}
export function tokenValue(value, optional = false) {
  if (value === undefined && optional) return null;
  if (typeof value !== "string" || value.length > 16384 || /[\x00-\x1f\x7f]/.test(value))
    throw problem(serverMessages.repositories.invalidAccessToken);
  const token = value.trim();
  if (!token && !optional) throw problem(serverMessages.repositories.accessTokenRequired);
  return token || null;
}
function repositoryURL(value, origin) {
  if (
    typeof value !== "string" ||
    !value ||
    value.length > 4096 ||
    /[\s\\\x00-\x1f\x7f]/.test(value)
  )
    throw problem(serverMessages.repositories.repositoryAddressRequired);
  if (
    /^[\w.-]+\/[\w.-]+$/.test(value) &&
    value.split("/").every((part) => part !== "." && part !== "..")
  )
    value = `${origin}/${value}`;
  let url;
  try {
    url = new URL(value);
  } catch {
    throw problem(serverMessages.repositories.invalidRepositoryUrl);
  }
  if (
    url.protocol !== "https:" ||
    url.origin !== origin ||
    url.username ||
    url.password ||
    url.search ||
    url.hash ||
    /[?#]/.test(value) ||
    url.pathname === "/" ||
    /%(?:0[0-9a-f]|1[0-9a-f]|7f)/i.test(url.pathname)
  )
    throw problem(serverMessages.repositories.repositoryHostMismatch);
  return url.href;
}

export class RepositoryStore {
  constructor({
    dataDir,
    home = os.homedir(),
    cloneTimeoutMs = 120000,
    fetchImpl = globalThis.fetch,
  }) {
    this.dataDir = privateDirectory(path.resolve(dataDir));
    this.home = home;
    this.cloneTimeoutMs = Number.isFinite(cloneTimeoutMs)
      ? Math.max(100, Math.min(300000, cloneTimeoutMs))
      : 120000;
    this.closed = false;
    this.activeClones = new Map();
    this.discoveryCache = new Map();
    this.activeDiscoveries = new Map();
    // Aborts token checks still waiting for GitHub when the server stops.
    this.checks = new AbortController();
    this.fetchImpl = fetchImpl;
    // Called after a credential, its host default or a cloned project's selection
    // changes (the Tickets tab's GitHub source reads them; createTicketServices).
    this.onChange = null;
    // The GitHubTokenVault of vault mode (github-token-vault.js), else null.
    this.vault = null;
    // (id, result) => void after a check's result was kept.
    this.onChecked = null;
    // The GitHub broker in vault mode (its git door clones such connections), else null.
    this.broker = null;
    this.file = path.join(this.dataDir, "repositories.json");
    this.secretDir = privateDirectory(path.join(this.dataDir, "repository-secrets"));
    const saved = readJSON(this.file, { credentials: [], projects: [] });
    this.credentials = saved.credentials;
    this.projects = saved.projects;
  }
  save() {
    writePrivate(this.file, {
      credentials: this.credentials,
      projects: this.projects,
    });
  }
  listCredentials() {
    return this.credentials.map((item) => ({
      ...item,
      agentDefault: this.defaultForHost(item.host)?.id === item.id,
    }));
  }
  defaultForHost(host) {
    const entries = this.credentials.filter((item) => item.host === host);
    return entries.find((item) => item.agentDefault === true) || entries[0];
  }
  materializeDefaults() {
    const ids = new Set(
      this.listCredentials()
        .filter((item) => item.agentDefault)
        .map((item) => item.id),
    );
    for (const item of this.credentials) item.agentDefault = ids.has(item.id);
  }
  setAgentDefault(item, value) {
    if (value === true) {
      for (const entry of this.credentials)
        if (entry.host === item.host) entry.agentDefault = false;
    } else if (item.agentDefault) {
      const other = this.credentials.find(
        (entry) => entry.host === item.host && entry.id !== item.id,
      );
      if (other) other.agentDefault = true;
    }
    item.agentDefault = value;
    this.materializeDefaults();
  }
  listProjects() {
    return this.projects.map((item) => ({ ...item }));
  }
  /**
   * Forgets the cloned projects of a deleted folder: those named in `ids` (whatever
   * spelling of the path they were saved under) and those inside `folder`.
   */
  removeProjects(folder, ids = []) {
    const kept = this.projects.filter(
      (item) => !ids.includes(item.id) && !inside(folder, path.resolve(item.path)),
    );
    const removed = this.projects.length - kept.length;
    if (!removed) return 0;
    const before = this.projects;
    this.projects = kept;
    try {
      this.save();
    } catch (error) {
      this.projects = before;
      throw error;
    }
    this.onChange?.();
    return removed;
  }
  credential(id) {
    const item = this.credentials.find((item) => item.id === id);
    if (!item) throw problem(serverMessages.repositories.profileNotFound, 404);
    return item;
  }
  secretFile(id) {
    return path.join(this.secretDir, `${id}.json`);
  }
  /** Server-internal: the saved token of one credential, never routed. */
  token(id) {
    if (!/^[A-Za-z0-9-]{1,64}$/.test(String(id))) return null;
    const token = readJSON(this.secretFile(String(id)), null)?.token;
    return typeof token === "string" && token ? token : null;
  }
  /**
   * Server-internal: `{ token }`, or `{ vaultRefs }` (origin → vault ref) when the token
   * lives in the vault; null when the credential has neither.
   */
  secret(id) {
    if (!/^[A-Za-z0-9-]{1,64}$/.test(String(id))) return null;
    const saved = readJSON(this.secretFile(String(id)), null);
    if (typeof saved?.token === "string" && saved.token) return { token: saved.token };
    const refs = saved?.vaultRefs;
    if (!refs || typeof refs !== "object" || Array.isArray(refs)) return null;
    const entries = Object.entries(refs);
    if (!entries.length || !entries.every(([, ref]) => validRef(ref))) return null;
    return { vaultRefs: Object.fromEntries(entries) };
  }
  /**
   * How a server call to `origin` uses the credential's token: `{ token, fetchImpl }`
   * with the plaintext token, `{ token: null, fetchImpl }` when fetchImpl is the vault's
   * and adds it on the way, null when there is none for `origin`.
   */
  credentialAccess(id, origin) {
    const secret = this.secret(id);
    if (secret?.token) return { token: secret.token, fetchImpl: this.fetchImpl };
    const access = secret?.vaultRefs ? this.vault?.access(id, origin) : null;
    return access ? { token: null, fetchImpl: access.fetchImpl } : null;
  }
  // The secret file as written, to tell whether it changed; null when absent.
  secretText(id) {
    try {
      return fs.readFileSync(this.secretFile(id), "utf8");
    } catch {
      return null;
    }
  }
  // Writes the token, or the marker naming its vault records and the token type, which
  // can no longer be read off a token in the vault.
  writeSecret(item, token, { vaultRefs = null, fileReason = null } = {}) {
    writePrivate(this.secretFile(item.id), vaultRefs ? { vaultRefs } : { token });
    if (vaultRefs) item.tokenType = tokenType(token);
    else delete item.tokenType;
    if (fileReason) item.tokenFileReason = fileReason;
    else delete item.tokenFileReason;
  }
  /**
   * The checked input of a create (no `id`) or of an update of `id`, refused in the
   * order the store answers its errors; writes nothing.
   */
  credentialInput({ name, host, token, agentDefault, commitIdentity } = {}, id = null) {
    const invalidDefault = () => {
      if (agentDefault !== undefined && typeof agentDefault !== "boolean")
        throw problem(serverMessages.repositories.invalidDefaultAgent);
    };
    if (id === null) {
      const identity = identityValue(commitIdentity);
      name = nameValue(name);
      host = httpsOrigin(host);
      token = tokenValue(token);
      invalidDefault();
      return { name, host, token, agentDefault, identity };
    }
    const identity =
      commitIdentity === undefined ? undefined : identityValue(commitIdentity);
    const item = this.credential(id);
    invalidDefault();
    name = nameValue(name);
    host = host === undefined ? item.host : httpsOrigin(host);
    token = tokenValue(token, true);
    return { item, name, host, token, agentDefault, identity };
  }
  createCredential(input, { vaultRefs = null, fileReason = null } = {}) {
    const { name, host, token, agentDefault, identity } = this.credentialInput(input);
    this.materializeDefaults();
    const selected = agentDefault ?? !this.credentials.some((item) => item.host === host);
    const item = {
      id: randomUUID(),
      name,
      host,
      hasSecret: true,
      createdAt: new Date().toISOString(),
      ...(identity ? { commitIdentity: identity } : {}),
    };
    this.writeSecret(item, token, { vaultRefs, fileReason });
    this.credentials.push(item);
    this.setAgentDefault(item, selected);
    this.save();
    this.onChange?.();
    return { ...item };
  }
  updateCredential(id, input, { vaultRefs = null, fileReason = null } = {}) {
    const { item, name, host, token, agentDefault, identity } = this.credentialInput(
      input,
      id,
    );
    this.discoveryCache.delete(id);
    this.materializeDefaults();
    const selected =
      agentDefault ??
      (host === item.host
        ? item.agentDefault
        : !this.credentials.some((entry) => entry.id !== id && entry.host === host));
    if (token) this.writeSecret(item, token, { vaultRefs, fileReason });
    // A check describes one token on one host; a new token or host needs a new one.
    if (token || host !== item.host) delete item.tokenCheck;
    // A host the vault could not reach says nothing about another host.
    if (!token && host !== item.host) delete item.tokenFileReason;
    Object.assign(item, { name, host });
    if (identity) item.commitIdentity = identity;
    else if (identity === null) delete item.commitIdentity;
    this.setAgentDefault(item, selected);
    this.save();
    this.onChange?.();
    return { ...item };
  }
  removeCredential(id) {
    const item = this.credential(id);
    this.discoveryCache.delete(id);
    fs.rmSync(this.secretFile(item.id), { force: true });
    this.credentials = this.credentials.filter((entry) => entry.id !== item.id);
    this.materializeDefaults();
    this.save();
    this.onChange?.();
  }
  /** Checks the saved token against the host's API and keeps the result, never the token. */
  async checkCredential(id, { signal } = {}) {
    if (this.closed) throw problem(serverMessages.common.serverStopping, 503);
    const credential = this.credential(id);
    const before = this.secretText(credential.id);
    const access = this.credentialAccess(
      credential.id,
      new URL(githubApiBase(credential.host)).origin,
    );
    const result = access
      ? await checkGithubToken({
          host: credential.host,
          token: access.token,
          knownType: credential.tokenType ?? null,
          fetchImpl: access.fetchImpl,
          signal: signal
            ? AbortSignal.any([this.checks.signal, signal])
            : this.checks.signal,
          repositories: remoteRepositories(
            credential.host,
            this.projects
              .filter((project) => project.credentialId === credential.id)
              .map((project) => project.url),
          ),
        })
      : {
          state: "invalid",
          error: "tokenMissing",
          checkedAt: new Date().toISOString(),
        };
    // A stopping server or monitor keeps the previous result.
    if (this.closed || signal?.aborted) return null;
    // The profile or its token may have changed while GitHub answered.
    const current = this.credentials.find((item) => item.id === id);
    if (!current || current.host !== credential.host || this.secretText(id) !== before)
      return null;
    current.tokenCheck = result;
    this.save();
    try {
      this.onChecked?.(id, result);
    } catch {
      // A listener never fails a check.
    }
    return this.listCredentials().find((item) => item.id === id);
  }
  async discover({ credentialId, query = "", organization = "", page = "1" } = {}) {
    if (this.closed) throw problem(serverMessages.common.serverStopping, 503);
    const credential = this.credential(credentialId);
    if (typeof query !== "string" || query.length > 200 || /[\x00-\x1f\x7f]/.test(query))
      throw problem(serverMessages.repositories.invalidSearchText);
    if (organization !== "" && !validRepositoryComponent(organization))
      throw problem(serverMessages.repositories.invalidOrganization);
    if (!/^[1-9][0-9]?$/.test(String(page)) || Number(page) > 20)
      throw problem(serverMessages.repositories.invalidPage);
    page = Number(page);
    let cached = this.discoveryCache.get(credential.id);
    if (!cached || cached.expires <= Date.now()) {
      const access = this.credentialAccess(
        credential.id,
        new URL(discoveryApiBase(credential.host)).origin,
      );
      if (!access) throw problem(serverMessages.repositories.profileTokenMissing);
      const controller = new AbortController();
      const signal = AbortSignal.any([controller.signal, AbortSignal.timeout(15000)]);
      const pending = discoverAccessibleRepositories({
        host: credential.host,
        ...access,
        signal,
      });
      cached = { pending, expires: Date.now() + 60000 };
      this.discoveryCache.set(credential.id, cached);
      this.activeDiscoveries.set(pending, controller);
      pending.then(
        () => this.activeDiscoveries.delete(pending),
        () => {
          this.activeDiscoveries.delete(pending);
          if (this.discoveryCache.get(credential.id)?.pending === pending)
            this.discoveryCache.delete(credential.id);
        },
      );
    }
    const data = await cached.pending;
    const search = query.trim().toLowerCase();
    const matches = data.repositories.filter(
      (item) =>
        (!organization || item.owner.toLowerCase() === organization.toLowerCase()) &&
        item.fullName.toLowerCase().includes(search),
    );
    const start = (page - 1) * 50;
    return {
      organizations: data.organizations,
      repositories: matches.slice(start, start + 50),
      total: matches.length,
      page,
      hasMore: start + 50 < matches.length,
      truncated: data.truncated,
    };
  }
  clone(options = {}) {
    if (this.closed)
      return Promise.reject(
        problem(serverMessages.repositories.cloneServiceStopping, 503),
      );
    const controller = new AbortController();
    const pending = this.cloneRepository(options, controller.signal);
    this.activeClones.set(pending, controller);
    pending.then(
      () => this.activeClones.delete(pending),
      () => this.activeClones.delete(pending),
    );
    return pending;
  }
  async close() {
    this.closed = true;
    this.checks.abort();
    const pending = [...this.activeClones.keys(), ...this.activeDiscoveries.keys()];
    for (const controller of this.activeDiscoveries.values()) controller.abort();
    this.discoveryCache.clear();
    for (const controller of this.activeClones.values()) controller.abort();
    // These promises settle only after each clone's catch/finally cleanup.
    await Promise.allSettled(pending);
  }
  async cloneRepository({ credentialId, url, parentDirectory, folderName }, signal) {
    const credential =
      credentialId === undefined || credentialId === null || credentialId === ""
        ? null
        : this.credential(credentialId);
    url = repositoryURL(url, credential?.host || "https://github.com");
    if (
      typeof folderName !== "string" ||
      !folderName.trim() ||
      folderName.length > 200 ||
      folderName === "." ||
      folderName === ".." ||
      /[/\\\x00-\x1f\x7f]/.test(folderName)
    )
      throw problem(serverMessages.repositories.newFolderNameRequired);
    if (
      typeof parentDirectory !== "string" ||
      !parentDirectory.trim() ||
      /[\x00-\x1f\x7f]/.test(parentDirectory)
    )
      throw problem(serverMessages.repositories.targetFolderRequired);
    let parent;
    try {
      const expanded =
        parentDirectory === "~"
          ? this.home
          : parentDirectory.startsWith("~/")
            ? path.join(this.home, parentDirectory.slice(2))
            : parentDirectory;
      parent = fs.realpathSync(path.resolve(expanded));
      if (!fs.statSync(parent).isDirectory()) throw new Error();
    } catch {
      throw problem(serverMessages.repositories.targetParentUnavailable);
    }
    const destination = path.join(parent, folderName);
    // No clone into a folder being deleted (set by the application: DeletionGuard).
    this.startGuard?.(destination);
    let identity;
    let scratch;
    let door = null;
    try {
      try {
        fs.mkdirSync(destination, { mode: 0o700 });
      } catch (error) {
        if (error.code === "EEXIST")
          throw problem(serverMessages.repositories.targetAlreadyExists, 409);
        throw problem(serverMessages.repositories.targetCreateFailed);
      }
      identity = fs.lstatSync(destination);
      scratch = fs.mkdtempSync(path.join(this.dataDir, ".clone-"));
      fs.chmodSync(scratch, 0o700);
      const secret = credential && this.secret(credential.id);
      // A token in the vault clones through the broker's git door, with no helper.
      if (secret?.vaultRefs) door = await vaultCloneSetup(this.broker, credential);
      else if (credential) {
        if (!secret?.token)
          throw problem(serverMessages.repositories.profileTokenMissing);
        writePrivate(path.join(scratch, "credential.json"), {
          host: credential.host,
          token: secret.token,
        });
      }
      const helper = `!${shellQuote(process.execPath)} ${shellQuote(fileURLToPath(new URL("../../git-credential.mjs", import.meta.url)))}`;
      const configs = [
        "credential.helper=",
        ...(credential && !door ? [`credential.helper=${helper}`] : []),
        "credential.useHttpPath=false",
        "credential.interactive=false",
        "core.hooksPath=/dev/null",
        "core.askPass=",
        "init.templateDir=",
        "http.followRedirects=false",
        "http.sslVerify=true",
        "protocol.allow=never",
        "protocol.https.allow=always",
        "submodule.recurse=false",
      ];
      const args = [
        ...configs.flatMap((config) => ["-c", config]),
        "clone",
        "--no-recurse-submodules",
        "--template=",
        "--",
        url,
        destination,
      ];
      await runClone(
        args,
        { cwd: scratch, env: cloneEnvironment(scratch, door?.configs) },
        this.cloneTimeoutMs,
        signal,
      );
      const project = {
        id: randomUUID(),
        name: folderName,
        path: destination,
        url,
        credentialId: credential?.id || null,
        createdAt: new Date().toISOString(),
      };
      this.projects.push(project);
      try {
        this.save();
      } catch {
        this.projects = this.projects.filter((item) => item.id !== project.id);
        throw problem(serverMessages.repositories.clonedProjectSaveFailed);
      }
      this.onChange?.();
      return { ...project };
    } catch (error) {
      // Check ownership again: never remove a pre-existing or replaced path.
      if (identity) {
        try {
          const current = fs.lstatSync(destination);
          if (
            current.dev === identity.dev &&
            current.ino === identity.ino &&
            current.isDirectory()
          )
            fs.rmSync(destination, { recursive: true, force: true });
        } catch {
          /* Already absent or replaced. */
        }
      }
      if (error.status) throw error;
      throw problem(serverMessages.repositories.cloneTargetOrTokenFailed);
    } finally {
      // The holder goes first: a scratch folder that cannot be removed keeps no holder.
      await door?.cleanup().catch(() => {});
      if (scratch) fs.rmSync(scratch, { recursive: true, force: true });
    }
  }
}
