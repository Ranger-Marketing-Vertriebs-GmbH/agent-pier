import { sweepHarnessDirs } from "./hermes-harness-sweep.js";
import { pdfFallbackId } from "../../pdf-policy.js";
import { runtimesChanged } from "../../live-runtime-topics.js";
import { ownProcessUpdateScope } from "../../runtime-update-scope.js";
import { createHermesSwitch, stageHermesInBackground } from "./hermes-provisioning.js";
import { createHermesUpdates, hermesLifecycle } from "./hermes-lifecycle.js";
import { HermesFleet, hermesAgentIdOf } from "./hermes-fleet.js";
import {
  blockerCodes,
  publicItem,
  runtimeBlockerItems,
} from "../../runtime-update-blockers.js";
import { confirmedAll, resolveItems } from "../../runtime-update-resolution.js";
import { hermesRunnable, hermesSelectedVersion } from "./hermes-provisioning.js";
import { hermesDescriptor } from "./descriptor.js";
import { OverrideStore } from "../openclaw/openclaw-config/overrides.js";
import { advancedValues } from "../../advanced-config.js";
import { attachHermesFleet, hermesFleetOf } from "./hermes-hosts.js";
import { hermesRoutes } from "./hermes-routes.js";
import { agentHolder } from "../../../providers/model-access.js";
import { BRAVE_SERVICE } from "../../service-access.js";
import { personalCapabilities, releasedCapabilities } from "../../native-capabilities.js";

/**
 * The Hermes fleet of an assistant graph (ADR 0006 decision 4): one process set per
 * Hermes agent, resolved through the OpenClaw `supervisor` every caller passes
 * (runtime-for.js). Sets run while Hermes is enabled and installed; an agent on
 * "Every command" (`shell: "approval"`, `shellEveryCommand`) asks before each command.
 * Each start and apply compiles the owner's advanced settings for all agents
 * (advanced-config.js), stored with OpenClaw's overrides. `created`: the graph's
 * services, whose attachments move a Hermes agent's uploads before it starts.
 */
export function hermesAgentFleet(supervisor, { dataDir, store, created = {} }) {
  // Before any agent of this data directory runs: the browser engine folders and
  // daemons a set left when AgentPier ended without stopping it go.
  if (dataDir)
    try {
      sweepHarnessDirs({ dataDir });
    } catch {
      /* Left for the next start. */
    }
  // Read at each start; an invalid row is reported where OpenClaw's start reads it.
  let overrides = null;
  return attachHermesFleet(
    supervisor,
    new HermesFleet({
      dataDir,
      // Before each start the agent's uploads still in its workspace move into their
      // chats' folders (chat-file-migration.js), once the agent services exist.
      prepareFiles: async (agentId) => {
        const attachments = created.assistants?.attachments;
        const profile = store.listAssistants().find((p) => p.runtimeAgentId === agentId);
        if (attachments && profile)
          await attachments.migrate(profile.id).catch((error) => {
            console.warn(`Hermes chat files not moved: ${error?.key || error?.code}`);
          });
      },
      available: () => hermesRunnable(dataDir),
      version: () => hermesSelectedVersion(dataDir),
      advanced: () => advancedValues((overrides ||= new OverrideStore(store.db))),
      strict: (agentId) => {
        const profile = store.listAssistants().find((p) => p.runtimeAgentId === agentId);
        return profile?.shell === "approval" && profile.shellEveryCommand === true;
      },
    }),
  );
}

/**
 * The owner's PDF fallback (pdf-model-settings.js) as a Hermes home compiles it
 * (hermes-config/pdf.js): the connection a model lease names (`provider`, or
 * `chatgpt` for a ChatGPT login), its `kind`, whether its model takes images and the
 * lease's door credential `name`; null without a usable one or for an agent whose own
 * model (`own`) takes images. The lease is resolved for `holder`, the agent's model
 * door holder. Never throws.
 */
export async function hermesPdfFallback(models, selection, own, holder) {
  if (!models || !selection?.ready) return null;
  const model = { connectionId: selection.connectionId, modelId: selection.modelId };
  let lease;
  try {
    // An agent whose own model takes images (the policy's own answer, also for an
    // OpenRouter model the compiled section cannot tell) never needs the fallback.
    if (own && models.imageInput(own) === true) return null;
    lease = await models.resolve(model, { holder });
    const images = models.imageInput(model) === true;
    const id = pdfFallbackId(model);
    if (lease.chatgpt) return { chatgpt: { ...lease.chatgpt }, images, id };
    if (!lease.provider) return null;
    const { provider, kind, name } = lease;
    return { provider, ...(kind && { kind }), images, id, ...(name && { name }) };
  } catch {
    return null;
  } finally {
    lease?.release?.();
  }
}

