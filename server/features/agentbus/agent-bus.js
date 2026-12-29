import { AgentBusBroker } from "./agentbus-broker.js";
import { hostRegistered } from "./agentbus-host-registration.js";
import { serverMessages } from "../../lib/i18n/de.js";
import { shellQuote as quote } from "../../lib/launch-serialization.js";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { createHash } from "node:crypto";
import { fileURLToPath } from "node:url";
import { problem } from "../../lib/storage.js";
import {
  trustedIdentities,
  loadLaunch,
} from "../../../vendor/agentbus/agentpier/runtime.js";
import { ensureDir, writeJsonAtomic } from "../../../vendor/agentbus/core/fsx.js";
import { peerKey } from "../../../vendor/agentbus/core/paths.js";
import { openQueue } from "../../../vendor/agentbus/core/queue.js";
import { addGrant } from "../nono/sandbox-grants.js";
import { classifyProjectFolder, runWorktreeRoot } from "../memory/project-folders.js";

import { AGENTBUS_VERSION as VERSION, trustedPeers } from "./agentbus-runtime.js";
import { cliDriver } from "../clis/drivers.js";
import { cliDefinition, isCodingCli } from "../clis/catalog.js";
import { agentBusPluginName, agentBusServerName } from "./agentbus-names.js";

const adapters = fileURLToPath(new URL("./", import.meta.url));

const idPattern = /^[A-Za-z0-9][A-Za-z0-9_-]{0,79}$/;
// Why a running session has not joined the bus yet: German text for logs and older
// clients, and a stable key the browser translates.
function registrationPending(tool) {
  const key = hostRegistered(tool)
    ? "serverConnectionPending"
    : isCodingCli(tool) && cliDefinition(tool).capabilities.hookTrust
      ? "codexRegistrationPending"
      : "nativeRegistrationPending";
  return { reason: serverMessages.agentbus[key], reasonKey: `agentbus.${key}` };
}

export class AgentBus {
  constructor({
    dataDir,
    home = os.homedir(),
    accounts,
    sessions,
    bindings,
    commands,
    classifyFolder,
  }) {
    this.dataDir = fs.realpathSync(dataDir);
    this.home = home;
    // Shared with project memory, which also counts registered child projects.
    this.classifyFolder =
      classifyFolder || ((cwd) => classifyProjectFolder(cwd, { home }));
    this.accounts = accounts;
    this.sessions = sessions;
    this.bindings = bindings;
    // Reaches the launch of an OpenCode session (requests/native-commands.js).
    this.commands = commands;
    this.root = path.join(this.dataDir, "agentbus");
    this.queues = new Map();
    this.broker = new AgentBusBroker(this);
    // An OpenCode session joins once its server answers; a peer lookup retries.
    if (commands)
      commands.onServer = (id) => void this.broker.openCode.serverUp(id).catch(() => {});
    this.ready = this.broker.ready;
  }

