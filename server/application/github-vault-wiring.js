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
import { forwarderSocketFor } from "../features/ssh/vault-token-wire.js";

// The broker of a vault-mode start, or null when the vault serves no forwarder path.
function createBroker(services, vault, log) {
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
  return new GithubBroker({ dataDir, routes, accessTokens, forwarderSocket, log });
}

/**
 * Sets `services.githubTokens` and `services.repositories.vault` (and in vault mode
 * `services.githubBroker`) and answers `{ adapter, move }`, or null without a
 * repository store or token backend. `originFor` and `moveTimeoutMs` are test seams of
 * GithubTokenVault (identity and 3 s in production).
 */
export function wireGithubVault(
  services,
  { log = console, originFor, moveTimeoutMs } = {},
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
  let broker = null;
  try {
    if (tokens.mode === "vault") broker = createBroker(services, vault, log);
  } catch (error) {
    // The tokens still move; only the broker's users go without it.
    log.warn(`GitHub broker could not be set up (${error?.code || "error"}).`);
  }
  if (broker) services.githubBroker = broker;
  const move = async () => {
    try {
      await broker?.start();
    } catch (error) {
      log.warn(`GitHub broker could not start (${error?.code || "error"}).`);
    }
    return vault.moveAll();
  };
  return { adapter: vault.tokenStore(), move };
}
