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
import { hostOf, ownProcess } from "../features/assistants/runtimes/runtime-for.js";
import { applyOwnProcessAgents } from "../features/assistants/web-tools-changes.js";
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

/**
 * Sets `services.modelKeys` and `services.providerConnections.modelKeys` (also in file
 * mode), the view hooks of the provider connections and the accounts,
 * `services.endpointTester.modelKeys`, and in vault mode with a broker
 * `services.modelAccess` and `services.providerConnections.modelAccess`. Answers
 * `{ adapter, move, retain, brokerStarted }`, or null without provider connections or a
 * token backend. `retain()` keeps the broker's model holders of sessions and Hermes
 * agents that exist, and the Gateway's (no-op without a broker); `move()` deletes
 * leftover launch files, moves the plaintext keys and, when a key moved, refreshes the
 * agents; `brokerStarted()` refreshes them when a key is in the vault; none of them
 * throws. `originFor` and `moveTimeoutMs` are test seams of ModelKeyVault.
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
  // compiles at its next start); Hermes agents apply in the background. False while
  // the agent feature is switched off.
  const refreshAgents = () => {
    const assistants = services.assistants;
    if (!assistants) return false;
    try {
      if (hostOf(assistants.runtime).status().availability !== "disabled")
        services.assistantProviderSynchronization?.pending?.request("connection");
      applyOwnProcessAgents(assistants);
    } catch (error) {
      log.warn(
        `The agents could not be refreshed after the provider key move (${error?.code || "error"}).`,
      );
    }
    return true;
  };

  const move = async () => {
    if (!keys.vaultMode) return keys.moveAll();
    // First, so a move that fails leaves no launch file with a key behind.
    removeLaunchFiles(services.config.dataDir, log);
    let result;
    try {
      result = await keys.moveAll();
    } catch (error) {
      log.warn(`Provider keys could not be moved (${error?.code || "error"}).`);
      return { moved: 0, left: 0 };
    }
    if (result.moved > 0 && !refreshAgents())
      services.assistantFeature?.events?.once("started", refreshAgents);
    return result;
  };

  // The broker listens only on a later try (github-vault-wiring.js): the agents compiled
  // while it was down run blocked on every key in the vault.
  const brokerStarted = () => {
    let held = true;
    try {
      held = keys.tokenStore().markers().length > 0;
    } catch {}
    if (held) refreshAgents();
  };

  return { adapter: keys.tokenStore(), move, retain, brokerStarted };
}
