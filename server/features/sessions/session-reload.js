import { serverMessages } from "../../lib/i18n/de.js";
import { accountSwitchTargets } from "../../application/session-account-transfer.js";
import { validId } from "./session-validation.js";
import { problem } from "../../lib/storage.js";
import { isCodingCli } from "../clis/catalog.js";
import { cliDriver } from "../clis/drivers.js";
import { AccountSwitchStartup } from "./account-switch-startup.js";
import { SANDBOX_REFUSED } from "../nono/sandbox-refusal.js";

const failureMessage = serverMessages.sessionReload.failed;
// An outdated or unsupported CLI, or a sandbox that cannot start, names itself instead
// of the general failure.
const named = ["CLI_UPDATE_REQUIRED", "CLI_VERSION_UNSUPPORTED", SANDBOX_REFUSED];
const failure = (error) => (named.includes(error?.code) ? error.message : failureMessage);
const uuid = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
const active = (state) => ["waiting", "reloading"].includes(state);
const sameRoute = (a, b) => !!a && !!b && a.mode === b.mode && a.source === b.source;

/** The route a reload would use differs from the running one (reasoning carriers of the
 * old route are dropped on the new one). Null when unknown or unchanged. */
function routeChange(services, session) {
  const from = session.provider?.route;
  const id = session.access?.providerConnectionId;
  if (!from || !id || !services.providerConnections) return null;
  let to;
  try {
    to = services.providerConnections.get(id).toolRoutes?.[session.tool] ?? null;
  } catch {
    return null;
  }
  return sameRoute(from, to) ? null : { from, to };
}

/**
 * The startup prompt that holds a resumed CLI, from the driver's own blocking-screen
 * reader (Codex's hook review and hooks browser, Claude Code's startup dialogs): `{
 * kind }` with `hook-review`, `folder-trust` or `startup` (another recognised dialog),
 * or null. Read only while a reload waits for its conversation, from the pane the
 * status's activity reading captured (a capture of its own only without one).
 */
async function startupPrompt(services, session) {
  if (session.status !== "running" || !isCodingCli(session.tool)) return null;
  const blockingScreen = cliDriver(session.tool).tui.blockingScreen;
  if (!blockingScreen || !services.activity?.screen) return null;
  let blocking;
  try {
    // The status read the activity just before: its capture is this pane.
    const raw =
      services.activity.lastScreen?.(session.id) ??
      (await services.activity.screen(session));
    blocking = blockingScreen(raw, { cwd: session.cwd, started: true, session });
  } catch {
    return null;
  }
  if (!blocking) return null;
  // Questions the switch answers itself need nobody.
  if (
    session.reload?.targetAccountId === session.accountId &&
    cliDriver(session.tool).tui.answeredBySwitch?.(blocking.dialog)
  )
    return null;
  if (blocking.dialog === "trust") return { kind: "folder-trust" };
  if (typeof blocking.count === "number") return { kind: "hook-review" };
  return { kind: "startup" };
}