/**
 * What a Hermes agent's apply reads beside its record (AssistantConfig
 * applyOwnProcess): the team bridge its team plugin calls, started for it when the
 * OpenClaw start has not yet (TeamBridge.start is idempotent), none while it cannot;
 * and the browser app AgentPier launches its Chromium with, whether that app may
 * open a window, and the owner's private-network setting (web-tools-changes.js); the
 * owner's web search settings (hermes-config/web.js); and the model proxy
 * (model-logins/runtime-proxy.js) for a ChatGPT login, and the login AgentPier holds
 * that the agent creates images with through it (model-accounts.js heldImageLogin);
 * and the owner's PDF fallback (hermesPdfFallback). Model connections whose keys the
 * key vault holds are reached through the model door with the agent's own token
 * (holder `model:agent:<id>`); `modelNames` lists their door credentials, which the
 * apply grants the agent with its other leases' (own-process-guidance.js).
 */
export const hermesApplyWiring = ({ bridge, webTools, proxy }) => ({
  hermesInputs: async (assistant) => {
    const holder = assistant ? agentHolder(assistant.id) : undefined;
    // A web capability the agent holds, as its desired state compiles it: only what it
    // uses resolves a lease, so its holder is granted nothing else.
    const uses = (key) =>
      !!assistant &&
      (personalCapabilities(assistant)[key] === true ||
        releasedCapabilities(assistant).includes(key));
    const models = bridge.assistants?.models;
    const search = webSearchInput(models, webTools, holder, uses("webSearch"));
    // Null (no fallback) for an agent that does not read PDFs: its home has no pdf tool.
    const pdfFallback =
      webTools?.pdf && assistant
        ? uses("readPdfs")
          ? await hermesPdfFallback(models, webTools.pdf(), assistant.model, holder)
          : null
        : undefined;
    await webTools?.prepareBrowser?.();
    const detected = webTools?.detect?.();
    // AgentPier's model proxy, through which the agent reaches a ChatGPT login
    // AgentPier holds, with a credential for this agent and that login alone.
    const url = proxy ? await proxy.start().catch(() => null) : null;
    return {
      modelProxy: url && {
        url,
        credentialFor: (profileId) =>
          proxy.credential(["chatgpt", assistant.runtimeAgentId, profileId]),
      },
      imageLogin: url
        ? (bridge.assistants?.accounts?.heldImageLogin?.(assistant.model?.connectionId) ??
          null)
        : null,
      connection: await bridge.start().catch(() => null),
      browser: detected?.available
        ? {
            executablePath: detected.executablePath,
            visible: detected.visible?.available === true,
            allowPrivateNetwork: webTools.network().allowPrivateNetwork === true,
          }
        : null,
      // The owner's web search provider and its key or door (webSearchInput).
      web: search?.web,
      pdfFallback,
      modelNames: [search?.name, pdfFallback?.name].filter(Boolean),
    };
  },
});

/**
 * The owner's web search settings as a Hermes home compiles them (hermes-config/
 * web.js): `{ web, name }`, undefined without them. Perplexity through an OpenRouter
 * connection whose key the key vault holds is asked through the model door with the
 * agent's token (`holder`), never with the key, and `name` is that connection's door
 * credential; for an agent without web search (`wanted` false) or without the door it
 * is unavailable, never the owner's copy of the key. A Brave key the vault holds is
 * the agent's own service door (resolve(holder)) for an agent with web search, and
 * unavailable for one without. Every other choice is web-search-settings.js
 * resolve(). The agent's "search" grant then names `brave` exactly while its search
 * goes through the door.
 */
function webSearchInput(models, webTools, holder, wanted) {
  const settings = webTools?.webSearch;
  if (!settings) return undefined;
  const search = searchInput(settings, models, holder, wanted);
  if (holder) {
    const names = wanted && search.web.search.baseUrl ? [BRAVE_SERVICE] : [];
    try {
      models?.serviceAccess?.grantGroup(holder, "search", names);
    } catch {
      // A grant that cannot be written: the door refuses (403) until the next apply.
    }
  }
  return search;
}

