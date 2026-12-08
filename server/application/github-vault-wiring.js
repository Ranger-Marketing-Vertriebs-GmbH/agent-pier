// GitHub connection tokens and the key vault, wired from the services at the server
// start's token step (vault-token-wiring.js): the GithubTokenVault the repository
// routes and the store use, the adapter for the reconciliation, the counts and the
// take-in, and the move of plaintext tokens, which has its own path (one record per
// origin and a check before the marker; github-token-vault.js moveAll). In vault mode
// also the GitHub broker (`services.githubBroker`), started before the move; shutdown.js
// closes it. After the move, at every start in vault mode, no copy of a moved token
// stays: the gh folders of sessions and agents are written again and the agents'
// GitHub access is compiled again (at their next start while they are switched off);
// a session that runs keeps what it has until it is reloaded.
import fs from "node:fs";
import path from "node:path";
import { AccessTokens } from "../features/github-broker/access-tokens.js";
import { BrokerRoutes } from "../features/github-broker/broker-routes.js";
import { GithubBroker, brokerDir } from "../features/github-broker/github-broker.js";
import { GithubTokenVault } from "../features/repositories/github-token-vault.js";
import { keepFolderHolders } from "../features/repositories/github-vault-launch.js";
import { forwarderSocketFor } from "../features/ssh/vault-token-wire.js";

// `{ broker, routes, accessTokens, forwarderSocket }` of a vault-mode start, or null
// when the vault serves no forwarder path.
function createBroker(services, vault, log, seams) {
  const forwarderSocket = forwarderSocketFor(
    services.sshManagement?.store?.keyBackend?.agentSocket,
  );
  const dataDir = services.config?.dataDir;
  if (!forwarderSocket || !dataDir) return null;
  const accessTokens = new AccessTokens({
    file: path.join(brokerDir(dataDir), "access.json"),
    log,
  });
  const routes = new BrokerRoutes({
    accessTokens,
    githubTokens: vault,
    repositories: services.repositories,
  });
  const broker = new GithubBroker({
    dataDir,
    routes,
    accessTokens,
    forwarderSocket,
    log,
    ...seams,
  });
  return { broker, routes, accessTokens, forwarderSocket };
}

// What a crash leaves of a write or clone that may hold a file-mode token: a secret
// file's temporary (storage.js writePrivateText), a gh folder's (writeJsonAtomic, and
// github-credentials.js writeAtomic for shell-env.sh and the push helper) and a clone's
// scratch folder with its credential.json (repository-store.js clone); and the staging
// folder of a broker CA being written (broker-ca.js replacePair).
const leftovers = [
  ["secrets", /^[^/]+\.json\.[0-9a-f-]{36}\.tmp$/],
  ["folder", /^\.tmp-\d+-[0-9a-f]+$|^[^/]+\.\d+\.tmp$/],
  ["data", /^\.clone-[A-Za-z0-9]{6}$|^\.broker-ca-[A-Za-z0-9]{6}$/],
];

const entries = (dir) => {
  try {
    return fs.readdirSync(dir, { withFileTypes: true });
  } catch {
    return [];
  }
};

// Removes the leftovers above; at the start, before anything writes or clones there.
function removeLeftovers(services, log) {
  const dataDir = services.config?.dataDir;
  const dirs = {
    data: dataDir ? [dataDir] : [],
    secrets: [services.repositories.secretDir].filter(Boolean),
    folder: entries(services.github?.directory)
      .filter((entry) => entry.isDirectory())
      .map((entry) => path.join(entry.parentPath, entry.name)),
  };
  let failed = false;
  for (const [where, pattern] of leftovers)
    for (const dir of dirs[where])
      for (const entry of entries(dir))
        if (pattern.test(entry.name))
          try {
            fs.rmSync(path.join(dir, entry.name), { recursive: true, force: true });
          } catch {
            failed = true;
          }
  if (failed)
    log.warn("A leftover of an interrupted GitHub token write could not be removed.");
}

// A check that GitHub took the token clears the connection's rejected mark.
const ACCEPTED = new Set(["valid", "expiring"]);
// A broker that could not start at the server's start is tried again after each of
// these delays (ms), then not before the next server start.
const START_RETRY_MS = [5_000, 30_000, 120_000, 600_000];

