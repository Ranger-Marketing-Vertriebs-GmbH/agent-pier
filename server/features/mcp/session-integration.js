import { serverMessages } from "../../lib/i18n/de.js";
import fs from "node:fs";
import path from "node:path";
import http from "node:http";
import net from "node:net";
import express from "express";
import { createHash, randomBytes, randomUUID } from "node:crypto";
import {
  writePrivate,
  privateDirectory,
  privateFolder,
  problem,
  writePrivateText,
} from "../../lib/storage.js";
import { mcpHttpRouter } from "./http-transport.js";
import { MCP_SCOPES, ALL_SESSION_SCOPES } from "./oauth-provider.js";
import { orderGrantId, orderGrantPrefix } from "./start-requests.js";
import { sessionMcpLaunch } from "./session-launch.js";
import {
  capabilityDirectory,
  grantDirectory,
  tokenDigest,
  privatePath,
  revokeSessionMcp,
  checkSessionCapability,
  activeSessionGrant,
  sessionCredentialId,
} from "./session-capability.js";
import { addGrant } from "../nono/sandbox-grants.js";
import { reboundProjectIds } from "../memory/project-rebind.js";
import { isCodingCli } from "../clis/catalog.js";
import { cliDriver } from "../clis/drivers.js";
import { isOwnerInteractiveSession } from "../mods/owner-sessions.js";

