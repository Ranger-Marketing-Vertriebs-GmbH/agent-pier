import { detectBrowser } from "./browser-detection.js";
import { restartRequired } from "./assistant-provider-synchronization.js";
import { temporaryMember } from "./team-presentation.js";
import { usedCapabilities } from "./native-capabilities.js";
import { compilerFor, hostOf, hostReady, ownProcess } from "./runtimes/runtime-for.js";
import { desiredAgent } from "./agent-desired-state.js";

/**
 * Applies every agent on a host of its own (Hermes's) of `assistants` (the agents service) that `wanted` (a
 * desiredAgent) names, in the background: each restarts only if its home changed.
 * A failure retries with the agent's next apply.
 */
export function applyOwnProcessAgents(assistants, wanted = () => true) {
  const { store, config } = assistants;
  if (typeof config?.apply !== "function") return;
  for (const profile of store.listAssistants())
    if (ownProcess(profile) && !profile.archivedAt && wanted(desiredAgent(profile)))
      Promise.resolve()
        .then(() => config.apply(profile.id))
        .catch(() => {});
}

/**
 * The global web tool sections (the tools.allow additions, tools.web, the search
 * plugin, PDF extraction and the browser block) exist only in the startup
 * configuration: under the team plugin's restrictive plugins.allow the Gateway does
 * not take them live. A start compiles every one the runtime can serve, so an agent
 * switching a capability changes only its own entry and browser profile, which apply
 * live. Only a save that changes what a used capability compiles (another search
 * provider or key, PDF model, a browser found or gone) needs a Gateway restart.
 */