function searchInput(settings, models, holder, wanted) {
  const { provider, connectionId } = settings.get();
  if (provider === "brave") {
    const unavailable = { provider, requiresPlugin: true, unavailable: true };
    // Only an agent with web search gets a door token; without, a vault key is no key.
    if (!(wanted && holder))
      return {
        web: { search: settings.braveHeld?.() ? unavailable : settings.resolve() },
      };
    try {
      return { web: { search: settings.resolve(holder) } };
    } catch {
      // A door token that cannot be issued: no search this apply.
      return { web: { search: unavailable } };
    }
  }
  if (provider !== "perplexity" || !settings.inVault(connectionId))
    return { web: { search: settings.resolve() } };
  // A key the vault holds reaches the agent only through the door, never as the copy
  // the owner entered for the shared runtime's Perplexity plugin.
  const unavailable = {
    web: { search: { provider, requiresPlugin: true, unavailable: true } },
  };
  const access = wanted ? models?.modelAccess : null;
  if (!access) return unavailable;
  try {
    const name = access.connectionName(connectionId);
    if (!name) return unavailable;
    const door = access.agentProvider(connectionId, holder);
    return {
      web: {
        search: { provider, key: door.token, requiresPlugin: true },
        searchUrl: `${door.url("main", "/api/v1")}/chat/completions`,
      },
      name,
    };
  } catch {
    // An unreadable key file or a door that does not listen: no search this apply.
    return unavailable;
  }
}

const stableCode = (error, fallback) =>
  /^[A-Z][A-Z0-9_]*$/.test(error?.code || "") ? error.code : fallback;

// The Hermes fleet of the running agent services, or null while they are off.
const fleetOf = (services) =>
  services.assistants?.runtime ? hermesFleetOf(services.assistants.runtime) : null;
const hermesAgents = (services) =>
  (services.assistants?.store.listAssistants() || []).filter(
    (a) => a.runtime === hermesDescriptor.id,
  );

// How long an update waits for the sets to get ready on the release it started: one
// whole start of the supervisor (two minutes at most for a gateway that never gets
// ready, hermes-supervisor.js) and a restart after it. Sets whose processes die give
// up earlier, after the supervisor's five starts.
const UPDATE_READY_WAIT_MS = 180000;

// A set that is not ready, as the update journal records it (runtime-update-
// failures.js): the agent as the check, the supervisor's diagnostic as the code.
const notReady = (code, agentId, diagnostic) =>
  Object.assign(Error(code), {
    code,
    check: `roster:${agentId}`,
    errorCode: stableCode({ code: diagnostic }, code),
  });

/**
 * The host the update journal (runtime-updates.js) drives for Hermes: every Hermes
 * agent's process set at once. Stop ends them all, start starts those not archived,
 * and the lifecycle methods are Hermes's (hermes-lifecycle.js).
 *
 * A release counts as started only once the sets that were ready before the stop are
 * ready on it: each one's bridge is connected to its gateway (hermes-host.js
 * `ready()`). `start()` waits for them at most `readyWaitMs`, through the
 * supervisor's own restarts, and rejects with the set's diagnostic
 * (HERMES_START_FAILED, HERMES_START_TIMEOUT, …) when one gave up, stopped or is
 * still not ready then; `assertReady()` rejects when one is no longer ready (the
 * maintenance's validation). Sets that were not ready before (an archived agent, one
 * whose set had failed or was still starting, none at all) are started as before and
 * never waited for, so they neither block nor fail an update.
 *
 * A rollback selects the previous release again (`selected()`) and starts it through
 * the same wait, but a set that does not get ready then fails nothing: the snapshot
 * and the selection are restored, the set keeps its own state and restarts, and
 * Hermes has no recovery step the owner could run instead.
 */