const fields = {
  projectIds: "projects",
  accountIds: "accounts",
  connectionIds: "connections",
};
// The accounts and connections the enabled pipeline profiles name right now.
export function profileAccess(services, resources) {
  const profiles = services.pipelineDefinitions.listProfiles({ enabledOnly: true });
  const ids = (group, key) =>
    resources[group]
      .map((entry) => entry.id)
      .filter((id) => profiles.some((profile) => profile.config[key] === id));
  return {
    accountIds: ids("accounts", "accountId"),
    connectionIds: ids("connections", "providerConnectionId"),
  };
}
export class SessionMcp {
  constructor(services) {
    this.services = services;
    this.dataDir = services.config.dataDir;
    const hash = createHash("sha256")
      .update(path.resolve(this.dataDir))
      .digest("hex")
      .slice(0, 20);
    this.socketPath = `/tmp/agentpier-mcp-${process.getuid?.() ?? "user"}-${hash}/mcp.sock`;
    this.ready = this.start();
  }
  resources() {
    return {
      projects: this.services.memory
        .projects()
        .projects.map(({ id, name }) => ({ id, name })),
      accounts: this.services.accounts
        .list()
        .filter((a) => a.tool !== "shell")
        .map(({ id, name, tool }) => ({ id, name, tool })),
      connections: this.services.providerConnections
        .list()
        .map(({ id, name }) => ({ id, name })),
    };
  }
  /**
   * The selection a reload or a new grant uses. An Autopilot order's own session
   * also gets what the pipeline profiles name now, not only what they named at its
   * launch: the owner may have moved a profile to another account since.
   */
  following(id, selection) {
    const order = this.services.autopilot?.sessionOrder(id);
    if (
      !selection ||
      typeof selection !== "object" ||
      selection.allResources ||
      !order ||
      order.attachedCwd ||
      order.resources?.sessionId !== id
    )
      return selection;
    // Added to its own, never taken away: the runs it started on an account a profile
    // has left since must stay readable. What no longer exists drops out.
    const resources = this.resources(),
      now = profileAccess(this.services, resources);
    const merged = (field, group) =>
      [...new Set([...(selection[field] || []), ...now[field]])].filter((id) =>
        resources[group].some((resource) => resource.id === id),
      );
    return {
      ...selection,
      accountIds: merged("accountIds", "accounts"),
      connectionIds: merged("connectionIds", "connections"),
    };
  }
  validate(selection) {
    if (selection === undefined || selection === false) return null;
    if (selection === true || selection?.allResources === true)
      return {
        allResources: true,
        // "All" never includes mods:author; the owner selects it on its own.
        scopes: [
          ...ALL_SESSION_SCOPES,
          ...(selection?.scopes?.includes?.("mods:author") ? ["mods:author"] : []),
        ],
        currentProject: true,
        projectIds: [],
        accountIds: [],
        connectionIds: [],
      };
    if (
      !selection ||
      typeof selection !== "object" ||
      Array.isArray(selection) ||
      !Array.isArray(selection.scopes) ||
      !selection.scopes.length ||
      selection.scopes.length > MCP_SCOPES.length ||
      selection.scopes.some((scope) => !MCP_SCOPES.includes(scope)) ||
      (selection.currentProject !== undefined &&
        typeof selection.currentProject !== "boolean")
    )
      throw problem(serverMessages.mcp.invalidPermissions);
    const result = {
      scopes: [...new Set(selection.scopes)],
      currentProject: selection.currentProject === true,
    };
    const available = this.resources();
    for (const [field, group] of Object.entries(fields)) {
      const ids = selection[field];
      if (
        !Array.isArray(ids) ||
        ids.length > 1000 ||
        ids.some(
          (id) =>
            typeof id !== "string" ||
            !available[group].some((resource) => resource.id === id),
        )
      )
        throw problem(serverMessages.mcp.unavailableResources);
      result[field] = [...new Set(ids)];
    }
    if (!result.currentProject && !result.projectIds.length)
      throw problem(serverMessages.mcp.projectRequired);
    return result;
  }
  async prepare({
    id,
    account,
    cwd,
    launch,
    purpose,
    pipeline,
    startedBy,
    autopilot,
    selection,
    replace = false,
  }) {
    // An explicit owner revocation wins over a reload holding an older selection.
    const revoked =
      selection &&
      fs.existsSync(path.join(grantDirectory(this.dataDir, id), "revoked.json"));
    if (revoked) {
      if (!replace) throw problem(serverMessages.mcp.sessionAccessRevoked, 403);
      return {
        ...launch,
        agentpierTools: { enabled: false, selection },
      };
    }
    const choices = this.validate(this.following(id, selection));
    if (!choices) return launch;
    if (purpose === "login" || pipeline || !isCodingCli(account.tool))
      throw problem(serverMessages.sessions.toolsStandaloneOnly);
    // Only the owner's interactive sessions may write mods (owner-sessions.js): not an
    // agent, Autopilot or ticket-sequence start, nor a session an order holds.
    if (
      choices.scopes.includes("mods:author") &&
      !isOwnerInteractiveSession(
        { id, tool: account.tool, pipeline, purpose, startedBy, autopilot },
        this.services,
      )
    )
      throw problem(serverMessages.mcp.modsAuthorOwnerOnly, 403);
    await this.ready;
    const projectIds = [...choices.projectIds];
    if (choices.currentProject) {
      // The home folder and collection folders have no current project.
      const current = await this.services.memory.register(cwd);
      if (current) projectIds.push(current.id);
    }
    const folder = capabilityDirectory(this.dataDir, id),
      trusted = grantDirectory(this.dataDir, id);
    this.discard(id);
    for (const directory of [folder, trusted]) {
      privatePath(path.dirname(directory), this.dataDir);
      privateDirectory(path.dirname(directory));
      // Never through a link, should one be planted at the session's folder.
      privateFolder(directory);
    }
    const generation = randomUUID(),
      token = randomBytes(32).toString("hex");
    const order = this.services.autopilot?.sessionOrder(id);
    const grant = {
      id: order && !order.attachedCwd ? orderGrantId(order.id) : `session-${id}`,
      clientId: `session-${id}`,
      sessionId: id,
      scopes: choices.scopes,
      projectIds: [...new Set(projectIds)],
      accountIds: choices.accountIds,
      connectionIds: choices.connectionIds,
      ownedRunsOnly: !choices.allResources,
      ...(choices.allResources ? { allResources: true } : {}),
    };
    // The server's record holds the credential's digest only and lies outside the
    // folder granted to the session, which could rewrite anything in it.
    const record = {
      generation,
      tokenHash: tokenDigest(token),
      accountId: account.id,
      tool: account.tool,
      grant,
    };
    const credential = path.join(folder, `${generation}.json`);
    try {
      writePrivate(path.join(trusted, "active.json"), record);
      writePrivateText(
        credential,
        JSON.stringify({ token: `${id}.${generation}.${token}` }),
      );
      const driver = cliDriver(account.tool);
      const url = this.door?.reach("session", driver, launch.env);
      const launched = sessionMcpLaunch(
        launch,
        account.tool,
        folder,
        credential,
        this.socketPath,
        // The bearer the stdio bridge sends: the credential file's token.
        url ? { url, bearer: `${id}.${generation}.${token}` } : null,
      );
      // The CLI trusts the door's certificate, and a sandbox lets it reach the port.
      const prepared = url ? this.door.admit(launched, driver) : launched;
      this.services.audit.append({
        action: "mcp.accepted",
        resourceType: "session",
        resourceId: id,
        source: "user",
        outcome: "success",
        details: { count: grant.projectIds.length },
      });
      const tooled = {
        ...prepared,
        agentpierTools: { enabled: true, generation, selection: choices },
      };
      // The capability folder carries the credential the spawned bridge reads, and
      // for claude the plugin directory written below it. The bridge then connects
      // back to this socket, which is the path it was handed as --socket above.
      return [
        { access: "allow", path: folder },
        { access: "read", path: process.execPath },
        { access: "socket", path: this.socketPath },
      ].reduce((granted, grant) => addGrant(granted, grant), tooled);
    } catch (error) {
      this.discard(id);
      throw error;
    }
  }
  discard(id) {
    revokeSessionMcp(this.dataDir, id);
  }
  check(token) {
    const auth = checkSessionCapability(this.dataDir, token);
    this.current(auth.extra.grant);
    return auth;
  }
  /** Resolves a grant's resources as they are now. */
  current(grant) {
    const order = this.services.autopilot?.sessionOrder(grant.sessionId);
    if (grant.allResources) {
      const resources = this.resources();
      for (const [field, group] of Object.entries(fields))
        grant[field] = resources[group].map((resource) => resource.id);
    } else if (!order || order.attachedCwd) {
      grant.projectIds = reboundProjectIds(grant.projectIds, this.services.memory);
    }
    if (order || grant.id.startsWith(orderGrantPrefix)) {
      if (
        !order ||
        order.cleanup ||
        order.resources?.sessionId !== grant.sessionId ||
        (grant.id.startsWith(orderGrantPrefix) && grant.id !== orderGrantId(order.id))
      )
        throw problem(serverMessages.mcp.sessionAccessRevoked, 403);
      if (order.attachedCwd) {
        // A limited session keeps its original limits on previews and artifacts.
        grant.sessionTools = Boolean(grant.allResources);
        grant.scopes = grant.scopes.filter((scope) =>
          ["catalog:read", "runs:read", "runs:start", "runs:publish"].includes(scope),
        );
      }
      grant.id = orderGrantId(order.id);
      grant.projectIds = grant.projectIds.filter((id) => id === order.projectId);
      grant.allResources = false;
      grant.ownedRunsOnly = true;
    }
    return grant;
  }
  /** A session's grant while its capability is live, for a queued start; else null. */
  grantFor(id) {
    const grant = activeSessionGrant(this.dataDir, id);
    try {
      return grant && this.current(grant);
    } catch (error) {
      if (error.status === 403) return null;
      throw error;
    }
  }
  async verify(token) {
    // A reload saves the session's new generation only after it started the CLI,
    // under the session's lock, so the CLI's first request can come early. A
    // credential the server's record holds waits for that lock, then is checked.
    const id = sessionCredentialId(this.dataDir, token);
    await this.services.sessions.get(id);
    return this.check(token);
  }
  async revoke(id) {
    // Delete first, so an in-flight mutation rechecks a revoked grant immediately.
    this.discard(id);
    await this.services.previews?.closeSession(id, "revoked");
    writePrivate(path.join(grantDirectory(this.dataDir, id), "revoked.json"), {
      revokedAt: Date.now(),
    });
    this.services.audit.append({
      action: "mcp.revoked",
      resourceType: "session",
      resourceId: id,
      source: "user",
      outcome: "success",
    });
    return this.services.sessions.serial(async () => {
      const session = await this.services.sessions.metadata(id);
      if (session.agentpierTools) {
        session.agentpierTools.enabled = false;
        // Revoked again before the reload that Grant again waited for.
        delete session.agentpierTools.regranted;
      }
      await this.services.sessions.save(session);
      return session;
    });
  }
  /**
   * Grants revoked tools again with the session's own selection. The running CLI's
   * bridge holds the revoked credential, so access returns with the next Reload &
   * resume, which prepares a fresh one (`regranted` marks the wait).
   */
  async restore(id) {
    return this.services.sessions.serial(async () => {
      const session = await this.services.sessions.metadata(id);
      const tools = session.agentpierTools;
      // The server's session record decides, not the marker: a session revoked by an
      // older release has its marker in the session's own folder, which is not read.
      const marker = path.join(grantDirectory(this.dataDir, id), "revoked.json");
      if (!tools?.selection || tools.enabled || tools.regranted)
        throw problem(serverMessages.mcp.sessionToolsNotRevoked, 409);
      this.validate(this.following(id, tools.selection));
      fs.rmSync(marker, { force: true });
      session.agentpierTools = { ...tools, enabled: false, regranted: true };
      await this.services.sessions.save(session);
      this.services.audit.append({
        action: "mcp.restored",
        resourceType: "session",
        resourceId: id,
        source: "user",
        outcome: "success",
      });
      return session;
    });
  }
  async start() {
    const directory = path.dirname(this.socketPath);
    privatePath(directory, "/tmp");
    privateDirectory(directory);
    const active = await new Promise((resolve) => {
      const probe = net.createConnection(this.socketPath);
      probe.once("connect", () => {
        probe.destroy();
        resolve(true);
      });
      probe.once("error", (error) =>
        resolve(!["ENOENT", "ECONNREFUSED"].includes(error.code)),
      );
    });
    if (active) throw Error("AgentPier session MCP broker already running.");
    fs.rmSync(this.socketPath, { force: true });
    // Use the exact same tool registration and authorization rechecks as OAuth MCP.
    const access = {
      status: () => ({ available: true, mcpUrl: "http://localhost/mcp" }),
      publicRouter: (_req, _res, next) => next(),
      verifyAccessToken: (token) => this.verify(token),
      checkAccessToken: (token) => this.check(token),
    };
    this.transport = mcpHttpRouter({
      mcpAccess: access,
      mcpTools: this.services.mcpTools,
    });
    const app = express();
    app.disable("x-powered-by");
    app.use(this.transport.router);
    app.use((_error, _req, res, _next) =>
      res.status(400).json({ error: "Invalid session MCP request." }),
    );
    this.server = http.createServer(app);
    this.server.maxConnections = 64;
    await new Promise((resolve, reject) => {
      this.server.once("error", reject);
      this.server.listen(this.socketPath, resolve);
    });
    fs.chmodSync(this.socketPath, 0o600);
  }
  async close() {
    if (this.closed) return;
    this.closed = true;
    await this.ready;
    await this.transport.close();
    this.server.closeAllConnections();
    await new Promise((resolve) => this.server.close(resolve));
    fs.rmSync(this.socketPath, { force: true });
    // Grants survive a web-only restart; session stop/reload handles revocation.
  }
}