/** Durable intent; interrupted reloads are never automatically replayed. */
export class SessionReload {
  constructor({
    services,
    pollMs = 1000,
    readinessMs = 0,
    modelCheckMs = 3000,
    startup = {},
  }) {
    this.services = services;
    this.queue = Promise.resolve();
    this.closed = false;
    this.pending = new Set();
    this.pollMs = pollMs;
    this.readinessMs = readinessMs;
    // How long a completed reload waits for the resumed CLI to show its model.
    this.modelCheckMs = modelCheckMs;
    this.startup = new AccountSwitchStartup({ services, ...startup });
    // Called with the session id after every write of its reload state (assigned by
    // the wiring: the live `session.reload` topic).
    this.onChange = null;
  }
  changed(id) {
    try {
      this.onChange?.(id);
    } catch {
      console.error("AgentPier could not announce a session reload.");
    }
  }
  serial(operation) {
    const next = this.queue.then(operation);
    this.queue = next.catch(() => {});
    return next;
  }
  async initialize() {
    for (const session of await this.services.sessions.list()) {
      if (session.reload?.state === "waiting") this.pending.add(session.id);
      if (
        ["reloading", "failed"].includes(session.reload?.state) &&
        session.reload.replacementStarted &&
        session.status === "running"
      )
        this.pending.add(session.id);
      else if (session.reload?.state === "reloading")
        await this.save(session, { state: "failed", error: failureMessage });
    }
    if (this.pollMs) {
      this.timer = setInterval(() => this.poll().catch(() => {}), this.pollMs);
      this.timer.unref();
    }
  }
  async inspect(id) {
    const { sessions, bindings, activity } = this.services;
    const session = await sessions.get(id);
    const supported =
      isCodingCli(session.tool) &&
      !session.purpose &&
      !session.pipeline &&
      !session.imported?.historyOnly;
    const recovery =
      ["failed", "reloading"].includes(session.reload?.state) &&
      (session.reload?.replacementStarted === true || session.status === "stopped");
    const native = supported ? await bindings.resolve(session) : null;
    const nativeId = (recovery ? session.reload.nativeId : null) || native?.id || null;
    return {
      session,
      value: {
        eligible: supported && !!nativeId,
        accountTargets: accountSwitchTargets(this.services, session),
        accountId: session.accountId,
        targetAccountId: session.reload?.targetAccountId || null,
        reason: !supported
          ? "unsupported-session"
          : !nativeId
            ? "native-session-unverified"
            : null,
        nativeId,
        activity: await activity.read(session),
        state: session.reload?.state || "idle",
        error: session.reload?.error || null,
        // What a retry alone does not change; the general failure is the state itself.
        cause: [undefined, failureMessage].includes(session.reload?.error)
          ? null
          : session.reload.error,
        requestId: session.reload?.requestId || null,
        routeChange: routeChange(this.services, session),
        modelFallback: session.reload?.modelFallback || null,
        prompt:
          session.reload?.state === "reloading"
            ? await startupPrompt(this.services, session)
            : null,
        // REA and Craft Anything (session-tools.js): the installed ones and this
        // session's grant, which a reload attaches; the dialog changes the grant.
        tools: {
          available: supported
            ? (this.services.sessionTools?.available() ?? []).map((tool) => tool.id)
            : [],
          granted: session.toolAccess ?? [],
        },
      },
    };
  }
  async status(id) {
    return (await this.inspect(id)).value;
  }
  async save(session, patch) {
    const current = await this.services.sessions.get(session.id);
    session.reload = { ...current.reload, ...patch, updatedAt: new Date().toISOString() };
    await this.services.sessions.updateReload(session.id, session.reload);
    if (session.reload.state !== "reloading") this.startup.forget(session.id);
    this.changed(session.id);
  }
  withAccounts(session, targetAccountId, operation) {
    const reserve = this.services.withAccountUsage || ((_id, run) => run());
    return reserve(session.accountId, () =>
      targetAccountId && targetAccountId !== session.accountId
        ? reserve(targetAccountId, operation)
        : operation(),
    );
  }
  /** `current` re-checks the caller's precondition once the request has the queue;
   * when it fails, the request returns null without touching the session. */
  request(id, body = {}, { current } = {}) {
    return this.serial(async () => {
      if (this.closed) throw problem(serverMessages.sessionReload.shuttingDown, 503);
      if (
        !uuid.test(body.requestId || "") ||
        !["now", "when-idle"].includes(body.mode) ||
        (body.interrupt !== undefined && typeof body.interrupt !== "boolean")
      )
        throw problem(serverMessages.sessionReload.invalidRequest);
      if (body.targetAccountId !== undefined) validId(body.targetAccountId);
      const { session, value } = await this.inspect(id);
      if (current && !(await current(session))) return null;
      if (
        session.reload?.requestId === body.requestId ||
        session.reload?.previousRequestIds?.includes(body.requestId)
      )
        return value;
      if ((session.reload?.previousRequestIds?.length || 0) >= 1000)
        throw problem(serverMessages.sessionReload.requestLimit, 409);
      if (active(value.state)) throw problem(serverMessages.sessionReload.pending, 409);
      if (!value.eligible)
        throw problem(serverMessages.sessionReload.noVerifiedConversation, 409);
      if (
        body.mode === "now" &&
        session.status === "running" &&
        value.activity.state !== "idle" &&
        body.interrupt !== true
      )
        throw problem(serverMessages.sessionReload.confirmInterruption, 409);
      return this.withAccounts(session, body.targetAccountId, async () => {
        // Resolve history, account, executable and model before recording any destructive intent.
        const plan = await this.services.prepareReload(
          session,
          value.nativeId,
          body.targetAccountId,
        );
        const previousRequestIds = [
          ...(session.reload?.previousRequestIds || []),
          ...(session.reload?.requestId ? [session.reload.requestId] : []),
        ];
        await this.save(session, {
          state:
            body.mode === "when-idle" &&
            session.status === "running" &&
            value.activity.state !== "idle"
              ? "waiting"
              : "reloading",
          replacementStarted: plan.recovery === true,
          requestId: body.requestId,
          previousRequestIds,
          nativeId: value.nativeId,
          // A retry of a switch that failed after the account changed still is one.
          targetAccountId:
            body.targetAccountId ||
            (session.reload?.state === "failed" &&
            session.reload.targetAccountId === session.accountId
              ? session.accountId
              : null),
          mode: body.mode,
          interrupt: body.mode === "now" && body.interrupt === true,
          error: null,
          modelFallback: null,
        });
        if (session.reload.state === "waiting") this.pending.add(id);
        else await this.run(session, plan);
        return this.status(id);
      });
    });
  }
  async run(session, plan) {
    this.pending.delete(session.id);
    try {
      await this.save(session, {
        state: "reloading",
        error: null,
        modelFallback: plan.modelFallback || null,
      });
      await this.services.restartReload(session, plan);
      if (!(await this.resumed(session.id, plan.nativeId))) {
        this.pending.add(session.id);
        return;
      }
      await this.complete(session);
    } catch (error) {
      // The CLI started a turn between the idle reading and the lock: a reload
      // after the response keeps waiting for the next idle instead of failing.
      if (error?.notIdle && session.reload?.mode === "when-idle") {
        await this.save(session, { state: "waiting", error: null });
        this.pending.add(session.id);
        return;
      }
      await this.save(session, { state: "failed", error: failure(error) });
    }
  }
  /**
   * The resumed conversation is back. A model the reload could not map is checked
   * against the model the resumed CLI shows itself (not one remembered from before):
   * the same name drops the note, anything else keeps it.
   */
  async complete(session) {
    const fallback = (await this.services.sessions.get(session.id)).reload?.modelFallback;
    // Runs in the serial queue: only a model fallback holds it, up to modelCheckMs (3 s).
    const kept = fallback && !(await this.showsModel(session.id, fallback.displayed));
    await this.save(session, {
      state: "completed",
      error: null,
      modelFallback: kept ? fallback : null,
    });
    this.services.activity.remove(session.id);
    // A question of the CLI that came up meanwhile can be shown now.
    this.services.requests?.changed?.(session.id);
  }
  async showsModel(id, displayed) {
    if (!this.services.models) return false;
    const deadline = Date.now() + this.modelCheckMs;
    do {
      try {
        const live = await this.services.models.read(id);
        if (live?.currentSource === "cli" && live.currentModel)
          return live.currentModel === displayed;
      } catch {}
      if (Date.now() < deadline) await new Promise((resolve) => setTimeout(resolve, 200));
    } while (Date.now() < deadline);
    return false;
  }
  /** The conversation is back and, after an account switch, its CLI asks nothing more. */
  async resumed(id, nativeId) {
    const session = await this.services.sessions.get(id);
    const follows = session.status === "running" && this.startup.follows(session);
    const seen = follows ? await this.startup.advance(session) : null;
    if (!(await this.verifyRestart(id, nativeId))) return false;
    return !follows || this.startup.settled(session, seen);
  }
  async verifyRestart(id, nativeId) {
    const deadline = Date.now() + this.readinessMs;
    do {
      const current = await this.services.sessions.get(id);
      if (current.status !== "running")
        throw problem(serverMessages.sessionReload.resumedCliExited, 409);
      const bound = await this.services.bindings.resolve(current);
      // A pinned id is known before its CLI is up (`starting`): only that proves it.
      if (bound?.id === nativeId && !bound.starting) return true;
      if (bound?.id && bound.id !== nativeId) {
        // Claude Code goes on in a copy of a conversation another account started.
        const copied =
          this.startup.follows(current) &&
          (await this.startup.copied(current, bound.id, nativeId));
        if (copied) return true;
        if (copied === false)
          throw problem(
            serverMessages.sessionReload.resumedCliDifferentConversation,
            409,
          );
      }
      if (Date.now() < deadline) await new Promise((resolve) => setTimeout(resolve, 200));
    } while (Date.now() < deadline);
    return false;
  }
  poll() {
    return this.serial(async () => {
      if (this.closed) return;
      for (const id of [...this.pending]) {
        let session;
        try {
          session = await this.services.sessions.get(id);
        } catch (error) {
          if (error.status === 404) {
            this.pending.delete(id);
            continue;
          }
          throw error;
        }
        if (
          ["reloading", "failed"].includes(session.reload?.state) &&
          session.reload.replacementStarted
        ) {
          try {
            if (
              session.reload.targetAccountId &&
              session.accountId !== session.reload.targetAccountId
            )
              continue;
            if (!(await this.resumed(id, session.reload.nativeId))) continue;
            await this.complete(session);
          } catch {
            await this.save(session, { state: "failed", error: failureMessage });
          }
          this.pending.delete(id);
          continue;
        }
        if (session.reload?.state !== "waiting") {
          this.pending.delete(id);
          continue;
        }
        const { value } = await this.inspect(session.id);
        if (session.status === "running" && value.activity.state !== "idle") continue;
        try {
          if (!value.eligible || value.nativeId !== session.reload.nativeId)
            throw problem(
              serverMessages.sessionReload.conversationChangedWhileWaiting,
              409,
            );
          await this.withAccounts(session, session.reload.targetAccountId, async () => {
            const plan = await this.services.prepareReload(
              session,
              value.nativeId,
              session.reload.targetAccountId || undefined,
            );
            await this.run(session, plan);
          });
        } catch (error) {
          this.pending.delete(id);
          await this.save(session, { state: "failed", error: failure(error) });
        }
      }
    });
  }
  stop(id) {
    return this.serial(async () => {
      this.pending.delete(id);
      const session = await this.services.sessions.stop(id);
      this.services.activity.remove(id);
      return session;
    });
  }
  cancel(id) {
    return this.serial(async () => {
      const { session } = await this.inspect(id);
      if (session.reload?.state === "waiting") {
        this.pending.delete(id);
        await this.save(session, { state: "idle", error: null });
      } else if (session.reload?.state === "reloading")
        throw problem(serverMessages.sessionReload.alreadyRestarting, 409);
      return this.status(id);
    });
  }
  async close() {
    this.closed = true;
    clearInterval(this.timer);
    await this.queue;
  }
}