export function hermesUpdateHost(
  services,
  { readyWaitMs = UPDATE_READY_WAIT_MS, pollMs = 250 } = {},
) {
  const sets = () => fleetOf(services)?.list() || [];
  const status = () => ({
    availability: sets().some(
      ({ runtime }) => runtime.host.status().availability !== "disabled",
    )
      ? "ready"
      : "disabled",
    sync: null,
    version: null,
    diagnostic: null,
  });
  const fleet = {
    status,
    generationId: null,
    async assertStopped() {
      for (const { runtime } of sets()) await runtime.host.assertStopped();
    },
  };
  // The runtime agent ids whose sets were ready before a stop of this update.
  const ran = new Set();
  // The release the update activates, and whether another one is selected again.
  let candidate = null;
  let restoring = false;
  // Those of them a start still starts: Hermes available, the agent not archived.
  const expected = () => {
    const hosts = fleetOf(services);
    if (!hosts || hosts.available?.() === false) return [];
    const active = new Set(
      hermesAgents(services)
        .filter((agent) => !agent.archivedAt)
        .map(hermesAgentIdOf),
    );
    return sets().filter(({ agentId }) => ran.has(agentId) && active.has(agentId));
  };
  return {
    ...hermesLifecycle(fleet),
    status,
    selected(record) {
      candidate ??= record;
      restoring = record?.directory !== candidate?.directory;
    },
    start: async () => {
      const deadline = Date.now() + readyWaitMs;
      let settled = false;
      // Each set's own start waits for its readiness; the wait below bounds them.
      Promise.resolve(fleetOf(services)?.startAll(hermesAgents(services)))
        .catch(() => {})
        .finally(() => (settled = true));
      for (;;) {
        const waiting = expected().filter(({ runtime }) => !runtime.host.ready());
        if (!waiting.length) return;
        const late = Date.now() >= deadline;
        for (const { agentId, runtime } of waiting) {
          const { availability, diagnostic } = runtime.host.status();
          // Given up after its starts in a row, or stopped although it was started.
          const ended =
            availability === "failed" || (settled && availability === "disabled");
          if (!ended && !late) continue;
          const error = ended
            ? notReady(diagnostic || "HERMES_START_FAILED", agentId, diagnostic)
            : notReady("HERMES_START_TIMEOUT", agentId, diagnostic);
          if (!restoring) throw error;
          console.error(
            `A Hermes agent did not get ready on the restored release (code ${error.errorCode}).`,
          );
          return;
        }
        await new Promise((resolve) => setTimeout(resolve, pollMs));
      }
    },
    stop: async () => {
      for (const { agentId, runtime } of sets())
        if (runtime.host.ready()) ran.add(agentId);
      await fleetOf(services)?.stopAll();
    },
    async assertReady() {
      if (restoring) return;
      for (const { agentId, runtime } of expected())
        if (!runtime.host.ready())
          throw notReady(
            "HERMES_UPDATE_VALIDATION_FAILED",
            agentId,
            runtime.host.status().diagnostic,
          );
    },
  };
}

// No AgentPier maintenance is needed to swap Hermes: only Hermes agents stop, and a
// failed start rolls the installation and their homes back to the snapshot. What
// blocks it is the work of Hermes agents alone, as OpenClaw's update names it
// (runtime-update-blockers.js runtimeBlockerItems): turns and chat summaries in their
// chats and their routine runs under way. "Pause agents and update" resolves the
// items the owner confirmed as for OpenClaw (runtime-update-resolution.js): turns
// stopped, unknown outcomes reviewed, routine runs waited for. `validate()` checks
// that the sets `host` (hermesUpdateHost) waited for are still ready.
export function hermesUpdateMaintenance(services, host) {
  const blockerItems = async ({ settle = true } = {}) => {
    if (!services.assistants) return [];
    if (settle) await services.assistants.settleUserTurns?.();
    return runtimeBlockerItems(services, hermesDescriptor.id);
  };
  return {
    enter: async () => {},
    leave: async () => {},
    quiesce: async () => {},
    blockerItems,
    blockers: async () => blockerCodes(await blockerItems()),
    async resolve(confirmed, options) {
      const items = await blockerItems();
      if (!items.length || !confirmedAll(items, confirmed)) return items;
      return resolveItems(services, items, () => blockerItems(), options);
    },
    validate: async () => host?.assertReady(),
  };
}

/**
 * The owner's Hermes Agent switch (ADR 0006): `state()`, `enable()` (records the
 * opt-in and installs the pinned runtime in the background; the Hermes agents start
 * once it is installed), `disable()` (their process sets stop), `update()` (installs
 * the pinned version beside the selected one and activates it through the update
 * journal, restarting the Hermes agents; a failed start rolls back; work of Hermes
 * agents blocks it, `{ resolveBlockers, items }` resolves the items the owner
 * confirmed, `blockerPreview()` lists them and the state names those of the last
 * refused update as `blockerItems`), and `start()` at
 * server start, which installs or stages the pinned runtime when Hermes is enabled
 * and this AgentPier pins one that is not installed yet (also after an AgentPier
 * update). `onChange()` hears every change of state(): the switch's own, an
 * update's start and its end, with the work that refused it. `services` is the
 * application's, read lazily: agent services exist only while agents are on.
 * `updates` replaces the update journal (tests).
 */