export class WebToolsChanges {
  // `images()` is `{ ready }`: whether a ChatGPT account can create images now.
  // `pdfModel` is the owner's optional PDF fallback (pdf-model-settings.js).
  constructor({
    assistants,
    webSearch,
    synchronization,
    detect = detectBrowser,
    // Checks that the browser apps detect() chooses from start (browser-launch-check.js).
    prepare = async () => {},
    images = () => ({ ready: false }),
    pdfModel = null,
    browserNetwork = null,
    audit = null,
  }) {
    Object.assign(this, {
      assistants,
      webSearch,
      synchronization,
      detect,
      prepareLaunch: prepare,
      images,
      pdfModel,
      browserNetwork,
      audit,
    });
  }
  /**
   * Checks, before a start reads detect(), that the agent browser app starts; one
   * that cannot is passed over and named in the browser status. Never throws.
   */
  async prepareBrowser() {
    try {
      await this.prepareLaunch();
    } catch {
      /* Detection then chooses as without the check. */
    }
  }
  /** What a start compiles for PDF reading: `{ ready, connectionId, modelId }`. */
  pdf() {
    return this.pdfModel?.resolve() || { ready: false };
  }
  network() {
    return this.browserNetwork?.get() || { revision: 0, allowPrivateNetwork: false };
  }
  networkStatus() {
    const saved = this.network();
    const runtime = this.assistants.runtime;
    const active =
      hostReady(runtime) &&
      runtime.webTools &&
      runtime.webTools.availability?.browser !== false
        ? runtime.webTools.browserAllowPrivateNetwork === true
        : null;
    return { ...saved, active };
  }
  async saveBrowserNetwork(input, { confirmed = false } = {}) {
    const enabled = this.browserNetwork.validate(input);
    if (enabled === this.network().allowPrivateNetwork) return this.networkStatus();
    const save = () => {
      this.browserNetwork.save(input);
      this.audit?.append({
        action: enabled ? "setting.activated" : "setting.revoked",
        resourceType: "setting",
        resourceId: "browser-private-network",
        source: "user",
        outcome: "success",
      });
      this.assistants.changed?.();
      // A Hermes agent compiles the setting into its home and its browser's
      // navigation guard (browser-navigation-guard.js): an apply restarts
      // each one that browses, and with it that browser, once the setting is saved,
      // whatever becomes of the Gateway's restart.
      this.applyOwnProcessAgents(
        (agent) => agent.browser.wanted || agent.browser.borrowed,
      );
    };
    // Queue even while starting/reconnecting or no agent currently uses a browser:
    // a compiled global policy and existing browser tabs can still be present.
    if (this.pending) {
      save();
      this.queue();
    } else if (hostOf(this.assistants.runtime).status().availability === "disabled")
      save();
    else {
      this.confirm(confirmed);
      await this.restart(save);
    }
    return this.networkStatus();
  }
  /**
   * True when the running Gateway was started with other global sections than
   * `search` and `pdf` compile now, for a capability `profiles` use (or one of
   * `keys`). A stopped Gateway compiles them at its next start, so nothing needs a
   * restart then.
   */
  differs({
    profiles = this.assistants.store.listAssistants(),
    search = this.webSearch.resolve(),
    pdf = this.pdf(),
    keys = [...usedCapabilities(profiles)],
  } = {}) {
    const runtime = this.assistants.runtime;
    const running = hostReady(runtime) && runtime.webTools;
    if (!running) return false;
    // A restart detects the browser again, so the comparison does as well.
    const webTools = {
      search,
      browser: this.detect(),
      searchPlugins: running.searchPlugins,
      documentExtract: running.documentExtract,
      webReadability: running.webReadability,
      images: this.images(),
      pdf,
      browserAllowPrivateNetwork: this.network().allowPrivateNetwork,
    };
    const now = compilerFor(null).webToolsSignatures({ webTools });
    return keys.some((key) => key in now && now[key] !== running.signatures?.[key]);
  }
  /**
   * True when the running Gateway lacks a plugin the runtime options of `profiles`
   * need (the compiler's optionsRestart: OpenClaw's memory wiki is listed in
   * plugins.allow, read only at a start). A stopped Gateway compiles them at its next
   * start, so nothing needs a restart then.
   */
  // `agent` is the one whose options change: only its runtime's compiler decides. A
  // starting Gateway may have compiled before the save, so it counts as running
  // (host.restartNeeded, as PendingRestart#request asks).
  optionsDiffer(profiles, agent = null) {
    const runtime = this.assistants.runtime;
    if (!runtime || typeof runtime !== "object") return false;
    const host = hostOf(runtime, agent);
    const running = host.restartNeeded ? host.restartNeeded() : hostReady(runtime, agent);
    if (!running) return false;
    return !!compilerFor(agent).optionsRestart?.(profiles, runtime);
  }
  /**
   * The profiles once `patch` is saved for `id`, as the store merges capabilities
   * and replaces the runtime options.
   */
  profilesWith(id, patch) {
    return this.assistants.store.listAssistants().map((profile) =>
      profile.id === id &&
      (patch.capabilities || "browserVisible" in patch || "runtimeOptions" in patch)
        ? {
            ...profile,
            ...("browserVisible" in patch && { browserVisible: patch.browserVisible }),
            ...("runtimeOptions" in patch && { runtimeOptions: patch.runtimeOptions }),
            capabilities: { ...profile.capabilities, ...patch.capabilities },
          }
        : profile,
    );
  }
  /** Agents the owner knows by name, plus a count of temporary team members. */
  usage() {
    const profiles = this.assistants.store.listAssistants().filter((p) => !p.archivedAt);
    return {
      agents: profiles
        .filter((p) => !temporaryMember(p))
        .map(({ id, name }) => ({ id, name })),
      teamMembers: profiles.filter(temporaryMember).length,
    };
  }
  /**
   * The app's pending restart (pending-restart.js): a change that needs a restart is
   * saved at once and the restart runs as soon as nothing is busy. Without one
   * (tools, tests) the owner confirms an immediate restart instead.
   */
  get pending() {
    return this.synchronization?.pending || null;
  }
  /** Records the restart a change saved meanwhile needs, for `reason`. */
  queue(reason = "webTools") {
    return this.pending?.request(reason, this.usage());
  }
  /**
   * Refuses without the owner's confirmation; nothing is persisted then. `key` names
   * what needs the restart (a web tool change by default).
   */
  confirm(confirmed, key = "webToolsRestartRequired") {
    if (!confirmed) throw restartRequired(key, this.usage());
  }
  /**
   * Persists `operation` in maintenance and restarts the Gateway with its result.
   * `beforeChange` runs once no blocker can refuse, while the Gateway still runs.
   */
  restart(operation, { beforeChange } = {}) {
    return this.synchronization.restartGateway(operation, { beforeChange });
  }
  /**
   * Saves the web search settings; a changed provider or key needs a Gateway restart.
   * Hermes agents that search take the new settings with an apply of their own
   * (runtimes/hermes/hermes-config/web.js), which restarts only a changed home.
   */
  async saveSearch(input, options) {
    // A new Brave key goes to the token backend before the write (web-search-settings.js).
    const saved = await this.webSearch.withBraveKey(input, (vaultRef) =>
      this.saveGatewaySearch(input, options, vaultRef),
    );
    this.applySearchAgents();
    return saved;
  }
  async saveGatewaySearch(input, { confirmed = false } = {}, vaultRef = null) {
    const save = () => this.webSearch.save(input, { vaultRef });
    if (!this.differs({ search: this.webSearch.preview(input) })) return save();
    if (this.pending) {
      const saved = save();
      this.queue("webSearch");
      return saved;
    }
    this.confirm(confirmed);
    return this.restart(save);
  }
  /** Applies every Hermes agent that searches the web; failures retry with its next apply. */
  applySearchAgents() {
    this.applyOwnProcessAgents((agent) => agent.web.webSearch);
  }
  /** Applies every Hermes agent `wanted` (a desiredAgent) names. */
  applyOwnProcessAgents(wanted) {
    applyOwnProcessAgents(this.assistants, wanted);
  }
  /**
   * Saves the PDF model; a change for agents that read PDFs needs a Gateway restart.
   * Hermes agents that read PDFs take it with an apply of their own
   * (runtimes/hermes/hermes-config/pdf.js), which restarts only a changed home.
   */
  async savePdfModel(input, options) {
    const saved = await this.saveGatewayPdfModel(input, options);
    this.applyOwnProcessAgents((agent) => agent.web.readPdfs);
    return saved;
  }
  async saveGatewayPdfModel(input, { confirmed = false } = {}) {
    if (!this.differs({ pdf: this.pdfModel.preview(input) }))
      return this.pdfModel.save(input);
    if (this.pending) {
      const saved = this.pdfModel.save(input);
      this.queue("pdfModel");
      return saved;
    }
    this.confirm(confirmed);
    return this.restart(() => this.pdfModel.save(input));
  }
}
