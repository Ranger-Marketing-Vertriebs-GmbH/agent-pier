import { refreshOpenStartup, refreshStartupPrompts } from "./claude-startup-prompts.js";
import { refreshCodexScreens } from "./codex-model-question.js";
import { hookLaunchIdentity } from "./codex-hook-trust.js";
import fs from "node:fs/promises";
import { writeFileSync, renameSync } from "node:fs";
import path from "node:path";
import net from "node:net";
import { createHash, createHmac, randomUUID, timingSafeEqual } from "node:crypto";
import { problem } from "../../lib/storage.js";
import { requestCopy as copy } from "../../lib/i18n/de/requests.js";
import { prepareRequests } from "./request-launch.js";
import {
  claimLaunchFolder,
  ownedFolder,
  removeLaunchFiles,
  requestFolders,
} from "./request-storage.js";
import { launchFile, sessionFolder } from "../sessions/session-own-folder.js";
import { refreshClaudeRuntime, confirmClaudeRuntime } from "./claude-runtime.js";
import { hookScript } from "./claude-hook-handover.js";
import { endCause, startupPresentations } from "./request-endings.js";
import { validSession, requestValue, answerValue } from "./request-validation.js";
import { messages, send } from "./wire.js";
import { nativePushValue } from "./native-push.js";
import { listenClaudeMod } from "../claude-mod/claude-mod-socket.js";
import { createModOwner } from "../claude-mod/claude-mod-owner.js";
import { NativeCommands } from "./native-commands.js";
import { RequestNotices } from "./request-notices.js";
import { inboxEntry, sessionEntry } from "./request-views.js";
import { RequestApprovals } from "./request-approvals.js";
import { answerDecision, autoAnswer, deliver } from "./request-delivery.js";
import { CODING_CLI_IDS, isCodingCli, cliDefinition } from "../clis/catalog.js";
import { cliDriver } from "../clis/drivers.js";
export { terminalNoticeMs } from "./request-notices.js";
// A prompt already answered, changed or gone; names who claimed it when known.
const stale = (entry) =>
  Object.assign(problem(copy.stale, 409), {
    stale: true,
    ...(entry?.claimedBy ? { answeredBy: entry.claimedBy } : {}),
  });
// Who answers: the owner (HTTP, the default), an agent of its session or Telegram.
const actorOf = (actor) =>
  actor?.kind === "agent" && typeof actor.assistantId === "string"
    ? { actor: "agent", assistantId: actor.assistantId }
    : { actor: actor?.kind === "telegram" ? "telegram" : "owner" };
const equal = (a, b) =>
  typeof a === "string" &&
  typeof b === "string" &&
  a.length === b.length &&
  timingSafeEqual(Buffer.from(a), Buffer.from(b));