export function createHermesRuntime({ config, services = {}, updates: journalOf }) {
  const { dataDir } = config;
  const hermes = createHermesSwitch({ dataDir });
  const base = hermes.state;
  let updating = null;
  let updateError = null;
  // Why staging failed (runtime-updates.js stageCause), beside its code.
  let updateCause = null;
  let blocked = [];
  hermes.state = () => {
    const state = base();
    return {
      ...state,
      error: state.error || updateError,
      errorCause: (!state.error && updateCause) || null,
      blockerItems: blocked,
      updating: !!updating,
      // A newer pin, or the same release with an extra it lacks (hermes-install.js).
      updateAvailable: state.installed && !state.current,
      agents: hermesAgents(services).length,
    };
  };
  const enable = hermes.enable;
  // Once the background installation settled, the Hermes agents start.
  hermes.enable = async () => {
    await enable();
    hermes
      .settled()
      .then(() => {
        const now = hermes.state();
        if (now.enabled && now.installed)
          return fleetOf(services)?.startAll(hermesAgents(services));
      })
      .catch(() => {});
    return hermes.state();
  };
  const disable = hermes.disable;
  hermes.disable = async () => {
    await disable();
    await fleetOf(services)?.stopAll();
    return hermes.state();
  };
  const journal = (host = hermesUpdateHost(services)) =>
    journalOf?.() ??
    createHermesUpdates({
      dataDir,
      host,
      maintenance: hermesUpdateMaintenance(services, host),
      // Its agents' folders of the shared workspace root, and no other's.
      scope: () => ownProcessUpdateScope(services.assistants?.store),
    });
  hermes.update = async (resolution) => {
    const state = hermes.state();
    if (updating || !state.enabled || !state.installed) return state;
    updateError = null;
    updateCause = null;
    blocked = [];
    const updates = journal();
    updating = (async () => {
      await updates.stage();
      if (updates.status().candidateReady) await updates.activate(resolution);
    })()
      .catch((error) => {
        updateError = stableCode(error, "HERMES_UPDATE_FAILED");
        updateCause = error?.diagnosticCause || null;
        // The work that refused it, as the owner resolves it.
        if (updateError === "UPDATE_BLOCKED") blocked = updates.status().blockerItems;
      })
      .finally(() => {
        updating = null;
        hermes.onChange?.();
      });
    hermes.onChange?.();
    return hermes.state();
  };
  hermes.updating = () => updating || Promise.resolve();
  hermes.blockerPreview = async () =>
    (await hermesUpdateMaintenance(services).blockerItems({ settle: false })).map(
      publicItem,
    );
  hermes.start = () => stageHermesInBackground({ dataDir });
  return hermes;
}

/**
 * The install state of each optional runtime by its id (`services.runtimeInstalls`),
 * which the runtime list shows (runtime-for.js runtimeList): Hermes's is the owner's
 * switch, read at each call, so undefined while none is wired.
 */
export const runtimeInstallsOf = (services) => ({
  [hermesDescriptor.id]: () => services.hermesRuntime?.state(),
});

/**
 * Hermes's wiring into the application (../runtime-wiring.js wireRuntimes calls it
 * once, with the application's `services` and `{ config }`). It makes the owner's
 * Hermes switch, whose every change is pushed over the live topic `runtimes`
 * (`services.live`, once the server listens), and returns what the application keeps:
 *
 * - `services`: the switch as `hermesRuntime`;
 * - `install`: its install state, which the runtime list shows under Hermes's id;
 * - `routes`: the owner's Hermes routes (hermes-routes.js), mounted with the agent
 *   routes;
 * - `listening`: once the server listens, the pinned runtime is installed or staged
 *   when the owner enabled Hermes.
 *
 * Each reads `services.hermesRuntime` at its call, as the agent services are read.
 */
export function wire(services, { config }) {
  const hermes = createHermesRuntime({ config, services });
  hermes.onChange = () => runtimesChanged(services.live);
  return {
    services: { hermesRuntime: hermes },
    install: runtimeInstallsOf(services)[hermesDescriptor.id],
    routes: hermesRoutes,
    listening: () => services.hermesRuntime?.start(),
  };
}

/**
 * Hermes's agent hosts for one assistant graph (../runtime-wiring.js wireAgentHosts):
 * the fleet, attached to the graph's `supervisor`.
 */
export const agentHosts = hermesAgentFleet;

/**
 * What a Hermes agent's apply reads beside its record, for a connected graph
 * (../runtime-wiring.js ownProcessWiring): `(assistant) => inputs`.
 */
export const applyInputs = (connected) => hermesApplyWiring(connected).hermesInputs;
