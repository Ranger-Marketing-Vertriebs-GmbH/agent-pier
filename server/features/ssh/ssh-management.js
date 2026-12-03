import { serverMessages } from "../../lib/i18n/de.js";
import path from "node:path";
import os from "node:os";
import { LocalRpcBroker } from "../../lib/local-rpc-broker.js";
import { authorizeSsh } from "./ssh-capability.js";
import { SshCatalog } from "./ssh-catalog.js";
import { SshAccessStore } from "./ssh-access-store.js";
import { SshSessions } from "./ssh-sessions.js";
import { validateSshProjectBinding } from "./ssh-project-scope.js";
import { mainWorkTree } from "../memory/project-folders.js";
import { projectScope } from "../memory/project-scope.js";
import { readSshImport, sshImportPath } from "./ssh-import.js";
import { requestReceipt, replayReceipt, saveReceipt } from "./ssh-receipts.js";
import { isKeyBackendProblem, publicSshError, sshProblem } from "./ssh-errors.js";
import { validateFields, publicKeyValue } from "./ssh-keys.js";
import { nameValue } from "../../lib/storage.js";
import {
  normalizedEndpoint,
  hostTuple,
  projectKey,
  trustedHost,
  trustedHostNow,
  moveProject,
  adoptProject,
  ownsProjectAccess,
  handOverKey,
  ignoreGone,
} from "./ssh-management-records.js";
import { recordSessionSftp, sftpRecordFields } from "../sftp/sftp-session-audit.js";

const allowed = {
  ssh_list_keys: ["page"],
  ssh_generate_key: ["name", "requestId"],
  ssh_import_key: ["name", "sourcePath", "requestId"],
  ssh_get_public_key: ["keyId"],
  ssh_scan_host: ["host", "port"],
  ssh_register_host: [
    "name",
    "host",
    "port",
    "username",
    "keyId",
    "hostKey",
    "trustSource",
    "requestId",
  ],
  ssh_test_host: ["accessId"],
  // Audit rows of the session's own sftp tools (sftp-session-audit.js); no CLI tool.
  sftp_record: sftpRecordFields,
};
const busy = () => sshProblem("SSH_BUSY", serverMessages.ssh.managementBusy, 429);

/**
 * A remembered project's name and folder: those of its main work tree when an
 * earlier version remembered it from one of its worktrees (an agent's coding
 * session), so pickers never list it as "agent-<id>" (AGENTPIER-444).
 */