  queue(home) {
    let value = this.queues.get(home);
    if (!value) {
      value = openQueue(home);
      this.queues.set(home, value);
    }
    return value;
  }
  async prepare({
    id,
    account,
    cwd,
    launch,
    enabled = true,
    purpose,
    replace = false,
  } = {}) {
    if (enabled === false || purpose === "login")
      return { ...launch, agentbus: { enabled: false } };
    if (!idPattern.test(id || "")) throw problem(serverMessages.agentbus.invalidSession);
    const selected = this.accounts.get(account?.id);
    if (selected.tool !== account.tool)
      throw problem(serverMessages.common.profileChanged, 409);
    const canonical = fs.realpathSync(cwd);
    if (!fs.statSync(canonical).isDirectory())
      throw problem(serverMessages.common.invalidProjectDirectory);
    // The home folder and collection folders stand for no project, so the session
    // runs without AgentBus (unless its project already holds memory knowledge).
    // A pipeline run worktree keeps a bus of its own, so run agents never reach the
    // user's sessions or other runs; it only lists under its project root.
    const folder = await this.classifyFolder(canonical);
    if (folder.kind !== "project") return { ...launch, agentbus: { enabled: false } };
    const projectCwd = folder.cwd;
    const projectId = createHash("sha256").update(canonical).digest("hex");
    const home = path.join(this.root, "projects", projectId);
    ensureDir(path.join(home, "launches"));
    const existing = path.join(home, "launches", `${id}.json`);
    if (fs.existsSync(existing) && !replace)
      throw problem(serverMessages.agentbus.sessionAlreadyExists, 409);
    const originalEnv = { ...launch.env };
    const env = { ...originalEnv };
    delete env.AGENTBUS_HOME;
    delete env.AGENTPIER_AGENTBUS_SESSION;
    delete env.AGENTBUS_SOCKET_DIR;
    delete env.AGENTPIER_AGENTBUS_TOKEN;
    delete env.AGENTPIER_AGENTBUS_URL;
    const record = {
      id,
      projectId,
      cwd: canonical,
      ...(projectCwd !== canonical ? { projectCwd } : {}),
      accountId: selected.id,
      tool: selected.tool,
      command: launch.command,
      runtimeInterpreter:
        cliDriver(selected.tool).runtimeInterpreter?.(launch.command, originalEnv) ??
        null,
      node: process.execPath,
      codexHome: cliDriver("codex").configRoot(originalEnv, this.home),
      claudeSessionsDir: path.join(
        cliDriver("claude").configRoot(originalEnv, this.home),
        "sessions",
      ),
      createdAt: new Date().toISOString(),
    };
    const args = [...(launch.args || [])];
    const mcp = path.join(adapters, "agentbus-mcp.js");
    const hook = path.join(adapters, "agentbus-hook.js");
    const bridgeEnv = {
      AGENTPIER_AGENTBUS_SOCKET: this.broker.transport.socketPath,
      AGENTPIER_AGENTBUS_CAPABILITY_FILE: path.join(
        this.root,
        "sessions",
        id,
        "capability.json",
      ),
    };
    const driver = cliDriver(selected.tool);
    // Through the session tools door when it can be reached, else the stdio relay.
    const url = this.door?.reach("agentbus", driver, env);
    Object.assign(env, bridgeEnv);
    if (!driver.addSessionHooks) throw problem(serverMessages.common.unknownCliTool);
    const plugin = path.join(home, "adapters", id);
    this.accounts.get(selected.id);
    if (replace) this.broker.revoke(id);
    try {
      // Issued first: the URL form carries the token the relay reads from its file.
      const { token } = this.broker.access.issue(record);
      const server = url
        ? { name: agentBusServerName, url, bearer: `${id}.${token}` }
        : {
            name: agentBusServerName,
            command: process.execPath,
            args: [mcp],
            env: bridgeEnv,
          };
      driver.addSessionHooks(
        { args, env },
        {
          name: "AGENTBUS",
          script: hook,
          events: { SessionStart: 10, UserPromptSubmit: 10, SessionEnd: 3 },
          server,
          pluginFolder: () => {
            ensureDir(path.join(plugin, ".claude-plugin"));
            ensureDir(path.join(plugin, "hooks"));
            return plugin;
          },
          manifest: {
            name: agentBusPluginName,
            version: "1.0.0",
            description: "AgentBus for this AgentPier session",
            license: "MIT",
          },
          write: writeJsonAtomic,
          invalid: () =>
            problem(serverMessages.common.invalidTemporaryOpenCodeConfig, 409),
          quote,
        },
      );
      writeJsonAtomic(existing, record);
    } catch (error) {
      this.broker.revoke(id);
      try {
        fs.rmSync(path.join(home, "adapters", id), { recursive: true, force: true });
      } catch {}
      throw error;
    }
    const launched = {
      ...launch,
      args,
      env,
      agentbus: { enabled: true, projectId, version: VERSION },
    };
    // The CLI trusts the door's certificate, and a sandbox lets it reach the port.
    const prepared = url ? this.door.admit(launched, driver) : launched;
    // The CLI spawns the AgentBus MCP server and hooks with node, and they read their
    // capability file and then reach AgentPier over the broker socket, which file
    // access to that path does not confer. Queue, peers, identities and launch
    // records are the broker's alone: of the project's bus folder a session gets only
    // the plugin folder Claude Code loads its own hooks from.
    return [
      ...(fs.existsSync(plugin) ? [{ access: "allow", path: plugin }] : []),
      { access: "read", path: process.execPath },
      { access: "read", path: bridgeEnv.AGENTPIER_AGENTBUS_CAPABILITY_FILE },
      { access: "socket", path: this.broker.transport.socketPath },
    ].reduce((granted, grant) => addGrant(granted, grant), prepared);
  }
  async list() {
    const projects = new Map();
    const sessions = await this.sessions.list();
    await this.broker.hostRegistration.refresh(sessions);
    for (const session of sessions) {
      if (
        !session.agentbus?.enabled ||
        !idPattern.test(session.id) ||
        !/^\w{64}$/.test(session.agentbus.projectId || "")
      )
        continue;
      const h = path.join(this.root, "projects", session.agentbus.projectId);
      let launch;
      try {
        launch = loadLaunch(h, session.id);
      } catch {
        continue;
      }
      if (launch.accountId !== session.accountId || launch.tool !== session.tool)
        continue;
      let project = projects.get(launch.projectId);
      if (!project) {
        // Run worktrees launched by older releases still list under their root.
        const cwd =
          (typeof launch.projectCwd === "string" && launch.projectCwd) ||
          runWorktreeRoot(launch.cwd) ||
          launch.cwd;
        project = { id: launch.projectId, name: path.basename(cwd), cwd, sessions: [] };
        projects.set(launch.projectId, project);
      }
      const peers = trustedPeers(h).filter(
        (peer) => peer.agentpierSessionId === session.id,
      );
      let pending = 0;
      for (const peer of trustedIdentities(h).filter(
        (peer) => peer.agentpierSessionId === session.id,
      ))
        try {
          pending += this.queue(h).summary(peer.key).count;
        } catch {}
      const reloadRequired = session.agentbus.version !== VERSION;
      let generation;
      try {
        generation = this.broker.access.record(session.id).record.generation;
      } catch {}
      const registered =
        !reloadRequired &&
        session.status === "running" &&
        Boolean(generation) &&
        this.broker.hostRegistration.reachable(session) &&
        peers.some((peer) => peer.alive && peer.brokerGeneration === generation);
      project.sessions.push({
        id: session.id,
        name: session.name,
        tool: session.tool,
        status: session.status,
        pending,
        registered,
        ...(reloadRequired ? { reasonCode: "AGENTBUS_RELOAD_REQUIRED" } : {}),
        ...(session.status === "running" && !registered && !reloadRequired
          ? registrationPending(session.tool)
          : {}),
      });
    }
    return {
      bundled: true,
      version: VERSION,
      projects: [...projects.values()],
      // German text for logs and older clients; browsers translate by noteKey.
      note: serverMessages.agentbus.overviewNotice,
      noteKey: "agentbus.overviewNotice",
    };
  }
  async discard({ id, projectId }) {
    if (!idPattern.test(id || "") || !/^[a-f0-9]{64}$/.test(projectId || "")) return;
    if ((await this.sessions.list()).some((session) => session.id === id)) return;
    const home = path.join(this.root, "projects", projectId);
    loadLaunch(home, id);
    if (trustedPeers(home).some((peer) => peer.agentpierSessionId === id && peer.alive))
      return;
    this.broker.revoke(id);
    fs.rmSync(path.join(home, "launches", `${id}.json`), { force: true });
    fs.rmSync(path.join(home, "adapters", id), {
      recursive: true,
      force: true,
    });
  }
  async messages(projectId, { page = 1 } = {}) {
    if (
      typeof projectId !== "string" ||
      !/^[a-f0-9]{64}$/.test(projectId) ||
      !Number.isInteger(page) ||
      page < 1 ||
      page > 10000
    )
      throw problem(serverMessages.agentbus.invalidHistoryPage);
    const sessions = (await this.sessions.list()).filter(
      (session) => session.agentbus?.enabled && session.agentbus.projectId === projectId,
    );
    if (!sessions.length) throw problem(serverMessages.agentbus.projectNotFound, 404);
    const h = path.join(this.root, "projects", projectId);
    const owned = new Set();
    for (const session of sessions)
      try {
        const launch = loadLaunch(h, session.id);
        if (launch.accountId === session.accountId && launch.tool === session.tool)
          owned.add(session.id);
      } catch {}
    if (!owned.size) throw problem(serverMessages.agentbus.projectNotFound, 404);
    const peers = trustedIdentities(h).filter((peer) =>
      owned.has(peer.agentpierSessionId),
    );
    const byKey = new Map(peers.map((peer) => [peer.key, peer]));
    // Peers by their AgentPier session's name; the peer name stays the fallback.
    const sessionNames = new Map(sessions.map((session) => [session.id, session.name]));
    const nameOf = (peer) => sessionNames.get(peer.agentpierSessionId) || peer.name;
    const items = new Map();
    let scanned = 0;
    let truncated = false;
    scan: for (const recipient of peers) {
      let rows;
      try {
        rows = this.queue(h).rows({ recipient: recipient.key, limit: 5001 - scanned });
      } catch {
        continue;
      }
      for (const message of rows) {
        if (++scanned > 5000) {
          truncated = true;
          break scan;
        }
        try {
          const key = peerKey(message.from?.runtime, message.from?.sessionId);
          const sender = byKey.get(key);
          if (!sender) continue;
          const createdAt = new Date(message.ts).toISOString();
          items.set(message.id, {
            id: message.id,
            from: { name: nameOf(sender), tool: sender.runtime, key },
            to: {
              name: nameOf(recipient),
              tool: recipient.runtime,
              key: recipient.key,
            },
            text: message.text,
            createdAt,
            status: message.status === "acked" ? "read" : "pending",
          });
        } catch {
          /* Invalid or concurrently changed rows do not become public history. */
        }
      }
    }
    const sorted = [...items.values()].sort(
      (a, b) => b.createdAt.localeCompare(a.createdAt) || b.id.localeCompare(a.id),
    );
    // A page past the last one shows the last one (the browser follows `page`).
    const shown = Math.min(page, Math.max(1, Math.ceil(sorted.length / 20)));
    return {
      projectId,
      page: shown,
      pageSize: 20,
      total: sorted.length,
      items: sorted.slice((shown - 1) * 20, shown * 20),
      truncated,
      ...(truncated
        ? {
            note: serverMessages.agentbus.historyScanLimit,
            noteKey: "agentbus.historyScanLimit",
          }
        : {}),
    };
  }
  revoke(id) {
    this.broker.revoke(id);
  }
  async close() {
    await this.broker.close();
    for (const queue of this.queues.values()) queue.close();
    this.queues.clear();
  } // Runtime files and peers survive server restarts with their tmux sessions.
}
