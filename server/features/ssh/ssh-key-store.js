import { serverMessages } from "../../lib/i18n/de.js";
import fs from "node:fs";
import path from "node:path";
import { randomUUID, createHash } from "node:crypto";
import {
  privateDirectory,
  readJSON,
  writePrivate,
  writePrivateText,
  syncDirectory,
  problem,
  nameValue,
} from "../../lib/storage.js";
import { sshProblem } from "./ssh-errors.js";
import {
  prepareIdentity,
  publicKeyValue,
  validateFields,
  runOpenSsh,
} from "./ssh-keys.js";
import { prepareVaultIdentity } from "./ssh-vault-identity.js";

const preparations = new WeakMap();

// The text of the regular file `stat` describes, or null when the path now holds
// something else: opened without following a link or blocking on a FIFO.
function readSmallFile(file, stat) {
  let fd;
  try {
    fd = fs.openSync(
      file,
      fs.constants.O_RDONLY | fs.constants.O_NOFOLLOW | fs.constants.O_NONBLOCK,
    );
  } catch {
    return null;
  }
  try {
    const opened = fs.fstatSync(fd);
    if (!opened.isFile() || opened.ino !== stat.ino || opened.size > 16384) return null;
    return fs.readFileSync(fd, "utf8");
  } finally {
    fs.closeSync(fd);
  }
}

