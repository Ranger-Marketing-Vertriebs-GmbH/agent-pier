import fs from "node:fs";
import path from "node:path";
import { stripVTControlCharacters } from "node:util";
import { readJSON, writePrivate } from "../../../lib/storage.js";
import { accountFolder } from "../account-folder.js";
import {
  codexCredentialStoreArgs,
  codexCredentialStoreConfig,
  pinCodexCredentialStores,
} from "../../providers/codex-credential-stores.js";

/** Environment that keeps one account's Codex state under `root`. */
export function profileEnv(root, owner) {
  return { CODEX_HOME: accountFolder(root, "codex", owner) };
}

export function configRoot(env, home) {
  return env.CODEX_HOME || path.join(env.HOME || home, ".codex");
}

export const dataRoot = configRoot;

/** The config.toml layers Codex reads for a session in `cwd`: the account's, the project's. */
export const configFiles = (env, home, cwd) => [
  path.join(configRoot(env, home), "config.toml"),
  path.join(cwd, ".codex", "config.toml"),
];

export function parseAuthStatus(stdout, stderr, exitCode) {
  const output = stripVTControlCharacters(`${stdout || ""}\n${stderr || ""}`);
  if (exitCode === 0 && /^Logged in using .+/m.test(output)) return "authenticated";
  if (exitCode === 1 && /^Not logged in\s*$/m.test(output)) return "unauthenticated";
  return "unknown";
}

/**
 * Where a managed account keeps its Codex credentials: file stores inside CODEX_HOME
 * (see codex-credential-stores.js) and the API key in auth.json.
 * seedProfile(root, { apiKey, providerSelected }): a new account's file stores, and
 * its API key unless a provider serves it. storeApiKey(root, apiKey, {
 * providerSelected, owner }): a rotated key, likewise. removeApiKey(root, owner): takes
 * the key out, a ChatGPT login beside it stays. `owner`: accountOwner (account-folder.js). args(): the command-line overrides
 * every Codex process of the account takes. pin(launch, profileDir): repairs the
 * file stores in the launch's CODEX_HOME.
 */
export const credentials = {
  seedProfile(root, { apiKey, providerSelected }) {
    const dir = accountFolder(root, "codex");
    fs.writeFileSync(path.join(dir, "config.toml"), codexCredentialStoreConfig(), {
      mode: 0o600,
    });
    if (apiKey && !providerSelected)
      writePrivate(path.join(dir, "auth.json"), { OPENAI_API_KEY: apiKey });
  },
  storeApiKey(root, apiKey, { providerSelected, owner }) {
    if (!providerSelected)
      writePrivate(path.join(accountFolder(root, "codex", owner), "auth.json"), {
        OPENAI_API_KEY: apiKey,
      });
  },
  removeApiKey(root, owner) {
    const file = path.join(accountFolder(root, "codex", owner), "auth.json");
    const stat = fs.lstatSync(file, { throwIfNoEntry: false });
    if (!stat) return;
    // Codex writes a file; the login behind a link is not this account's to copy.
    const auth = stat.isFile() ? readJSON(file, null) : { OPENAI_API_KEY: "" };
    if (!auth || typeof auth.OPENAI_API_KEY !== "string") return;
    const { OPENAI_API_KEY: _key, ...remaining } = auth;
    if (Object.keys(remaining).length) writePrivate(file, remaining);
    else fs.rmSync(file, { force: true });
  },
  args: codexCredentialStoreArgs,
  pin(launch, profileDir) {
    pinCodexCredentialStores(path.join(launch.env.CODEX_HOME, "config.toml"), profileDir);
  },
};
