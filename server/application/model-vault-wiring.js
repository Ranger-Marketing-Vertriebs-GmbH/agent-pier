// Provider keys and the key vault, wired from the services at the server start's token
// step (vault-token-wiring.js): the ModelKeyVault the routes save through, the view
// hooks that tell the API where a key lives, the adapter for the reconciliation, the
// counts and the take-in, and the move of plaintext keys (model-key-vault.js moveAll).
// In vault mode with a GitHub broker also ModelAccess (`services.modelAccess`), which
// hands out the model door's access tokens on the broker.
//
// At every start in vault mode the broker's model holders that no longer belong to
// anything go (keepModelHolders), and the terminal launch files a crash left behind,
// which may hold a key of file mode, are deleted. After a move the agents compile
// their providers again: OpenClaw through the deferred restart a saved connection
// change uses (pending-restart.js), Hermes agents through their own apply.
import fs from "node:fs";
import path from "node:path";
import {
  hostOf,
  ownProcess,
  runtimeAccepts,
} from "../features/assistants/runtimes/runtime-for.js";
import { ModelAccess, keepModelHolders } from "../features/providers/model-access.js";
import { ModelKeyVault } from "../features/providers/model-key-vault.js";

// The ids of the agents on a host of their own (Hermes's), or null when the agent store cannot be read (the agent
// feature switched off, or a store that throws): every agent holder then stays.
function ownProcessAgentIds(services) {
  try {
    const store = services.assistants?.store;
    if (!store) return null;
    return new Set(
      store
        .listAssistants()
        .filter(ownProcess)
        .map((agent) => agent.id),
    );
  } catch {
    return null;
  }
}

// Deletes every <dataDir>/sessions/*.launch.json: the launcher deletes its file once
// read, so one left is a crash's, and no launch runs during the start's token step.
function removeLaunchFiles(dataDir, log) {
  const directory = path.join(dataDir, "sessions");
  let names = [];
  try {
    names = fs.readdirSync(directory);
  } catch {
    return;
  }
  let failed = false;
  for (const name of names)
    if (name.endsWith(".launch.json"))
      try {
        fs.rmSync(path.join(directory, name), { force: true });
      } catch {
        failed = true;
      }
  if (failed) log.warn("A leftover session launch file could not be removed.");
}

// Applies each Hermes agent that may run now, as the agents' GitHub refresh does
// (agent-github.js refresh): not archived, its runtime accepts it (Hermes switched on
// and installed), under admission (none during maintenance); none while an agent
// update needs recovery, as the feature's start (assistants.js startAssistantServices).
// An apply starts a set that does not run, with the home it just compiled.
export function applyRunnableOwnAgents(services) {
  const assistants = services.assistants;
  if (services.assistantUpdates?.status().recoveryRequired) return;
  for (const profile of assistants.store.listAssistants())
    if (
      ownProcess(profile) &&
      !profile.archivedAt &&
      runtimeAccepts(assistants.runtime, profile)
    )
      assistants.admit(() => assistants.config.apply(profile.id)).catch(() => {});
}

/**
 * Sets `services.modelKeys` and `services.providerConnections.modelKeys` (also in file
 * mode), the view hooks of the provider connections and the accounts,
 * `services.endpointTester.modelKeys`, and in vault mode with a broker
 * `services.modelAccess` and `services.providerConnections.modelAccess`. Answers
 * `{ adapter, move, retain, brokerStarted, refreshAgents }`, or null without provider
 * connections or a token backend. `retain()` keeps the broker's model holders of
 * sessions and Hermes agents that exist, and the Gateway's (no-op without a broker);
 * `move({ alsoRefresh, whenHeld })` deletes leftover launch files, moves the plaintext
 * keys and refreshes the agents once, also after a move that failed, when a key moved,
 * `alsoRefresh` (an agent service key moved or is in the vault), or `whenHeld` and a
 * key is in the vault; `brokerStarted({ also })` refreshes them when a key is in the
 * vault or `also` (an agent service key is); `refreshAgents()` refreshes them now, or
 * once the agent feature starts; none of them throws.
 * `originFor` and `moveTimeoutMs` are test seams of ModelKeyVault.
 */
export async function wireModelVault(
  services,
  {
    log = console,
    broker = null,
    accessTokens = null,
    forwarderSocket = null,
    originFor,
    moveTimeoutMs,
  } = {},
) {
  const connections = services?.providerConnections;
  const tokens = services?.sshVault?.tokenBackend;
  if (!connections || !tokens) return null;
  const keys = new ModelKeyVault({
    connections,
    accounts: services.accounts ?? null,
    tokens,
    log,
    ...(originFor ? { originFor } : {}),
    ...(moveTimeoutMs ? { moveTimeoutMs } : {}),
  });
  services.modelKeys = keys;
  connections.modelKeys = keys;
  connections.view = (record) => keys.view(record, "connection");
  if (services.accounts)
    services.accounts.view = (record) => keys.view(record, "account");
  if (services.endpointTester) services.endpointTester.modelKeys = keys;
  if (tokens.mode === "vault" && broker && accessTokens && forwarderSocket) {
    const access = new ModelAccess({ broker, keys, accessTokens, forwarderSocket, log });
    services.modelAccess = access;
    connections.modelAccess = access;
  }

  const retain = async () => {
    if (!broker) return;
    try {
      const sessionIds = new Set(
        (await services.sessions.list()).map((session) => session.id),
      );
      await broker.retain(
        keepModelHolders({ sessionIds, agentIds: ownProcessAgentIds(services) }),
      );
    } catch (error) {
      log.warn(`Model access holders could not be checked (${error?.code || "error"}).`);
    }
  };

  // OpenClaw restarts once nothing is busy when its gateway runs (a stopped one
  // compiles at its next start); Hermes agents that may run apply in the background
  // (applyRunnableOwnAgents). False while the agent feature is switched off.
  const refreshAgents = () => {
    const assistants = services.assistants;
    if (!assistants) return false;
    try {
      if (hostOf(assistants.runtime).status().availability !== "disabled")
        services.assistantProviderSynchronization?.pending?.request("connection");
      applyRunnableOwnAgents(services);
    } catch (error) {
      log.warn(
        `The agents could not be refreshed after a key move (${error?.code || "error"}).`,
      );
    }
    return true;
  };

  // Now, or once the agent feature starts.
  const refreshOnce = () => {
    if (!refreshAgents())
      services.assistantFeature?.events?.once("started", refreshAgents);
  };

  // Whether a provider key is in the vault; a store that cannot be read counts as one.
  const held = () => {
    try {
      return keys.tokenStore().markers().length > 0;
    } catch {
      return true;
    }
  };

  const move = async ({ alsoRefresh = false, whenHeld = false } = {}) => {
    if (!keys.vaultMode) return keys.moveAll();
    // First, so a move that fails leaves no launch file with a key behind.
    removeLaunchFiles(services.config.dataDir, log);
    let result;
    try {
      result = await keys.moveAll();
    } catch (error) {
      log.warn(`Provider keys could not be moved (${error?.code || "error"}).`);
      result = { moved: 0, left: 0 };
    }
    if (result.moved > 0 || alsoRefresh || (whenHeld && held())) refreshOnce();
    return result;
  };

  // The broker listens only on a later try (github-vault-wiring.js): the agents compiled
  // while it was down run blocked on every key in the vault.
  const brokerStarted = ({ also = false } = {}) => {
    if (also || held()) refreshAgents();
  };

  return {
    adapter: keys.tokenStore(),
    move,
    retain,
    brokerStarted,
    refreshAgents: refreshOnce,
  };
}