export class SshKeyStore {
  constructor({
    root,
    dataDir,
    catalog,
    run = runOpenSsh,
    accesses = () => [],
    migrate = () => {},
    keyBackend = null,
  }) {
    root ||= path.join(path.resolve(dataDir), "ssh");
    this.catalog = catalog;
    this.root = root;
    this.directory = path.join(root, "identities");
    if (catalog || !fs.existsSync(path.join(root, "catalog.json")))
      privateDirectory(this.directory);
    this.file = path.join(root, "keys.json");
    this.run = run;
    this.accesses = accesses;
    this.migrate = migrate;
    // Where the private keys live (key-backend.js); without one, files as always.
    this.keyBackend = keyBackend;
  }
  get inVault() {
    return this.keyBackend?.mode === "vault";
  }
  /**
   * Removes a vault key unless another catalog key (not `id`) still names its public
   * key: two catalog keys can share one vault key (the same key imported twice). Never
   * throws; returns whether the key is gone or was kept on purpose.
   */
  async discardVaultKey(publicKey, id) {
    if (this.raw().some((key) => key.id !== id && key.publicKey === publicKey))
      return true;
    try {
      await this.keyBackend.remove({ publicKey });
      return true;
    } catch {
      return false;
    }
  }
  raw() {
    return this.catalog
      ? this.catalog.read().keys
      : readJSON(path.join(this.root, "catalog.json"), null)?.keys ||
          readJSON(this.file, []);
  }
  assertWriter() {
    if (!this.catalog && fs.existsSync(path.join(this.root, "catalog.json")))
      throw problem(serverMessages.ssh.managementRequired, 503);
  }
  save(rows) {
    this.assertWriter();
    if (this.catalog) this.catalog.replacePart("keys", rows);
    else writePrivate(this.file, rows);
  }
  identityDirectory(id) {
    if (typeof id !== "string" || !/^[0-9a-f-]{36}$/.test(id))
      throw problem(serverMessages.ssh.keyNotFound, 404);
    return path.join(this.directory, id);
  }
  /**
   * Where a row's private key is in vault mode: "file" while its identity file is on
   * disk (the start's move, vault-move.js, stopped or failed), "missing" for a flagged
   * key that never moved and has no file (the move found it in the vault neither),
   * else "vault"; null outside vault mode. A moved key whose foreign legacy copy needs
   * the owner is "vault": its flag names that problem.
   */
  storageOf(row) {
    if (!this.inVault || !row) return null;
    let onDisk;
    try {
      onDisk = !!fs.lstatSync(path.join(this.identityDirectory(row.id), "identity"), {
        throwIfNoEntry: false,
      });
    } catch {
      return null;
    }
    if (onDisk) return "file";
    return row.needsAttention === true && row.preVault !== true ? "missing" : "vault";
  }
  project(row) {
    const {
      id,
      name,
      publicKey,
      fingerprint,
      createdAt,
      projectId = null,
      preVault,
      needsAttention,
    } = row;
    return {
      id,
      name,
      publicKey,
      fingerprint,
      createdAt,
      projectId,
      // Set by the move into the vault (vault-move.js): the key once rested on disk in
      // the clear; its file needs the owner (wrong, unreadable or lost key).
      preVault: preVault === true,
      needsAttention: needsAttention === true,
      storage: this.storageOf(row),
      hosts: this.accesses()
        .filter((host) => host.keyId === id)
        .map(({ id, name }) => ({ id, name })),
    };
  }
  list() {
    this.migrate();
    return this.raw().map((key) => this.project(key));
  }
  get(id) {
    this.identityDirectory(id);
    const key = this.list().find((key) => key.id === id);
    if (!key) throw problem(serverMessages.ssh.keyNotFound, 404);
    return key;
  }
  async create(input = {}) {
    const prepared = await this.prepare(input);
    try {
      return await this.publish(prepared);
    } finally {
      prepared.cleanup();
    }
  }
  /**
   * Refuses a name another key of the same owner (a project, or global) already has,
   * case and spacing aside: the owner picks keys by name. Checked where the owner names
   * a key (routes/ssh.js); keys an access or an import brings keep their names.
   */
  assertFreeName(name, projectId = null, id = null) {
    const fold = (value) => value.trim().toLocaleLowerCase();
    if (
      this.raw().some(
        (key) =>
          key.id !== id &&
          (key.projectId ?? null) === (projectId ?? null) &&
          fold(key.name) === fold(name),
      )
    )
      throw problem(serverMessages.ssh.keyNameTaken(name), 409);
  }
  async prepare(input = {}) {
    this.assertWriter();
    validateFields(input, ["name", "privateKey", "projectId"]);
    const name = nameValue(input.name);
    this.migrate();
    const id = randomUUID();
    const directory = privateDirectory(path.join(this.root, "staging", id));
    if (this.catalog)
      fs.writeFileSync(path.join(directory, ".catalog-owned"), "", { mode: 0o600 });
    try {
      const { added, ...identity } = this.inVault
        ? await prepareVaultIdentity(
            directory,
            input.privateKey,
            this.keyBackend,
            this.run,
          )
        : await prepareIdentity(directory, input.privateKey, this.run);
      const key = {
        id,
        name,
        ...identity,
        projectId: input.projectId ?? null,
        createdAt: new Date().toISOString(),
      };
      // Only a key this preparation put into the vault leaves it again unpublished.
      const state = { key, directory, owner: this, published: false, added };
      const prepared = {
        ...key,
        cleanup: () => {
          if (state.published) return;
          fs.rmSync(directory, { recursive: true, force: true });
          if (state.added) return this.discardVaultKey(key.publicKey, key.id);
        },
      };
      preparations.set(prepared, state);
      return prepared;
    } catch (error) {
      fs.rmSync(directory, { recursive: true, force: true });
      if (error.status) throw error;
      throw problem(serverMessages.ssh.keySaveFailed);
    }
  }
  publish(prepared) {
    this.assertWriter();
    if (this.catalog) return this.catalog.run(() => this.publishKey(prepared));
    return this.publishKey(prepared);
  }
  publishKey(prepared) {
    const state = preparations.get(prepared);
    if (!state || state.owner !== this || state.published)
      throw problem(serverMessages.ssh.invalidKeyPreparation, 409);
    const { key, directory } = state;
    const finalDirectory = this.identityDirectory(key.id);
    fs.renameSync(directory, finalDirectory);
    syncDirectory(this.directory);
    state.published = true;
    const unpublish = () => {
      fs.rmSync(finalDirectory, { recursive: true, force: true });
      // A rollback still reads the draft that names this key.
      if (state.added) return this.discardVaultKey(key.publicKey, key.id);
    };
    if (this.catalog) this.catalog.afterRollback(unpublish);
    try {
      this.save([...this.raw(), key]);
      return this.project(key);
    } catch (error) {
      unpublish();
      throw error;
    }
  }
  rename(id, input = {}) {
    this.assertWriter();
    if (this.catalog) return this.catalog.run(() => this.renameKey(id, input));
    return this.renameKey(id, input);
  }
  renameKey(id, input) {
    validateFields(input, ["name"]);
    const name = nameValue(input.name);
    this.get(id);
    this.save(this.raw().map((key) => (key.id === id ? { ...key, name } : key)));
    return this.get(id);
  }
  /**
   * Sets (true) or clears (false) the boolean flags `preVault` and `needsAttention` of
   * one key row; a cleared flag leaves the row. Resolves once the row is saved.
   */
  async mark(id, flags) {
    this.assertWriter();
    const write = () =>
      this.save(
        this.raw().map((key) => {
          if (key.id !== id) return key;
          const next = { ...key };
          for (const [name, value] of Object.entries(flags))
            if (value) next[name] = true;
            else delete next[name];
          return next;
        }),
      );
    if (this.catalog) await this.catalog.run(write);
    else write();
  }
  remove(id) {
    this.assertWriter();
    if (this.catalog) return this.catalog.run(() => this.removeKey(id));
    return this.removeKey(id);
  }
  removeKey(id) {
    const key = this.get(id);
    if (key.hosts.length) throw problem(serverMessages.ssh.keyInUse, 409);
    const stored = this.raw().find((key) => key.id === id);
    this.save(this.raw().filter((key) => key.id !== id));
    if (this.catalog) {
      this.catalog.tombstone(id);
      this.catalog.afterCommit(() => this.cleanupIdentity(id, stored));
    } else this.cleanupIdentity(id, stored);
  }
  cleanupIdentity(id, stored) {
    fs.rmSync(this.identityDirectory(id), { recursive: true, force: true });
    for (const hostId of stored.legacyHostIds || []) {
      this.identityDirectory(hostId); // Validate persisted identifiers before resolving paths.
      for (const name of ["identity", "identity.pub"])
        fs.rmSync(path.join(this.root, "keys", hostId, name), { force: true });
    }
    if (this.inVault) return this.discardVaultFor(id, stored);
  }
  // The catalog row is gone already; a vault that cannot remove the key now leaves a
  // harmless orphan (unusable without its row), named in the log.
  async discardVaultFor(id, stored) {
    if (!(await this.discardVaultKey(stored.publicKey, id)))
      console.warn(`SSH key ${id} could not be removed from the key vault.`);
  }
  /**
   * Vault mode: `ssh` signs in with `-i identity.pub` (ssh-identity-args.js), so a file
   * that a power cut left empty, or that is missing or names another key, is written
   * again from the catalog row. Only a regular file of at most 16 KiB is read, without
   * following a link or waiting on a FIFO; anything else but a directory is replaced
   * (the rename never follows it), a directory is refused. An intact file is left.
   */
  restorePublicFile(id) {
    const directory = this.identityDirectory(id);
    const key = this.raw().find((row) => row.id === id);
    if (!key) throw problem(serverMessages.ssh.keyNotFound, 404);
    const file = path.join(directory, "identity.pub");
    const wanted = `${publicKeyValue(key.publicKey)}\n`;
    let stat = null;
    try {
      stat = fs.lstatSync(file);
    } catch (error) {
      if (error.code !== "ENOENT") throw error;
    }
    if (stat?.isDirectory()) throw problem(serverMessages.ssh.invalidIdentity, 409);
    if (stat?.isFile() && stat.size <= 16384 && readSmallFile(file, stat) === wanted)
      return;
    privateDirectory(directory);
    writePrivateText(file, wanted, 0o600, { durable: true });
  }
  openPrivate(id) {
    this.get(id);
    if (this.inVault)
      throw sshProblem("SSH_KEY_IN_VAULT", serverMessages.ssh.keyInVault, 409);
    const directory = this.identityDirectory(id);
    const file = path.join(directory, "identity");
    if (
      fs.realpathSync(directory) !==
      path.join(fs.realpathSync(this.root), "identities", id)
    )
      throw problem(serverMessages.ssh.invalidIdentity, 409);
    const fd = fs.openSync(
      file,
      fs.constants.O_RDONLY | fs.constants.O_NOFOLLOW | fs.constants.O_NONBLOCK,
    );
    try {
      const stat = fs.fstatSync(fd);
      const current = fs.lstatSync(file);
      if (
        !stat.isFile() ||
        stat.uid !== process.getuid() ||
        stat.size > 65536 ||
        stat.ino !== current.ino ||
        stat.dev !== current.dev
      )
        throw problem(serverMessages.ssh.invalidIdentity, 409);
      return { fd, size: stat.size, filename: `ssh-key-${id}.key` };
    } catch (error) {
      fs.closeSync(fd);
      throw error;
    }
  }
  migrateAccesses(accesses) {
    let keys = this.raw();
    const migrated = accesses.map((access) => {
      if (access.keyId) return access;
      this.identityDirectory(access.id);
      const publicKey = publicKeyValue(access.publicKey);
      const original = path.join(this.root, "keys", access.id, "identity");
      // Read before writing either JSON file. Missing files fail only SSH operations,
      // leaving the original access record and all existing material untouched.
      const privateKey = fs.readFileSync(original);
      let key = keys.find((key) => key.publicKey === publicKey);
      if (!key) {
        key = {
          id: createHash("sha256")
            .update(publicKey)
            .digest("hex")
            .slice(0, 32)
            .replace(/^(........)(....)(....)(....)(............)$/, "$1-$2-$3-$4-$5"),
          name: access.name,
          publicKey,
          fingerprint: access.fingerprint,
          createdAt: access.createdAt,
          legacyHostIds: [],
        };
        // Durable before the catalog names the key: a power cut must not leave a row
        // whose key files are empty or missing (AGENTPIER-524).
        const directory = privateDirectory(this.identityDirectory(key.id));
        syncDirectory(this.directory);
        writePrivateText(path.join(directory, "identity"), privateKey, 0o600, {
          durable: true,
        });
        writePrivateText(path.join(directory, "identity.pub"), `${publicKey}\n`, 0o600, {
          durable: true,
        });
        keys = [...keys, key];
      }
      key.legacyHostIds = [...new Set([...(key.legacyHostIds || []), access.id])];
      return { ...access, keyId: key.id };
    });
    // Catalog first: retry after interruption reuses public identities already saved.
    writePrivate(this.file, keys);
    return migrated;
  }
}
