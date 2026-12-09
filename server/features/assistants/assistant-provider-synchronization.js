import { readJSON, writePrivate } from "../../lib/storage.js";
import { temporaryMember } from "./team-presentation.js";
import { assistantProblem } from "./assistant-validation.js";
import { destroyBackupKeys } from "./backup-credentials.js";
import { inheritsFromLead, personalCapabilities } from "./native-capabilities.js";
import { leadOf } from "./agent-desired-state.js";
import { hostOf, hostReady } from "./runtimes/runtime-for.js";
import { optionConnections } from "./runtimes/runtime-options.js";
import { GATEWAY_HOLDER } from "../providers/model-access.js";

const blockedModel = { primary: "agentpier-unavailable/blocked", fallbacks: [] };
const central = (profile) => !profile.model.connectionId.startsWith("openclaw:");
// Work even the owner's "Restart now" waits for: a sign-in in progress and a workflow
// executing approved actions.
const unforceable = ["ACCOUNT_LOGIN", "WORKFLOW_WORK"];
/** The owner must confirm a Gateway restart; `affected` names who it interrupts. */
export const restartRequired = (key, affected) =>
  Object.assign(assistantProblem(key, 409), {
    code: "ASSISTANT_RESTART_REQUIRED",
    affected,
  });

export class AssistantProviderSynchronization {
  // `pdfModel()` is the owner's PDF fallback selection, or null (pdf-model-settings.js).
  constructor({
    assistants,
    connections,
    maintenance,
    isUpdating = () => false,
    pdfModel = () => null,
  }) {
    Object.assign(this, { assistants, connections, maintenance, isUpdating, pdfModel });
    this.blocked = new Set();
    this.changing = false;
    this.pdfFallback = null;
    // The door credentials (lease names) of the providers the last start compiled.
    this.compiledNames = new Set();
  }
  // Called after runtime config preparation, before spawning the owned Gateway.
  // Authored config is updated while stopped; native contract tests verify that
  // the Gateway actually consumes these references after restart. In vault mode the
  // providers call the model door with the shared holder's token, which is granted
  // exactly the connections compiled here, and neither openclaw.json nor any agent's
  // models.json keeps an earlier start's provider with its key, also without a broker.
  async prepare() {
    const a = this.assistants;
    if (hostReady(a.runtime)) throw assistantProblem("active", 409);
    const config = readJSON(a.runtime.paths.config, null);
    if (!config) return;
    const access = a.models.modelAccess ?? null;
    const vault = a.models.vaultMode;
    // Stopped (above): no earlier start's provider keeps its key in the host's state.
    if (vault) hostOf(a.runtime).removeCompiledProviders?.();
    this.compiledNames = new Set();
    const profiles = a.store.listAssistants();
    const entries = config.agents?.entries || config.agents?.list;
    const providers = { ...config.models?.providers };
    const pdf = this.pdfModel();
    // The model connections each agent's options name (OpenClaw: its fallback
    // models), a temporary member's those of its lead.
    const options = new Map(
      profiles.map((profile) => [
        profile.id,
        optionConnections(
          profile,
          inheritsFromLead(profile) ? leadOf(profiles, profile) : null,
        ),
      ]),
    );
    const connectionIds = [
      ...profiles.map((profile) => profile.model.connectionId),
      ...[...options.values()].flat().map((entry) => entry.connectionId),
      ...(pdf ? [pdf.connectionId] : []),
    ];
    // Vault mode: every provider of AgentPier's, as a key moved at this start may be one
    // of a connection no agent uses any more; the live ones are compiled again below.
    for (const key of Object.keys(providers))
      if (
        vault
          ? key.startsWith("ap-")
          : connectionIds.some((id) => key.startsWith(`ap-${id}-`))
      )
        delete providers[key];
    const blocked = new Set();
    for (const profile of profiles) {
      const entry = Array.isArray(entries)
        ? entries.find((value) => value.id === profile.runtimeAgentId)
        : entries?.[profile.runtimeAgentId];
      if (!entry) continue;
      let lease;
      try {
        if (!central(profile)) {
          const selected = a.models.accounts.offlineSelection(
            profile.model.connectionId,
            profile.model.modelId,
          );
          entry.model = { primary: selected.modelRef, fallbacks: [] };
          if (!selected.available) blocked.add(profile.id);
          else
            entry.model.fallbacks = await this.fallbacks(
              options.get(profile.id),
              selected.modelRef,
              providers,
            );
          continue;
        }
        lease = await a.models.resolve(profile.model);
        if (!lease.provider || !lease.providerId) throw assistantProblem("provider");
        this.compile(providers, lease);
        entry.model = {
          primary: lease.modelRef,
          fallbacks: await this.fallbacks(
            options.get(profile.id),
            lease.modelRef,
            providers,
          ),
        };
      } catch {
        entry.model = { ...blockedModel };
        blocked.add(profile.id);
      } finally {
        lease?.release();
      }
    }
    await this.preparePdf(config, providers, pdf);
    if (access) access.grantExactly(GATEWAY_HOLDER, [...this.compiledNames]);
    config.models = { ...config.models, providers };
    // The service door values the start compiled (Telegram, Deepgram, Brave) are all
    // the Gateway's services; its models stay.
    a.models.serviceAccess?.grantCompiled(GATEWAY_HOLDER, config);
    writePrivate(a.runtime.paths.config, config);
    this.blocked = blocked;
    a.config.reset?.();
  }
  /** Puts a lease's provider into `providers` and notes its door credential. */
  compile(providers, lease) {
    providers[lease.providerId] = lease.provider;
    if (lease.name) this.compiledNames.add(lease.name);
  }
  /**
   * The fallback model refs of one agent's entry at a start, in the owner's order,
   * each with its provider prepared in `providers` exactly as a primary's is. Only a
   * connection AgentPier compiles a provider for can be one (openclaw-options.js);
   * one that is missing, without its key or otherwise cannot serve is left out,
   * never a blocked agent. A blocked agent gets none: its primary must answer first.
   */
  async fallbacks(selections = [], primary, providers) {
    const refs = [];
    for (const selection of selections) {
      let lease;
      try {
        if (!central({ model: selection })) continue;
        lease = await this.assistants.models.resolve(selection);
        if (!lease.provider || !lease.providerId) continue;
        if (lease.modelRef === primary || refs.includes(lease.modelRef)) continue;
        this.compile(providers, lease);
        refs.push(lease.modelRef);
      } catch {
        // Left out: the agent runs on its model and the fallbacks that resolved.
      } finally {
        lease?.release();
      }
    }
    return refs;
  }
  /**
   * The global PDF model of a start that offers `pdf` (web-tools.js compiled the tool
   * for agents that may read PDFs): the owner's fallback with its provider, or a
   * placeholder that never resolves. Either way it is explicit with no fallbacks, so
   * OpenClaw never picks some other configured model itself; the tool guard names
   * each call's model (pdf-policy.js).
   */
  async preparePdf(config, providers, pdf) {
    const offered =
      Array.isArray(config.tools?.allow) && config.tools.allow.includes("pdf");
    // The fallback this start compiles; the tool guard reads with no other.
    this.pdfFallback = null;
    if (!offered) return;
    let primary = blockedModel.primary;
    let lease;
    try {
      if (pdf && !central({ model: pdf })) {
        const selected = this.assistants.models.accounts.offlineSelection(
          pdf.connectionId,
          pdf.modelId,
        );
        if (selected.available) primary = selected.modelRef;
      } else if (pdf) {
        lease = await this.assistants.models.resolve(pdf);
        if (lease.provider && lease.providerId) {
          this.compile(providers, lease);
          primary = lease.modelRef;
        }
      }
    } catch {
      primary = blockedModel.primary;
    } finally {
      lease?.release();
    }
    if (primary !== blockedModel.primary) this.pdfFallback = primary;
    config.agents = {
      ...config.agents,
      defaults: { ...config.agents?.defaults, pdfModel: { primary, fallbacks: [] } },
    };
  }
  async pauseBlocked({ duringMaintenance = false } = {}) {
    const a = this.assistants;
    if (!hostReady(a.runtime) || (a.maintenance && !duringMaintenance)) return;
    try {
      for (const id of this.blocked) {
        if (!a.store.getAssistant(id).archivedAt) await a.reminders?.disable(id);
      }
    } catch (error) {
      // A lost cron acknowledgement must not leave scheduling with uncertain
      // authorization. The next start repeats the offline model guard.
      await hostOf(a.runtime).stop({ urgent: true });
      throw error;
    }
  }
  /**
   * Whether `profile` runs on the connection: its model, the PDF fallback it may read
   * with, or a model its runtime options name (an advisor, runtime-options.js).
   */
  uses(profile, connectionId, pdf = this.pdfModel()) {
    return (
      profile.model.connectionId === connectionId ||
      (pdf?.connectionId === connectionId && personalCapabilities(profile).readPdfs) ||
      optionConnections(profile).some((entry) => entry.connectionId === connectionId)
    );
  }
  /** True when changing this connection must restart the Gateway of its agents. */
  affects(connectionId) {
    const pdf = this.pdfModel();
    return this.assistants.store
      .listAssistants()
      .some((profile) => this.uses(profile, connectionId, pdf));
  }
  /** Agents the owner knows by name, plus a count of temporary team members. */
  usage(connectionId) {
    const pdf = this.pdfModel();
    const using = this.assistants.store
      .listAssistants()
      .filter((profile) => this.uses(profile, connectionId, pdf));
    return {
      agents: using
        .filter((p) => !temporaryMember(p))
        .map(({ id, name }) => ({ id, name })),
      teamMembers: using.filter(temporaryMember).length,
    };
  }
  /**
   * Changes a connection. One that agents use needs a Gateway restart: in the app the
   * change is saved at once and the restart is left to `pending` (pending-restart.js),
   * which runs it as soon as nothing is busy. A revocation (`revokes`), or a change
   * without one (tools, tests), needs `confirmed`, the owner's consent to an immediate
   * restart, checked here together with the usage it depends on. A native logout
   * (`online`) always restarts at once.
   */
  async change(
    connectionId,
    operation,
    { online = false, confirmed = false, revokes = false } = {},
  ) {
    const a = this.assistants;
    // Provider keys and account profiles are sealed in update backups. A changed or
    // revoked credential makes every existing backup key worthless first.
    const revokeBackups = () => {
      if (a.runtime.paths?.root) destroyBackupKeys(a.runtime.paths.root);
    };
    if (!online && !this.affects(connectionId)) {
      revokeBackups();
      return operation();
    }
    // A revocation (a deleted connection, a rotated or removed key) never waits: the
    // owner confirms and the Gateway restarts at once, refused while agents are busy.
    if (!online && !revokes && this.pending) {
      const usage = this.usage(connectionId);
      revokeBackups();
      const result = await operation();
      this.pending.request("connection", usage);
      return result;
    }
    if (!online && !confirmed)
      throw restartRequired("restartRequired", this.usage(connectionId));
    return this.restartGateway(operation, {
      online,
      beforeChange: revokeBackups,
      // Native logout rewrites model references. Disable dependent jobs before
      // that RPC, while the global cron/admission gate is already closed.
      dependent: (profile) => profile.model.connectionId === connectionId,
    });
  }
  /** What would refuse a restart now, read without entering maintenance. */
  async busy() {
    const a = this.assistants;
    if (this.changing || a.maintenance || this.isUpdating()) return ["active"];
    if (!this.maintenance) return ["unavailable"];
    return this.maintenance.blockers();
  }
  /**
   * Runs `operation` in maintenance and restarts the Gateway, so the next start
   * compiles its result. Offline, the Gateway is stopped before the operation;
   * `online` runs it against the live Gateway (after disabling the jobs of
   * `dependent` profiles) and stops afterwards. Busy work refuses with 409 first
   * (its `blockers` name it); `force` (the owner's "Restart now") interrupts agent
   * work, never an account sign-in or a workflow that is executing.
   */
  async restartGateway(
    operation,
    {
      online = false,
      beforeChange = () => {},
      dependent = () => false,
      force = false,
    } = {},
  ) {
    const a = this.assistants;
    if (this.changing || a.maintenance || this.isUpdating())
      throw assistantProblem("active", 409);
    if (!this.maintenance) throw assistantProblem("unavailable", 503);
    this.changing = true;
    let safeToLeave = false;
    try {
      // Entering closes admission and switches cron off (assistant-maintenance.js), so
      // nothing new starts once the check below found the Gateway idle.
      await this.maintenance.enter();
      const busy = async () => {
        const blockers = (await this.maintenance.blockers()).filter(
          (code) => !force || unforceable.includes(code),
        );
        if (!blockers.length) return;
        safeToLeave = true;
        throw Object.assign(assistantProblem("active", 409), { blockers });
      };
      await busy();
      // Awaited while the Gateway still runs, after nothing can refuse the change.
      await beforeChange();
      const wasRunning = hostOf(a.runtime).status().availability !== "disabled";
      if (!online) {
        // Once more right before the stop: a cron run the scheduler started just as
        // it was switched off is visible by now. Leaving restores cron.
        await busy();
        await hostOf(a.runtime).stop();
        await this.maintenance.quiesce();
      } else {
        for (const profile of a.store.listAssistants())
          if (dependent(profile) && !profile.archivedAt)
            await a.reminders?.disable(profile.id);
      }
      let result, failure;
      try {
        result = await operation();
      } catch (error) {
        failure = error;
      }
      if (online) {
        await hostOf(a.runtime).stop();
        await this.maintenance.quiesce();
      }
      await this.prepare();
      if (online && failure) throw assistantProblem("unavailable", 503);
      // Not after AgentPier's shutdown began during the drain (runtime-supervisor.js).
      if (wasRunning && !a.runtime.closed) await hostOf(a.runtime).start();
      await this.pauseBlocked({ duringMaintenance: true });
      safeToLeave = true;
      a.changed();
      if (failure) throw failure;
      return result;
    } catch (error) {
      // Config parsing and native RPC errors may contain private configuration.
      // Only the completed mutation's validation error or our own busy guard is
      // safe to return through the public provider route.
      if (safeToLeave) throw error;
      throw assistantProblem("unavailable", 503);
    } finally {
      try {
        if (safeToLeave) await this.maintenance.leave();
      } catch {
        throw assistantProblem("unavailable", 503);
      } finally {
        this.changing = false;
      }
    }
  }
}