/**
 * Sets `services.githubTokens` and `services.repositories.vault` (and in vault mode
 * `services.githubBroker` and `services.repositories.broker`, with the hooks that clear
 * a connection's rejected mark after a successful check or a new token, and hands the
 * broker to `services.github` for session launches) and answers
 * `{ adapter, move, routes, broker, accessTokens, forwarderSocket }` (the last four null
 * without a broker), or null without a repository store or token backend. `originFor`
 * and `moveTimeoutMs` are test seams of GithubTokenVault (identity and 3 s in
 * production), `brokerSeams` the broker's
 * (`home`, `directRequest`), `startRetryMs` the delays of START_RETRY_MS.
 * `onLaterStart()` runs once a broker that could not start listens on a later try.
 */
export function wireGithubVault(
  services,
  {
    log = console,
    originFor,
    moveTimeoutMs,
    brokerSeams = {},
    startRetryMs = START_RETRY_MS,
    onLaterStart = () => {},
  } = {},
) {
  const repositories = services?.repositories;
  const tokens = services?.sshVault?.tokenBackend;
  if (!repositories || !tokens) return null;
  const vault = new GithubTokenVault({
    repositories,
    tokens,
    log,
    ...(originFor ? { originFor } : {}),
    ...(moveTimeoutMs ? { moveTimeoutMs } : {}),
  });
  services.githubTokens = vault;
  repositories.vault = vault;
  let created = null;
  try {
    if (tokens.mode === "vault")
      created = createBroker(services, vault, log, brokerSeams);
  } catch (error) {
    // The tokens still move; only the broker's users go without it.
    log.warn(`GitHub broker could not be set up (${error?.code || "error"}).`);
  }
  const {
    broker = null,
    routes = null,
    accessTokens = null,
    forwarderSocket = null,
  } = created ?? {};
  if (broker) {
    services.githubBroker = broker;
    repositories.broker = broker;
    repositories.onChecked = (id, result) => {
      if (ACCEPTED.has(result?.state)) routes.clearRejected(id);
    };
    vault.onSaved = (id) => routes.clearRejected(id);
    // Sessions launched from now on use the broker for connections in the vault.
    if (services.github) services.github.broker = broker;
  }
  // The agents' GitHub access compiled again (agent-github.js refresh), not awaited:
  // their runtimes converge in the background, under admission. False while the agent
  // feature is switched off.
  const refreshAgents = () => {
    const assistants = services.assistants;
    const agentGithub = assistants?.workflows?.github;
    if (!agentGithub) return false;
    assistants.admit(() => agentGithub.refresh()).catch(() => {});
    return true;
  };
  const syncFolders = async () => {
    try {
      await services.github?.sync();
    } catch (error) {
      log.warn(
        `GitHub session folders could not be written (${error?.code || "error"}).`,
      );
    }
  };
  // Only sessions and agents that still have a github-sessions folder keep their access
  // token; the gh sockets of the others are not opened again. Then the broker listens.
  const startBroker = async () => {
    if (services.github)
      await broker.retain(keepFolderHolders(services.github.directory));
    await broker.start();
  };
  // A broker that could not start is tried again after each delay; once it listens,
  // the gh folders and the agents' configuration name it. A closed broker ends it.
  const retryStart = (attempt = 0) => {
    const delay = startRetryMs[attempt];
    if (delay === undefined) return;
    setTimeout(async () => {
      try {
        await startBroker();
      } catch (error) {
        if (error?.code === "GITHUB_BROKER_CLOSED") return;
        log.warn(`GitHub broker could not start (${error?.code || "error"}).`);
        return retryStart(attempt + 1);
      }
      log.info("GitHub broker started on a later try.");
      await syncFolders();
      refreshAgents();
      onLaterStart();
    }, delay).unref();
  };
  const move = async () => {
    try {
      if (broker) await startBroker();
    } catch (error) {
      log.warn(`GitHub broker could not start (${error?.code || "error"}).`);
      retryStart();
    }
    const result = await vault.moveAll();
    if (!vault.vaultMode) return result;
    // At every start in vault mode, once the broker listens: the copies file mode wrote
    // go, and the gh folders and the agents' configuration name the broker (the start's
    // own sync ran before it existed).
    removeLeftovers(services, log);
    await syncFolders();
    if (!refreshAgents()) {
      services.assistantFeature?.events?.once("started", refreshAgents);
      if (result.moved)
        log.info(
          "GitHub tokens moved into the key vault: the agents' stored GitHub configuration is written again at their next start.",
        );
    }
    return result;
  };
  return {
    adapter: vault.tokenStore(),
    move,
    routes,
    broker,
    accessTokens,
    forwarderSocket,
  };
}
