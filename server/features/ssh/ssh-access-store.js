import { serverMessages } from "../../lib/i18n/de.js";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { randomUUID } from "node:crypto";
import {
  privateDirectory,
  writePrivate,
  readJSON,
  problem,
  nameValue,
} from "../../lib/storage.js";
import {
  endpoint,
  validateFields,
  publicKeyValue,
  fingerprint,
  runOpenSsh,
  processOptions,
} from "./ssh-keys.js";

import { SshKeyStore } from "./ssh-key-store.js";
import { SshPasswordStore } from "./ssh-password-store.js";
import { sshProblem, vaultUnreachable } from "./ssh-errors.js";
import { createKeyBackend } from "./key-backend.js";
import { createPasswordBackend } from "./password-backend.js";
import {
  drainPasswordRemovals,
  queuePasswordRemoval,
} from "./vault-password-removals.js";
import { identityFileArgs } from "./ssh-identity-args.js";
import { sshClientArgs } from "./ssh-client-args.js";
import { accessCallAgent } from "./ssh-call-agent.js";
import { legacyAlgorithmsValue, usesLegacyAlgorithms } from "./ssh-legacy-algorithms.js";
import { interactiveShellValue, usesInteractiveShell } from "./ssh-interactive-shell.js";
import { runInteractiveSsh } from "./ssh-interactive-run.js";
import { testConnection } from "./ssh-connection-test.js";
import { SshTestResults } from "./ssh-test-results.js";
import {
  connectionRevision,
  isSftp,
  passwordState,
  passwordBinding,
  sftpFields,
  updateSftp,
  sftpConnection,
  relayLogins,
  beforeDrain,
  testSftp,
} from "./sftp-host-access.js";

