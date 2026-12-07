// GitHub connection tokens and the key vault, wired from the services at the server
// start's token step (vault-token-wiring.js): the GithubTokenVault the repository
// routes and the store use, the adapter for the reconciliation, the counts and the
// take-in, and the move of plaintext tokens, which has its own path (one record per
// origin and a check before the marker; github-token-vault.js moveAll). In vault mode
// also the GitHub broker (`services.githubBroker`), started before the move; shutdown.js
// closes it.
import path from "node:path";
import { AccessTokens } from "../features/github-broker/access-tokens.js";
import { BrokerRoutes } from "../features/github-broker/broker-routes.js";
import { GithubBroker, brokerDir } from "../features/github-broker/github-broker.js";
import { GithubTokenVault } from "../features/repositories/github-token-vault.js";
import { keepFolderHolders } from "../features/repositories/github-vault-launch.js";
import { forwarderSocketFor } from "../features/ssh/vault-token-wire.js";

// `{ broker, routes, accessTokens }` of a vault-mode start, or null when the vault serves
// no forwarder path.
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
  return { broker, routes, accessTokens };
}

// A check that GitHub took the token clears the connection's rejected mark.
const ACCEPTED = new Set(["valid", "expiring"]);

/**
 * Sets `services.githubTokens` and `services.repositories.vault` (and in vault mode
 * `services.githubBroker` and `services.repositories.broker`, with the hooks that clear
 * a connection's rejected mark after a successful check or a new token, and hands the
 * broker to `services.github` for session launches) and answers
 * `{ adapter, move, routes }` (`routes` null without a broker), or null without a
 * repository store or token backend. `originFor` and `moveTimeoutMs` are test seams of
 * GithubTokenVault (identity and 3 s in production), `brokerSeams` the broker's
 * (`home`, `directRequest`).
 */
export function wireGithubVault(
  services,
  { log = console, originFor, moveTimeoutMs, brokerSeams = {} } = {},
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
  const { broker = null, routes = null, accessTokens = null } = created ?? {};
  if (broker) {
    services.githubBroker = broker;
    repositories.broker = broker;
    repositories.onChecked = (id, result) => {
      if (ACCEPTED.has(result?.state)) routes.clearRejected(id);
    };
    vault.onSaved = (id) => routes.clearRejected(id);
    // Sessions launched from now on use the broker for connections in the vault.
    if (services.github)
      Object.assign(services.github, {
        broker,
        accessTokens,
        brokerHome: brokerSeams.home,
      });
  }
  const move = async () => {
    try {
      // Only sessions and agents that still have a github-sessions folder keep their
      // access token; the gh sockets of the others are not opened again.
      if (broker && services.github)
        await broker.retain(keepFolderHolders(services.github.directory));
      await broker?.start();
    } catch (error) {
      log.warn(`GitHub broker could not start (${error?.code || "error"}).`);
    }
    return vault.moveAll();
  };
  return { adapter: vault.tokenStore(), move, routes };
}