function rooted(row) {
  const root = row.kind === "git" ? mainWorkTree(row.cwd) : null;
  return root
    ? { name: path.basename(root), cwd: root }
    : { name: row.name, cwd: row.cwd };
}
export class SshManagement {
  constructor({
    dataDir,
    home = os.homedir(),
    barrier,
    audit,
    projectRegistry,
    rebindProject,
    onAccessChanged = null,
  } = {}) {
    this.dataDir = path.resolve(dataDir);
    Object.assign(this, {
      home,
      barrier,
      audit,
      projectRegistry,
      rebindProject,
      onAccessChanged,
    });
    this.catalog = new SshCatalog({ dataDir });
    this.store = new SshAccessStore({ dataDir, catalog: this.catalog });
    this.grants = new SshSessions({ dataDir, store: this.store });
    this.pending = new Set();
    this.preparing = new Set();
    this.broker = new LocalRpcBroker({
      root: this.catalog.root,
      name: "ssh",
      maxResponse: 524288,
      timeout: 31000,
      respond: (credential, request, signal) => this.respond(credential, request, signal),
    });
    this.ready = this.broker.ready.then(() => this.catalog.migrate());
  }
  async close() {
    this.closing = true;
    await this.ready.catch(() => {});
    await Promise.allSettled([...this.pending]);
    await this.catalog.queue.catch(() => {});
    await this.broker.close();
  }
  async respond(credential, request, signal) {
    const id = request?.id;
    if (
      !request ||
      request.jsonrpc !== "2.0" ||
      !["string", "number"].includes(typeof id) ||
      Object.keys(request).some(
        (key) => !["jsonrpc", "id", "method", "params", "generation"].includes(key),
      )
    )
      return {
        jsonrpc: "2.0",
        id: null,
        error: publicSshError(sshProblem("SSH_INVALID_ARGUMENT", "Invalid SSH request.")),
      };
    try {
      const result = await this.call(
        { ...credential, generation: request.generation },
        request.method,
        request.params,
        signal,
      );
      return { jsonrpc: "2.0", id, result };
    } catch (error) {
      return { jsonrpc: "2.0", id, error: publicSshError(error) };
    }
  }
  call(capability, name, input = {}, signal) {
    return this.track(() => this.perform(capability, name, input, signal));
  }
  track(callback) {
    if (this.closing || this.pending.size >= 32) return Promise.reject(busy());
    const operation = callback();
    this.pending.add(operation);
    return operation.finally(() => this.pending.delete(operation));
  }
  async context(capability, signal) {
    if (signal?.aborted || this.closing)
      throw sshProblem("SSH_UNAVAILABLE", serverMessages.ssh.requestInterrupted, 503);
    const session = authorizeSsh(this.dataDir, capability);
    let project;
    try {
      project = await validateSshProjectBinding(session.sshTools?.project);
    } catch (error) {
      if (error.code === "SSH_PROJECT_CHANGED")
        this.audit?.append({
          action: "ssh.denied",
          resourceType: "ssh",
          sessionId: session.id,
          source: "mcp",
          outcome: "failure",
        });
      throw error;
    }
    authorizeSsh(this.dataDir, capability);
    if (signal?.aborted || this.closing)
      throw sshProblem("SSH_UNAVAILABLE", serverMessages.ssh.requestInterrupted, 503);
    return { session, project };
  }
  /** A launch folder that became its own Git work tree moves to its Git project. */
  async rebound(capability, signal) {
    const context = await this.context(capability, signal);
    const { rebind, launch } = context.project;
    if (!rebind || !this.rebindProject) return context;
    await this.rebindProject({ cwd: launch.path, previousIds: [rebind.fromId] });
    return this.context(capability, signal);
  }
  adoptProject(fromProjectId, scope) {
    return this.track(async () => {
      await this.ready;
      return this.mutation(() => adoptProject(this.catalog, fromProjectId, scope));
    });
  }
  ownsProject(projectId) {
    return ownsProjectAccess(this.catalog, projectId);
  }
  knowsProject(projectId) {
    return (
      this.ownsProject(projectId) ||
      this.catalog.read().projects.some((row) => row.id === projectId)
    );
  }
  /**
   * Forgets a deleted project: its hosts first (a key in use refuses removal), then
   * its keys, each the way the owner removes them, then its catalog row and receipts.
   * A key a host of another project still uses is handed over, not deleted.
   */
  async removeProject(projectId) {
    await this.ready;
    const owned = (...parts) =>
      parts.flatMap((part) =>
        this.catalog
          .read()
          [part].filter((row) => row.projectId === projectId)
          .map((row) => row.id),
      );
    for (const id of owned("hosts", "sftpHosts"))
      await this.ui("removeHost", { id }).catch(ignoreGone);
    for (const id of owned("keys"))
      await this.ui("removeKey", { id }).catch(async (error) => {
        const kept =
          error?.status === 409 &&
          (await this.track(() => this.mutation(() => handOverKey(this.catalog, id))));
        if (!kept) ignoreGone(error);
      });
    const { receipts, projects } = this.catalog.read();
    if (
      !receipts.some((row) => row.projectId === projectId) &&
      !projects.some((row) => row.id === projectId)
    )
      return;
    await this.track(() =>
      this.mutation(() => {
        const { receipts, projects } = this.catalog.read();
        this.catalog.replacePart(
          "receipts",
          receipts.filter((row) => row.projectId !== projectId),
        );
        this.catalog.replacePart(
          "projects",
          projects.filter((row) => row.id !== projectId),
        );
      }),
    );
  }
  rememberProject(project) {
    const record = {
      id: project.projectId ?? project.id,
      name: project.name,
      cwd: project.cwd,
      kind: project.kind,
    };
    const projects = this.catalog.read().projects;
    const previous = projects.find((row) => row.id === record.id);
    record.directories = [
      ...new Set([
        record.cwd,
        ...(project.directories || []),
        ...(previous?.directories || []),
        ...(previous?.cwd ? [previous.cwd] : []),
      ]),
    ];
    if (JSON.stringify(previous) !== JSON.stringify(record))
      this.catalog.replacePart("projects", [
        ...projects.filter((row) => row.id !== record.id),
        record,
      ]);
  }
  registerProject(binding) {
    return this.track(async () => {
      await this.ready;
      return this.mutation(async () =>
        this.rememberProject(await validateSshProjectBinding(binding)),
      );
    });
  }
  assertOpen() {
    if (this.closing)
      throw sshProblem("SSH_UNAVAILABLE", serverMessages.ssh.requestInterrupted, 503);
  }
  mutation(callback) {
    const run = () =>
      this.catalog.run(() => {
        this.assertOpen();
        this.catalog.beforeCommit(() => this.assertOpen());
        return callback();
      });
    return this.barrier ? this.barrier.run(run) : run();
  }
  emit(action, resourceId, context) {
    this.audit?.append({
      action,
      resourceType: "ssh",
      resourceId,
      source: context ? "mcp" : "user",
      outcome: "success",
      ...(context
        ? { sessionId: context.session.id, projectId: context.project.projectId }
        : {}),
    });
  }
  async perform(capability, name, input, externalSignal) {
    await this.ready;
    if (!Object.hasOwn(allowed, name))
      throw sshProblem("SSH_INVALID_ARGUMENT", "Unknown SSH management tool.");
    try {
      validateFields(input, allowed[name]);
    } catch {
      throw sshProblem("SSH_INVALID_ARGUMENT", "Invalid SSH tool arguments.");
    }
    const signal = externalSignal
      ? AbortSignal.any([externalSignal, AbortSignal.timeout(30000)])
      : AbortSignal.timeout(30000);
    const context = await this.rebound(capability, signal),
      projectId = context.project.projectId;
    if (name === "ssh_list_keys") {
      const page = input.page ?? 1;
      if (!Number.isSafeInteger(page) || page < 1 || page > 100000)
        throw sshProblem("SSH_INVALID_ARGUMENT", "Invalid SSH key page.");
      const rows = this.store.keyStore
        .list()
        .filter((key) => key.projectId === projectId);
      return {
        items: rows.slice((page - 1) * 20, page * 20),
        page,
        pageSize: 20,
        total: rows.length,
      };
    }
    if (name === "sftp_record") return recordSessionSftp(this, context, input);
    if (name === "ssh_get_public_key")
      return projectKey(this.store, input.keyId, projectId);
    if (name === "ssh_scan_host") {
      const result = await this.store.scan(normalizedEndpoint(input));
      await this.context(capability, signal);
      return { ...result, verified: false };
    }
    if (name === "ssh_test_host") {
      if (!(await this.grants.effective(context.session)).includes(input.accessId))
        throw sshProblem("SSH_WRONG_PROJECT", "SSH host is not assigned.", 403);
      if (this.store.get(input.accessId).type === "sftp")
        throw sshProblem("SSH_HOST_TYPE", serverMessages.ssh.sftpOnly, 409);
      // The same sign-in check as the settings' Test connection (ssh-connection-test.js).
      let result;
      try {
        result = await this.store.test(input.accessId);
      } catch (error) {
        if (isKeyBackendProblem(error)) throw error;
        throw sshProblem("SSH_OPERATION_FAILED", "SSH connection test failed.", 502);
      }
      await this.context(capability, signal);
      this.emit("ssh.tested", input.accessId, context);
      return result;
    }
    const canonical = { ...input, name: nameValue(input.name) };
    if (name === "ssh_import_key")
      canonical.sourcePath = sshImportPath(
        input.sourcePath,
        context.session.sshTools.home || this.home,
      );
    if (name === "ssh_register_host") {
      Object.assign(canonical, normalizedEndpoint(input));
      canonical.hostKey = publicKeyValue(input.hostKey);
    }
    const receiptContext = {
      projectId,
      operation: name,
      requestId: input.requestId,
      input: canonical,
    };
    const resolve = (id) =>
      name === "ssh_register_host" ? this.store.get(id) : this.store.keyStore.get(id);
    const prior = requestReceipt(this.catalog, receiptContext);
    if (prior) return replayReceipt(prior, resolve);
    if (name === "ssh_register_host")
      return this.registerHost(capability, canonical, receiptContext, signal);
    if (this.preparing.has(capability.sessionId)) throw busy();
    this.preparing.add(capability.sessionId);
    let prepared;
    try {
      const privateKey =
        name === "ssh_import_key"
          ? readSshImport({
              sourcePath: canonical.sourcePath,
              home: this.home,
              dataDir: this.dataDir,
              identityPaths: this.catalog
                .read()
                .keys.flatMap((key) => [
                  path.join(this.catalog.root, "identities", key.id, "identity"),
                  ...(key.legacyHostIds || []).map((id) =>
                    path.join(this.catalog.root, "keys", id, "identity"),
                  ),
                ]),
            }).toString("utf8")
          : undefined;
      try {
        prepared = await this.store.keyStore.prepare({
          name: canonical.name,
          projectId,
          ...(privateKey === undefined ? {} : { privateKey }),
        });
      } catch (error) {
        if (error.status)
          throw sshProblem("SSH_KEY_UNSUPPORTED", "SSH key is invalid or encrypted.");
        throw error;
      }
      return await this.mutation(async () => {
        const current = await this.context(capability, signal);
        // A project rebind may have completed while the key was being prepared.
        const owner = current.project.projectId;
        const ownedReceipt = { ...receiptContext, projectId: owner };
        const previous = requestReceipt(this.catalog, ownedReceipt);
        if (previous) return replayReceipt(previous, resolve);
        this.rememberProject(current.project);
        const existing =
          name === "ssh_import_key" &&
          this.store.keyStore
            .list()
            .find(
              (key) => key.projectId === owner && key.publicKey === prepared.publicKey,
            );
        let key = existing || (await this.store.keyStore.publish(prepared));
        if (key.projectId !== owner) {
          this.catalog.replacePart(
            "keys",
            this.catalog
              .read()
              .keys.map((row) =>
                row.id === key.id ? { ...row, projectId: owner } : row,
              ),
          );
          key = this.store.keyStore.get(key.id);
        }
        await this.context(capability, signal);
        saveReceipt(this.catalog, ownedReceipt, key);
        this.catalog.afterCommit(() => this.emit("ssh.created", key.id, current));
        return { ...key, reused: Boolean(existing) };
      });
    } finally {
      prepared?.cleanup();
      this.preparing.delete(capability.sessionId);
    }
  }
  async registerHost(capability, input, receiptContext, signal) {
    return this.mutation(async () => {
      const context = await this.context(capability, signal),
        projectId = context.project.projectId;
      const prior = requestReceipt(this.catalog, receiptContext);
      if (prior) return replayReceipt(prior, (id) => this.store.get(id));
      projectKey(this.store, input.keyId, projectId);
      await trustedHost(this.store, this.grants, context.session, input);
      const existing = this.store
        .list()
        .find(
          (row) => row.projectId === projectId && hostTuple(row) === hostTuple(input),
        );
      if (
        existing &&
        (existing.keyId !== input.keyId || existing.hostKey !== input.hostKey)
      )
        throw sshProblem(
          "SSH_HOST_CONFLICT",
          "The saved endpoint uses a different key or host pin. Change it in the UI.",
          409,
        );
      const { requestId: _request, trustSource: _trust, ...fields } = input;
      let host = existing || (await this.store.create({ ...fields, projectId }));
      if (!existing) {
        this.catalog.replacePart(
          "hosts",
          this.catalog
            .read()
            .hosts.map((row) =>
              row.id === host.id ? { ...row, trustSource: input.trustSource.kind } : row,
            ),
        );
        host = this.store.get(host.id);
      }
      await this.context(capability, signal);
      // A bootstrap grant may have been revoked during key fingerprint validation.
      await trustedHost(this.store, this.grants, context.session, input);
      await this.context(capability, signal);
      this.catalog.beforeCommit(() => {
        const session = authorizeSsh(this.dataDir, capability);
        if (signal?.aborted)
          throw sshProblem("SSH_UNAVAILABLE", serverMessages.ssh.requestInterrupted, 503);
        trustedHostNow(this.store, this.grants, session, input, projectId);
      });
      this.rememberProject(context.project);
      saveReceipt(this.catalog, receiptContext, host);
      this.catalog.afterCommit(() => this.emit("ssh.created", host.id, context));
      return host;
    });
  }
  async projects() {
    await this.ready;
    const known = this.projectRegistry?.projects().projects || [];
    return {
      projects: [
        ...new Map(
          [...known, ...this.catalog.read().projects].map((row) => [
            row.id,
            { id: row.id, ...rooted(row), kind: row.kind },
          ]),
        ).values(),
      ],
    };
  }
  async project(id) {
    if (id === undefined || id === null) return null;
    const project = (await this.projects()).projects.find((row) => row.id === id);
    if (!project)
      throw sshProblem(
        "SSH_PROJECT_UNAVAILABLE",
        serverMessages.ssh.projectUnavailable,
        404,
      );
    const saved = this.catalog.read().projects.find((row) => row.id === id);
    const registered = this.projectRegistry
      ?.projects()
      .projects.find((row) => row.id === id);
    const directories = [
      ...new Set([
        project.cwd,
        ...(saved?.directories || []),
        ...(registered?.cwd ? [registered.cwd] : []),
      ]),
    ];
    let changed = false;
    for (const cwd of directories) {
      let current;
      try {
        current = await projectScope(cwd);
      } catch {
        continue;
      }
      if (current.id === id)
        return {
          id,
          name: current.name,
          cwd: current.cwd,
          kind: current.kind,
          directories,
        };
      changed = true;
    }
    if (changed)
      throw sshProblem("SSH_PROJECT_CHANGED", serverMessages.ssh.projectChanged, 409);
    throw sshProblem(
      "SSH_PROJECT_UNAVAILABLE",
      serverMessages.ssh.projectDirectoryUnavailable,
      409,
    );
  }
  ui(action, input = {}) {
    return this.track(() => this.performUi(action, input));
  }
  async performUi(action, input) {
    await this.ready;
    if (this.closing) throw busy();
    if (action === "createKey") {
      const project = await this.project(input.projectId);
      const prepared = await this.store.keyStore.prepare({
        ...input,
        projectId: project?.id ?? null,
      });
      try {
        return await this.mutation(async () => {
          const current = await this.project(input.projectId);
          const key = await this.store.keyStore.publish(prepared);
          if (current) this.rememberProject(current);
          return key;
        });
      } finally {
        prepared.cleanup();
      }
    }
    return this.mutation(async () => {
      switch (action) {
        case "renameKey":
          return this.store.keyStore.rename(input.id, input.body);
        case "removeKey":
          return this.store.keyStore.remove(input.id);
        case "createHost": {
          const project = await this.project(input.projectId);
          if (project) this.rememberProject(project);
          return this.store.create(input);
        }
        case "updateHost":
          return this.store.update(input.id, input.body);
        case "removeHost":
          // Agents' grants and open approvals go first (agent-ssh.js); a failure
          // keeps the host, and a stale grant left by a crash is inert anyway.
          await this.onAccessChanged?.(input.id);
          this.grants.revokeAccess(input.id);
          return this.store.remove(input.id);
        case "reassign": {
          const target = await this.project(input.toProjectId);
          if (!target)
            throw sshProblem(
              "SSH_INVALID_ARGUMENT",
              serverMessages.ssh.targetProjectRequired,
            );
          return moveProject(this.catalog, input.fromProjectId, target);
        }
        default:
          throw sshProblem(
            "SSH_INVALID_ARGUMENT",
            serverMessages.ssh.unknownManagementAction,
          );
      }
    });
  }
}