export class SshAccessStore {
  constructor({
    dataDir,
    catalog,
    run = runOpenSsh,
    runConsole = runInteractiveSsh,
    keyBackend = createKeyBackend({ dataDir }),
    passwordBackend,
    log = console,
    agentHome = os.homedir(),
  }) {
    this.log = log;
    this.dataDir = dataDir;
    // Where vault mode's call agents listen (ssh-call-agent.js); tests pass a short one.
    this.agentHome = agentHome;
    this.catalog = catalog;
    // Where the managed private keys live (key-backend.js).
    this.keyBackend = keyBackend;
    this.root = path.join(path.resolve(dataDir), "ssh");
    this.keys = path.join(this.root, "keys");
    if (catalog || !fs.existsSync(path.join(this.root, "catalog.json"))) {
      privateDirectory(this.root);
      privateDirectory(this.keys);
    }
    this.file = path.join(this.root, "accesses.json");
    this.run = run;
    this.runConsole = runConsole;
    this.updates = new Map();
    this.passwords = new SshPasswordStore({ root: this.root });
    // Where SFTP passwords live (password-backend.js); vault mode follows the keys.
    this.passwordBackend =
      passwordBackend ??
      createPasswordBackend({ dataDir, keyBackend, passwords: this.passwords });
    // The drain of queued vault password removals the last commit started, and what
    // runs first (session configs take the new relay login, ssh-session-agents.js).
    this.passwordDrain = Promise.resolve();
    this.beforePasswordDrain = null;
    this.beforePasswordDrainMs = 10_000;
    // Access id -> revision found neither as a file nor in the vault (vault-status.js).
    this.missingPasswords = new Map();
    this.testResults = new SshTestResults({ root: this.root });
    this.keyStore = new SshKeyStore({
      root: this.root,
      catalog,
      run,
      accesses: () => this.raw(),
      migrate: () => this.migrate(),
      keyBackend,
    });
  }
  // SSH rows live in `hosts`, SFTP rows in `sftpHosts`: older releases read only SSH.
  raw() {
    const current = this.catalog
      ? this.catalog.read()
      : readJSON(path.join(this.root, "catalog.json"), null);
    if (!current) return readJSON(this.file, []);
    return [...(current.hosts || []), ...(current.sftpHosts || [])];
  }
  save(rows) {
    this.keyStore.assertWriter();
    if (!this.catalog) return writePrivate(this.file, rows);
    this.catalog.replacePart(
      "hosts",
      rows.filter((row) => !isSftp(row)),
    );
    this.catalog.replacePart("sftpHosts", rows.filter(isSftp));
  }
  row(id) {
    const row = this.raw().find((item) => item.id === id);
    if (!row) throw problem(serverMessages.ssh.accessNotFound, 404);
    return row;
  }
  migrate() {
    if (this.catalog || fs.existsSync(path.join(this.root, "catalog.json"))) return;
    const accesses = readJSON(this.file, []);
    if (!accesses.some((access) => !access.keyId)) return;
    try {
      writePrivate(this.file, this.keyStore.migrateAccesses(accesses));
    } catch {
      throw problem(serverMessages.ssh.migrationFailed, 503);
    }
  }
  list() {
    this.migrate();
    return this.raw().map((value) => this.project(value));
  }
  project({
    id,
    name,
    host,
    port,
    username,
    keyId,
    hostKey,
    hostFingerprint,
    createdAt,
    updatedAt,
    projectId = null,
    trustSource,
    type = "ssh",
    auth,
    remoteRoot = null,
    credentialRevision,
    legacyAlgorithms,
    interactiveShell,
  }) {
    const sftp = type === "sftp";
    const key = keyId ? this.projectKey(keyId, sftp) : null;
    return {
      id,
      name,
      host,
      port,
      username,
      keyId: keyId ?? null,
      keyName: key?.name ?? null,
      publicKey: key?.publicKey ?? null,
      fingerprint: key?.fingerprint ?? null,
      hostKey,
      hostFingerprint,
      createdAt,
      // The last edit; hosts never edited (or edited before it was kept) have none.
      ...(typeof updatedAt === "string" ? { updatedAt } : {}),
      projectId,
      ...(["existing", "provider", "user"].includes(trustSource) ? { trustSource } : {}),
      type: sftp ? "sftp" : "ssh",
      auth: sftp ? auth : "key",
      remoteRoot: sftp ? remoteRoot : null,
      ...passwordState(this, { id, type, auth, credentialRevision }),
      legacyAlgorithms: usesLegacyAlgorithms({ type, legacyAlgorithms }),
      interactiveShell: usesInteractiveShell({ type, interactiveShell }),
      ...(key?.missing ? { keyMissing: true } : {}),
    };
  }
  // An older release may delete a key only SFTP hosts use; that host degrades alone.
  projectKey(keyId, sftp) {
    try {
      return this.keyStore.get(keyId);
    } catch (error) {
      if (!sftp || error.status !== 404) throw error;
      return { missing: true, name: null, publicKey: null, fingerprint: null };
    }
  }
  get(id) {
    const access = this.list().find((item) => item.id === id);
    if (!access) throw problem(serverMessages.ssh.accessNotFound, 404);
    return access;
  }
  directory(id) {
    if (typeof id !== "string" || !/^[0-9a-f-]{36}$/.test(id))
      throw problem(serverMessages.ssh.accessNotFound, 404);
    return path.join(this.keys, id);
  }
  knownHosts(access) {
    const host = access.port === 22 ? access.host : `[${access.host}]:${access.port}`;
    const file = path.join(this.directory(access.id), "known_hosts");
    fs.writeFileSync(file, `${host} ${access.hostKey}\n`, { mode: 0o600 });
    fs.chmodSync(file, 0o600);
  }
  async create(input = {}) {
    this.keyStore.assertWriter();
    if (this.catalog) return this.catalog.run(() => this.createAccess(input));
    return this.createAccess(input);
  }
  async createAccess(input) {
    validateFields(input, [
      "name",
      "host",
      "port",
      "username",
      "hostKey",
      "privateKey",
      "keyId",
      "projectId",
      "type",
      "auth",
      "password",
      "remoteRoot",
      "legacyAlgorithms",
      "interactiveShell",
    ]);
    const legacy = legacyAlgorithmsValue(input.legacyAlgorithms);
    const interactive = interactiveShellValue(input.interactiveShell);
    if (input.keyId !== undefined && input.privateKey !== undefined)
      throw problem(serverMessages.ssh.chooseOneKey);
    const sftp = sftpFields(this, input);
    const selected = input.keyId === undefined ? null : this.keyStore.get(input.keyId);
    if (selected && selected.projectId !== (input.projectId ?? null))
      throw problem(serverMessages.ssh.keyInOtherProject, 409);
    const name = nameValue(input.name);
    const target = endpoint(input);
    if (!target.username) throw problem(serverMessages.ssh.invalidUsername);
    const hostKey = publicKeyValue(input.hostKey);
    const hostFingerprint = await fingerprint(hostKey, this.root, this.run);
    const id = randomUUID();
    const directory = privateDirectory(this.directory(id));
    try {
      const key =
        sftp?.auth === "password"
          ? null
          : selected ||
            (await this.keyStore.create({
              name,
              projectId: input.projectId ?? null,
              ...(input.privateKey === undefined ? {} : { privateKey: input.privateKey }),
            }));
      if (key) this.keyStore.get(key.id);
      const access = {
        id,
        name,
        ...target,
        keyId: key?.id ?? null,
        hostKey,
        hostFingerprint,
        createdAt: new Date().toISOString(),
        projectId: input.projectId ?? null,
        ...(sftp && {
          type: "sftp",
          auth: sftp.auth,
          remoteRoot: sftp.remoteRoot,
          credentialRevision: randomUUID(),
        }),
        ...(legacy && { legacyAlgorithms: true }),
        ...(interactive && { interactiveShell: true }),
      };
      if (sftp?.password !== undefined) {
        const backend = this.passwordBackend;
        let location = null;
        // A new access: nothing of it is in use, so its files go even when the vault
        // does not answer; the vault's record is then queued for a later drain.
        this.catalog.afterRollback(async () => {
          try {
            if (backend.mode === "vault" && location !== "file")
              await this.removeOrQueue(id, {});
          } finally {
            this.passwords.removeHost(id);
          }
        });
        location = await backend.put(
          passwordBinding(access, access.credentialRevision),
          sftp.password,
        );
        this.catalog.afterCommit(() => backend.settle(id));
      }
      if (!this.catalog) this.knownHosts(access);
      else
        this.catalog.afterRollback(() =>
          fs.rmSync(directory, { recursive: true, force: true }),
        );
      this.save([...this.raw(), access]);
      return this.project(access);
    } catch (error) {
      fs.rmSync(directory, { recursive: true, force: true });
      if (error.status) throw error;
      throw problem(serverMessages.ssh.accessSaveFailed);
    }
  }
  update(id, input = {}) {
    this.keyStore.assertWriter();
    if (this.catalog)
      return this.catalog
        .run(() => this.updateAccess(id, input))
        .then((result) => this.drained(result));
    const previous = this.updates.get(id) || Promise.resolve();
    const operation = previous.catch(() => {}).then(() => this.updateAccess(id, input));
    this.updates.set(id, operation);
    return operation.finally(() => {
      if (this.updates.get(id) === operation) this.updates.delete(id);
    });
  }
  async updateAccess(id, input) {
    validateFields(input, [
      "name",
      "host",
      "port",
      "username",
      "hostKey",
      "keyId",
      "type",
      "auth",
      "password",
      "remoteRoot",
      "legacyAlgorithms",
      "interactiveShell",
    ]);
    const legacy = legacyAlgorithmsValue(input.legacyAlgorithms);
    const interactive = interactiveShellValue(input.interactiveShell);
    const {
      type,
      auth: _auth,
      remoteRoot: _root,
      hasPassword: _has,
      legacyAlgorithms: wasLegacy,
      interactiveShell: wasInteractive,
      ...previous
    } = this.get(id);
    if (input.type !== undefined && input.type !== type)
      throw problem(serverMessages.ssh.hostTypeFixed, 409);
    if (type === "sftp") return updateSftp(this, id, input, previous);
    if (input.password !== undefined)
      throw problem(serverMessages.ssh.passwordNotAllowed);
    if (input.remoteRoot !== undefined || (input.auth ?? "key") !== "key")
      throw problem(serverMessages.ssh.invalidAccessFields);
    const keyId =
      input.keyId === undefined ? previous.keyId : this.keyStore.get(input.keyId).id;
    if (this.keyStore.get(keyId).projectId !== previous.projectId)
      throw problem(serverMessages.ssh.keyInOtherProject, 409);
    const target = endpoint({ ...previous, ...input });
    if (!target.username) throw problem(serverMessages.ssh.invalidUsername);
    if (
      (target.host !== previous.host || target.port !== previous.port) &&
      input.hostKey === undefined
    )
      throw problem(serverMessages.ssh.confirmChangedHostKey);
    const hostKey = publicKeyValue(input.hostKey ?? previous.hostKey);
    const access = {
      ...previous,
      keyId,
      ...target,
      name: input.name === undefined ? previous.name : nameValue(input.name),
      hostKey,
      hostFingerprint: await fingerprint(hostKey, this.root, this.run),
      updatedAt: new Date().toISOString(),
      ...((legacy ?? wasLegacy) && { legacyAlgorithms: true }),
      ...((interactive ?? wasInteractive) && { interactiveShell: true }),
    };
    // A concurrent deletion must not resurrect a deleted access.
    this.get(id);
    this.keyStore.get(keyId);
    if (!this.catalog) this.knownHosts(access);
    this.save(this.raw().map((item) => (item.id === id ? access : item)));
    return this.project(access);
  }
  remove(id) {
    this.keyStore.assertWriter();
    if (this.catalog)
      return this.catalog
        .run(() => this.removeAccess(id))
        .then((result) => this.drained(result));
    return this.removeAccess(id);
  }
  removeAccess(id) {
    const { type } = this.get(id);
    this.save(this.raw().filter((item) => item.id !== id));
    if (this.catalog) {
      this.catalog.tombstone(id);
      this.catalog.afterCommit(() => this.cleanupAccess(id));
      if (type !== "sftp") return;
      if (this.passwordBackend.mode !== "vault")
        this.catalog.afterCommit(() => this.passwords.removeHost(id));
      else this.removePasswordsAfterCommit(id);
    } else this.cleanupAccess(id);
  }
  /**
   * Vault mode, inside a transaction: queues the access for reconciling its password
   * records with the catalog and drains the queue after the commit
   * (vault-password-removals.js).
   */
  removePasswordsAfterCommit(accessId) {
    queuePasswordRemoval(this.catalog, accessId);
    this.catalog.afterCommit(() => {
      // Outside the transaction: the drain's own transaction waits for this one.
      this.passwordDrain = this.catalog.context.exit(async () => {
        await beforeDrain(this);
        return drainPasswordRemovals({
          catalog: this.catalog,
          backend: this.passwordBackend,
        });
      });
    });
  }
  /**
   * Vault mode, in a rollback: removes what the failed save put into the vault. When
   * the vault does not confirm, the access is queued in a transaction of its own, which
   * runs once the failed one has unwound (the next drain then removes the record).
   */
  async removeOrQueue(accessId, options) {
    try {
      await this.passwordBackend.remove(accessId, options);
    } catch (error) {
      this.catalog.context.exit(() =>
        this.catalog
          .run(() => queuePasswordRemoval(this.catalog, accessId))
          .catch(() => {}),
      );
      throw error;
    }
  }
  /**
   * `result`, once the drain the commit started has finished. Inside an outer
   * transaction the drain waits for that one, so it is not awaited there.
   */
  async drained(result) {
    if (!this.catalog.context.getStore()) await this.passwordDrain;
    return result;
  }
  cleanupAccess(id) {
    this.testResults.forget(id);
    const directory = this.directory(id);
    fs.rmSync(path.join(directory, "known_hosts"), { force: true });
    if (fs.existsSync(directory) && !fs.readdirSync(directory).length)
      fs.rmdirSync(directory);
  }
  /**
   * One run of the server's own `ssh` for an SSH host: argv, cwd and `cleanup()`.
   * Vault mode points OpenSSH at a call agent for this access only (ssh-call-agent.js),
   * never at the vault's socket; cleanup() closes it. File mode reads the private file.
   */
  async connection(id) {
    const access = this.get(id);
    if (access.type === "sftp")
      throw sshProblem("SSH_HOST_TYPE", serverMessages.ssh.sftpOnly, 409);
    const { host, port, username } = endpoint(access);
    const vault = this.keyBackend?.mode === "vault";
    if (vault) this.keyStore.restorePublicFile(access.keyId);
    // Opened before the invocation folder exists, so a refusal leaves nothing behind.
    const agent = vault ? await accessCallAgent(this, access) : null;
    let directory;
    try {
      const snapshots = privateDirectory(path.join(this.root, "connections"));
      directory = fs.mkdtempSync(path.join(snapshots, "invocation-"));
      const pinnedHost = port === 22 ? host : `[${host}]:${port}`;
      fs.writeFileSync(
        path.join(directory, "known_hosts"),
        `${pinnedHost} ${access.hostKey}\n`,
        { mode: 0o600 },
      );
      return {
        revision: connectionRevision(access),
        ...(usesInteractiveShell(access) && { interactive: true }),
        // Callers need not wait; the returned promise settles once the agent is gone.
        cleanup: () => {
          try {
            return agent?.close().catch(() => {});
          } finally {
            fs.rmSync(directory, { recursive: true, force: true });
          }
        },
        command: "ssh",
        cwd: directory,
        args: sshClientArgs({
          host,
          port,
          username,
          knownHostsFile: "known_hosts",
          identityAgent: agent ? agent.socketPath : "none",
          identityFile: identityFileArgs(this.keyBackend, access.keyId)[1],
          legacy: usesLegacyAlgorithms(access),
          interactive: usesInteractiveShell(access),
        }),
      };
    } catch (error) {
      agent?.close().catch(() => {});
      if (directory) fs.rmSync(directory, { recursive: true, force: true });
      throw error;
    }
  }
  /**
   * Before a connection signs in: in vault mode, a vault that does not answer fails
   * with the translated SSH_VAULT_UNREACHABLE problem (503) instead of a bare
   * sign-in failure. File mode always passes.
   */
  async assertKeysReachable() {
    try {
      await this.keyBackend.probe();
    } catch {
      throw vaultUnreachable();
    }
  }
  revision(id) {
    this.get(id);
    return connectionRevision(this.row(id));
  }
  /**
   * SFTP credentials for the server; a password in the vault comes as its relay login
   * (sftp-host-access.js).
   */
  sftpConnection(id) {
    return sftpConnection(this, id);
  }
  /** Access id -> `<accessId>.<revision>` of passwords stock sftp reaches via the relay. */
  relayLogins() {
    return relayLogins(this);
  }
  async scan(input = {}) {
    validateFields(input, ["host", "port"]);
    const { host, port } = endpoint(input);
    try {
      const { stdout } = await this.run(
        "ssh-keyscan",
        ["-T", "5", "-p", String(port), "-t", "ed25519,ecdsa,rsa", host],
        processOptions,
      );
      const candidates = stdout
        .split(/\r?\n/)
        .filter((line) => line && !line.startsWith("#"))
        .map((line) => line.trim().split(/\s+/).slice(1).join(" "));
      for (const type of [
        "ssh-ed25519",
        "ecdsa-sha2-nistp256",
        "ecdsa-sha2-nistp384",
        "ecdsa-sha2-nistp521",
        "ssh-rsa",
      ]) {
        for (const candidate of candidates.filter((key) => key.startsWith(`${type} `))) {
          try {
            const hostKey = publicKeyValue(candidate);
            return {
              hostKey,
              hostFingerprint: await fingerprint(hostKey, this.root, this.run),
            };
          } catch {}
        }
      }
      throw new Error();
    } catch {
      throw problem(serverMessages.ssh.hostKeyScanFailed, 502);
    }
  }
  /**
   * Runs the connection test and keeps its outcome (ssh-test-results.js). Only a
   * test that ran is kept: an unknown host or a refused type stays unrecorded.
   */
  async test(id) {
    const access = this.get(id);
    const revision = connectionRevision(this.row(id));
    try {
      const result =
        access.type === "sftp"
          ? await testSftp(this, id)
          : await testConnection(this, id);
      this.testResults.record(id, revision, result);
      return result;
    } catch (error) {
      if (error?.testOutcome) this.testResults.record(id, revision, error.testOutcome);
      throw error;
    }
  }
  /** `accesses` (projections) with the last connection test of each, for the owner. */
  withLastTests(accesses) {
    const results = this.testResults.read();
    const revisions = new Map(this.raw().map((row) => [row.id, connectionRevision(row)]));
    return accesses.map((access) => ({
      ...access,
      lastTest: this.testResults.view(results, access.id, revisions.get(access.id)),
    }));
  }
}