export class RequestBroker {
  /**
   * `onNative(sessionId, push)` receives the authenticated owner's push hints
   * (native-push.js): activity, streamed reply text and its end. `onChange(sessionId)`
   * hears what a session's request list shows besides its requests (created, ended and
   * answered ones reach `onEvent`): a touch, a claim, a terminal notice, a reload.
   */
  constructor({
    dataDir,
    sessions,
    onEvent = () => {},
    onNative = () => {},
    onLaunch = () => {},
    onChange = () => {},
    modCommands = null,
    commands = new NativeCommands(),
  }) {
    Object.assign(this, requestFolders(dataDir));
    this.sessions = sessions;
    this.onEvent = onEvent;
    this.onNative = onNative;
    this.onChange = onChange;
    // A new launch or a discarded session: what its last CLI reported is over.
    this.onLaunch = onLaunch;
    this.entries = new Map();
    this.clients = new Set();
    this.deliveries = new Map();
    this.created = new Set();
    this.claudeReloadRequired = new Set();
    // Remembered approvals and the default list answer requests without a card.
    this.approvals = new RequestApprovals({
      directory: this.stateDirectory,
      legacyDirectory: this.directory,
    });
    // Latest Claude approval per session that left chat for the terminal.
    this.notices = new RequestNotices({ onChange: (id) => this.changed(id) });
    const hash = createHash("sha256")
      .update(path.resolve(dataDir))
      .digest("hex")
      .slice(0, 20);
    this.socketPath = `/tmp/agentpier-requests-${process.getuid?.() ?? "user"}-${hash}/bridge.sock`;
    // The Claude Code bridge mod speaks HTTP; it gets a socket of its own beside it.
    this.modSocketPath = path.join(path.dirname(this.socketPath), "claude-mod.sock");
    this.modOwners = createModOwner({ file: (id) => this.file(id), sessions });
    // ClaudeModCommands: the mod's command long-poll (none: the route answers 404).
    this.modCommands = modCommands;
    // Commands to the owner of a native channel, answered on it (native-commands.js).
    this.commands = commands;
    this.ready = this.start();
  }
  async start() {
    for (const folder of [this.directory, this.runtimeDirectory, this.stateDirectory])
      await ownedFolder(folder, "Unsafe native request storage");
    try {
      const created = JSON.parse(
        await fs.readFile(path.join(this.directory, "created.json"), "utf8"),
      );
      if (Array.isArray(created))
        this.created = new Set(
          created
            .filter((id) => typeof id === "string" && /^[a-f0-9]{64}$/.test(id))
            .slice(-10000),
        );
    } catch (error) {
      if (error.code !== "ENOENT") throw error;
    }
    const directory = path.dirname(this.socketPath);
    await ownedFolder(directory, "Unsafe native request socket directory");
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
    if (active) throw Error("Native request broker already running");
    this.claudeReloadRequired = await refreshClaudeRuntime(
      this.directory,
      this.runtimeDirectory,
    );
    for (const id of this.claudeReloadRequired) this.changed(id);
    await fs.rm(this.socketPath, { force: true });
    this.server = net.createServer((socket) => this.connection(socket));
    await new Promise((resolve, reject) => {
      this.server.once("error", reject);
      this.server.listen(this.socketPath, resolve);
    });
    await fs.chmod(this.socketPath, 0o600);
    const { modCommands: commands } = this;
    this.modServer = await listenClaudeMod({
      socketPath: this.modSocketPath,
      authenticate: (id, token) => this.modOwners.owner(id, token),
      deliver: (owner, { events, prompts }) =>
        this.notify(owner.id, { type: "claude-mod", events, prompts }),
      poll: commands && ((...args) => commands.poll(...args)),
    });
  }
  file(id) {
    if (!validSession(id)) throw problem(copy.session);
    return launchFile(this.directory, id);
  }
  /** The folder a new launch of `id` keeps its files in, created; `file` reads it. */
  async claim(id) {
    if (!validSession(id)) throw problem(copy.session);
    return claimLaunchFolder(this.directory, id);
  }
  prepare(input) {
    return this.ready.then(() => {
      // Whatever the last launch's CLI reported in memory is over.
      if (validSession(input?.id)) this.launched(input.id);
      return prepareRequests(this, input);
    });
  }
  /** `extra`: who answered (actorOf) or why the request ended (`{ cause }`). */
  emit(entry, action, source = "system", outcome = "success", decision, extra) {
    if (action === "request.created") {
      if (this.created.has(entry.id)) return;
      this.created.add(entry.id);
      if (this.created.size > 10000)
        this.created.delete(this.created.values().next().value);
      const file = path.join(this.directory, "created.json");
      const temporary = `${file}.${randomUUID()}.tmp`;
      writeFileSync(temporary, JSON.stringify([...this.created]), {
        mode: 0o600,
        flag: "wx",
      });
      renameSync(temporary, file);
    }
    try {
      Promise.resolve(
        this.onEvent({
          action,
          resourceType: "request",
          resourceId: entry.id,
          sessionId: entry.sessionId,
          kind: entry.kind,
          outcome,
          source,
          details: {
            kind: entry.kind,
            // Claude's startup screens are not tool permissions; stats count them apart.
            ...(startupPresentations.includes(entry.presentation)
              ? { startup: true }
              : {}),
            ...(decision ? { decision } : {}),
            ...extra,
          },
        }),
      ).catch(() => {});
    } catch {}
  }
  /** A request ended without an answer from chat; `cause` says why (request-endings.js). */
  expired(entry, cause) {
    this.emit(entry, "request.expired", "system", "success", undefined, { cause });
  }
  /** Claude now shows its own approval dialog; chat must not just go blank. */
  terminalNotice(entry) {
    this.notices.terminal(entry);
  }
  /** Chat moved on (a message reached the terminal): the notice is history. */
  clearNotice(sessionId) {
    this.notices.clear(sessionId);
  }
  notice(sessionId) {
    return this.notices.get(sessionId);
  }
  /** What the session's request list shows changed outside `onEvent`. */
  changed(sessionId) {
    try {
      this.onChange(sessionId);
    } catch {
      /* Advisory: the next read still sees the change. */
    }
  }
  connection(socket) {
    if (this.clients.size >= 128) {
      socket.destroy();
      return;
    }
    this.clients.add(socket);
    const authenticationTimeout = setTimeout(() => socket.destroy(), 2000);
    authenticationTimeout.unref();
    let owner;
    let queue = Promise.resolve();
    messages(socket, (message) => {
      // A delivery's result never waits behind a publish: answering a new request
      // automatically (autoAnswer) waits for it inside that queue.
      if (message.type === "result" && owner) {
        const delivery = this.deliveries.get(message.delivery);
        if (delivery?.socket === socket) delivery.finish(message.status);
        return;
      }
      if (owner && this.commands.receive(socket, message)) return;
      queue = queue.then(async () => {
        if (!owner) {
          if (
            message.type !== "hello" ||
            !validSession(message.sessionId) ||
            typeof message.epoch !== "string" ||
            message.epoch.length > 100
          )
            throw Error("Invalid native channel");
          const launch = JSON.parse(
            await fs.readFile(this.file(message.sessionId), "utf8"),
          );
          if (!equal(message.token, launch.token)) throw Error("Invalid native channel");
          owner = { ...launch, epoch: message.epoch };
          await confirmClaudeRuntime(this, owner, message.adapterVersion);
          if (socket.destroyed) return;
          clearTimeout(authenticationTimeout);
          socket.owner = owner;
          this.commands.joined(socket, message);
          for (const client of this.clients)
            if (
              client !== socket &&
              client.owner?.id === owner.id &&
              client.owner?.epoch === owner.epoch
            ) {
              // The same channel again (a reconnect, or a hook that took over from
              // an outdated one): its requests continue on this socket.
              for (const entry of this.entries.values())
                if (entry.socket === client) entry.socket = socket;
              client.destroy();
            }
          // A Claude hook learns which hook file is current (claude-hook-handover.js).
          send(socket, {
            type: "ready",
            ...(owner.tool === "claude" ? { hook: hookScript } : {}),
          });
          return;
        }
        const push = nativePushValue(message);
        if (push) return this.push(socket, owner, push);
        if (typeof message.key !== "string" || !message.key || message.key.length > 1000)
          throw Error("Invalid native occurrence");
        const id = createHmac("sha256", owner.token)
          .update(JSON.stringify([owner.epoch, message.key]))
          .digest("hex");
        if (message.type === "resolved") {
          const old = this.entries.get(id);
          if (old?.socket === socket) {
            if (old.presentation === "codexHookTrust" && message.outcome === "trusted")
              old.nativeOutcome = "trusted";
            this.entries.delete(id);
            if (message.outcome === "timeout") this.terminalNotice(old);
            this.expired(old, endCause(message.outcome));
          }
          return;
        }
        if (message.type !== "publish" || this.entries.has(id)) return;
        const session = await this.sessions.get(owner.id);
        if (socket.destroyed) return;
        if (
          session.status !== "running" ||
          session.accountId !== owner.accountId ||
          session.tool !== owner.tool ||
          !session.nativeRequests?.enabled
        )
          throw Error("Native owner unavailable");
        const entry = {
          ...requestValue(message.request),
          id,
          sessionId: owner.id,
          accountId: owner.accountId,
          launchIdentity: hookLaunchIdentity(owner),
          revision: 1,
          status: "pending",
          source: owner.tool,
          createdAt: new Date().toISOString(),
          key: message.key,
          socket,
        };
        if (
          owner.tool === "claude" &&
          entry.kind === "permission" &&
          entry.subject?.tool === "AskUserQuestion"
        )
          entry.presentation = "claudeLegacyQuestion";
        if (
          [...this.entries.values()].filter((e) => e.sessionId === owner.id).length >= 100
        )
          throw Error("Too many native requests");
        if (await autoAnswer(this, entry, session)) return;
        if (socket.destroyed || this.entries.has(id)) return;
        this.entries.set(id, entry);
        this.notices.clear(owner.id);
        this.emit(entry, "request.created");
      });
      return queue;
    });
    socket.on("error", () => {});
    socket.on("close", () => {
      clearTimeout(authenticationTimeout);
      this.clients.delete(socket);
      this.commands.left(socket);
      // A native owner that went away streams nothing any more.
      for (const runId of socket.runs || [])
        this.notify(owner.id, { type: "stream-end", runId });
      if (socket.preparing) this.notify(owner.id, { type: "preparing" });
      for (const [id, entry] of this.entries)
        if (entry.socket === socket) {
          this.entries.delete(id);
          this.expired(entry, "socket");
        }
      for (const delivery of this.deliveries.values())
        if (delivery.socket === socket) delivery.finish("unknown");
    });
  }
  /**
   * A push names no session of its own: it always belongs to the owner this socket
   * authenticated as, and only while that session runs on the same profile.
   */
  async push(socket, owner, push) {
    socket.verified ??= this.sessions.get(owner.id).then(
      (session) =>
        session.status === "running" &&
        session.accountId === owner.accountId &&
        session.tool === owner.tool,
      () => false,
    );
    if (!(await socket.verified)) throw Error("Native owner unavailable");
    // Only a Claude Code owner reports MessageDisplay batches.
    if (push.type === "claude-display" && owner.tool !== "claude") return;
    if (push.type === "stream") {
      socket.runs ??= new Set();
      socket.runs.add(push.runId);
      if (socket.runs.size > 64) socket.runs.delete(socket.runs.values().next().value);
    }
    if (push.type === "stream-end" && push.runId) socket.runs?.delete(push.runId);
    if (push.type === "preparing") socket.preparing = Boolean(push.name);
    if (push.type === "stream-cut") return this.commands.onCut(owner.id, push);
    if (push.type === "tasks") return this.commands.tasks(socket, push); // native-commands.js
    if (push.type === "server") return this.commands.server(socket, push);
    send(socket, (await this.notify(owner.id, push))?.reply); // A claim's result.
  }
  launched(sessionId) {
    this.commands.forget(sessionId);
    try {
      this.onLaunch(sessionId);
    } catch {
      /* Advisory, like a push. */
    }
  }
  notify(sessionId, push) {
    try {
      return this.onNative(sessionId, push);
    } catch {
      /* A hint is advisory; the watcher and the probe still see the change. */
    }
  }
  hasPending(sessionId) {
    return [...this.entries.values()].some((entry) => entry.sessionId === sessionId);
  }
  /** Whether the one open request is the main conversation's own, not a subagent's. */
  mainAsks(sessionId) {
    const open = [...this.entries.values()].filter((e) => e.sessionId === sessionId);
    return open.length === 1 && !open[0].subject?.agent;
  }
  /** hasPending() after an open startup dialog was compared with the screen. */
  async stillPending(sessionId) {
    await refreshOpenStartup(this, sessionId).catch(() => {});
    await refreshCodexScreens(this, sessionId);
    return this.hasPending(sessionId);
  }
  /**
   * Every open request of every session, for the owner's inbox. Unlike list() it has
   * no side effects: nothing is discarded, refreshed or announced, and the entries
   * carry only what the session's own request list shows.
   */
  listAll() {
    return [...this.entries.values()].map(inboxEntry);
  }
  async launchIdentity(id) {
    return hookLaunchIdentity(JSON.parse(await fs.readFile(this.file(id), "utf8")));
  }
  async list(sessionId) {
    const session = await this.sessions.get(sessionId);
    if (session.status !== "running")
      await this.discard(sessionId, { removeLaunch: false });
    await refreshStartupPrompts(this, session);
    // A terminal briefly unavailable (reload, stop) leaves the list as it is.
    if (session.status === "running") await refreshCodexScreens(this, sessionId);
    const now = Date.now();
    const notice = this.notice(sessionId);
    return {
      ...(session.status === "running" && this.claudeReloadRequired.has(sessionId)
        ? { integration: { reloadRequired: true } }
        : {}),
      ...(notice ? { notice } : {}),
      requests: [...this.entries.values()]
        .filter((e) => e.sessionId === sessionId)
        .map((entry) => sessionEntry(entry, now)),
    };
  }
  /**
   * The first answer wins: the claim (status `responding`) is taken synchronously,
   * so every later answer, the owner's or an agent's, is stale. `actor`: null for
   * the owner, `{ kind: "agent", assistantId }` or `{ kind: "telegram" }`.
   */
  async answer(sessionId, id, input, handoff = false, actor = null) {
    const by = actorOf(actor);
    const source = by.actor === "agent" ? "system" : "user";
    const session = await this.sessions.get(sessionId);
    const entry = this.entries.get(id);
    if (
      session.status !== "running" ||
      !entry ||
      entry.sessionId !== sessionId ||
      // An uncertain delivery can still be released to the terminal; the
      // native side reports stale if it already consumed the answer.
      !(
        entry.status === "pending" ||
        (handoff &&
          entry.status === "unknown" &&
          isCodingCli(entry.source) &&
          cliDefinition(entry.source).capabilities.requestHandoff)
      ) ||
      entry.revision !== input?.expectedRevision ||
      (!entry.local && entry.socket.destroyed)
    )
      throw stale(entry?.sessionId === sessionId ? entry : null);
    if (entry.presentation === "claudeLegacyQuestion" && !handoff)
      throw problem(copy.invalid, 400);
    let answer = handoff ? { handoff: true } : answerValue(entry, input);
    // "Allow in this session/project" answers the CLI with its own "allow once".
    const remembered = handoff ? null : this.approvals.remembering(answer.choice);
    // Only the owner remembers approvals; an agent answers this call alone.
    if (remembered && by.actor === "agent") throw problem(copy.invalid, 400);
    if (remembered) answer = { choice: this.approvals.nativeChoice(entry) };
    if (entry.local && entry.presentation !== "codexHookTrust" && handoff)
      return this.list(sessionId);
    // Startup dialogs AgentPier answers in the terminal itself (each CLI's driver).
    const local = Object.assign(
      {},
      ...CODING_CLI_IDS.map((cli) => cliDriver(cli).startupDialogs),
    )[entry.presentation];
    entry.claimedBy = by.actor;
    if (local && !handoff) {
      entry.status = "responding";
      entry.revision++;
      this.changed(sessionId);
      try {
        await local(this, entry, answer.choice);
        this.entries.delete(id);
        this.emit(
          entry,
          "request.answered",
          source,
          "success",
          ["exit", "no", "skip", "decline", "cancel"].includes(answer.choice)
            ? "deny"
            : "allow",
          by,
        );
        return this.list(sessionId);
      } catch (error) {
        // Keep a retryable, visible request after native config-write failures.
        entry.status = "pending";
        delete entry.claimedBy;
        this.changed(sessionId);
        throw error;
      }
    }
    entry.status = "responding";
    entry.revision++;
    this.changed(sessionId);
    const status = await deliver(this, entry.socket, entry.key, answer);
    if (status === "answered") {
      this.entries.delete(id);
      if (handoff) this.terminalNotice(entry);
      // The call is allowed either way; a rule that cannot be saved asks next time.
      if (remembered)
        await this.approvals.remember(entry, remembered, session).catch(() => {});
      this.emit(
        entry,
        handoff ? "request.handed-off" : "request.answered",
        source,
        "success",
        answerDecision(entry, input, answer, { handoff, remembered }),
        by,
      );
    } else if (status === "stale") {
      this.entries.delete(id);
      this.changed(sessionId);
      throw stale();
    } else {
      entry.status = "unknown";
      this.emit(entry, "request.answered", source, "failure", undefined, by);
      throw problem(copy.unknown, 409);
    }
    return this.list(sessionId);
  }
  /** Records that a dialog is in use so other devices do not take it over. */
  async touch(sessionId, id, input) {
    const session = await this.sessions.get(sessionId);
    const entry = this.entries.get(id);
    if (session.status !== "running" || !entry || entry.sessionId !== sessionId)
      throw stale();
    if (typeof input?.client !== "string" || !/^[A-Za-z0-9_-]{1,100}$/.test(input.client))
      throw problem(copy.invalid, 400);
    entry.interaction = { client: input.client, at: Date.now() };
    this.changed(sessionId);
    return {};
  }
  handoff(sessionId, id, input) {
    return this.answer(sessionId, id, input, true);
  }
  /** A file of the session's current launch, never outside that launch's folder. */
  sessionPath(sessionId, suffix) {
    if (!validSession(sessionId)) throw problem(copy.session);
    const folder = path.resolve(sessionFolder(this.directory, sessionId));
    const file = path.resolve(folder, `${sessionId}${suffix}`);
    if (!file.startsWith(folder + path.sep)) throw problem(copy.session);
    return file;
  }
  async discard(sessionId, { removeLaunch = true } = {}) {
    // Only a session id can name launch files; anything else removes nothing.
    if (!validSession(sessionId)) return;
    this.notices.clear(sessionId);
    this.modOwners.forget(sessionId);
    this.launched(sessionId);
    for (const socket of this.clients)
      if (socket.owner?.id === sessionId) socket.destroy();
    for (const [id, entry] of this.entries)
      if (entry.sessionId === sessionId) {
        this.entries.delete(id);
        this.expired(entry, "discard");
      }
    if (removeLaunch) {
      if (this.claudeReloadRequired.delete(sessionId)) this.changed(sessionId);
      await removeLaunchFiles(this.directory, sessionId);
    }
  }
  async close() {
    await this.ready;
    if (this.closed) return;
    this.closed = true;
    this.notices.close();
    for (const socket of this.clients) socket.destroy();
    await this.modServer?.close();
    await new Promise((resolve) => this.server.close(resolve));
    await fs.rm(this.socketPath, { force: true });
  }
}
