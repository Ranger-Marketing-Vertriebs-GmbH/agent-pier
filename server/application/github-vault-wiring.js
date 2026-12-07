// GitHub connection tokens and the key vault, wired from the services at the server
// start's token step (vault-token-wiring.js): the GithubTokenVault the repository
// routes and the store use, the adapter for the reconciliation, the counts and the
// take-in, and the move of plaintext tokens, which has its own path (one record per
// origin and a check before the marker; github-token-vault.js moveAll).
import { GithubTokenVault } from "../features/repositories/github-token-vault.js";

/**
 * Sets `services.githubTokens` and `services.repositories.vault` and answers
 * `{ adapter, move }`, or null without a repository store or token backend. `originFor`
 * and `moveTimeoutMs` are test seams of GithubTokenVault (identity and 3 s in
 * production).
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
  return { adapter: vault.tokenStore(), move: () => vault.moveAll() };
}
