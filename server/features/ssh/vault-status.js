// What the web app shows about the SSH key vault: one value, `GET /api/ssh-vault` and
// the live topic `ssh.vault` (live-topics.js). `observe(reachable)` is how the key
// backend (key-backend-vault.js `onReachability`) and the vault probe report whether the
// vault answers; `onChange` runs when that differs from what was last seen. Without an
// enrollment (file mode) there is no vault to reach: nothing is observed, `reachable`
// stays true and the server never runs sudo to learn about it.
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { shellQuote } from "../../lib/launch-serialization.js";
import { VAULT_PROTOCOL } from "./key-backend-vault.js";
import { moveKeysToVault } from "./vault-move.js";
import { readEnrollment } from "./vault-enrollment.js";
import { vaultStatusChanged } from "./live-topics.js";

const PROBE_CACHE_MS = 5000;
const vaultScript = fileURLToPath(new URL("../../../scripts/vault.mjs", import.meta.url));

const realPath = (target) => {
  try {
    return fs.realpathSync(target);
  } catch {
    return path.resolve(target);
  }
};

/**
 * The setup command the owner runs in a terminal; installing again updates the vault.
 * Every variable part is shell-quoted.
 */
export function vaultSetupCommand({
  dataDir,
  nodePath = process.execPath,
  script = vaultScript,
  user = os.userInfo().username,
}) {
  return [
    "sudo",
    shellQuote(nodePath),
    shellQuote(script),
    "install",
    "--user",
    shellQuote(user),
    "--data-dir",
    shellQuote(realPath(dataDir)),
  ].join(" ");
}

/**
 * The command an administrator runs to move this instance's keys back to files
 * (scripts/vault.mjs export); quoted as the setup command.
 */
export function vaultExportCommand({
  dataDir,
  nodePath = process.execPath,
  script = vaultScript,
}) {
  return [
    "sudo",
    shellQuote(nodePath),
    shellQuote(script),
    "export",
    "--data-dir",
    shellQuote(realPath(dataDir)),
  ].join(" ");
}

/**
 * `read()` answers `{ mode, reachable, updateNeeded, passwordlessSudo, setupCommand,
 * exportCommand, keysNeedingAttention }`. In vault mode it probes the vault, at most once per 5 s
 * (concurrent readers share one probe). `enrollment` is this instance's entry
 * (vault-enrollment.js) or null.
 */
export function createVaultStatus({
  dataDir,
  keyBackend,
  keyStore,
  enrollment = null,
  onChange = () => {},
  now = Date.now,
  setupOptions = {},
}) {
  const vault = keyBackend?.mode === "vault";
  const setupCommand = vaultSetupCommand({ dataDir, ...setupOptions });
  const exportCommand = vaultExportCommand({
    dataDir,
    nodePath: setupOptions.nodePath,
    script: setupOptions.script,
  });
  // Reachable until a vault operation says otherwise.
  let reachable = true;
  let probed = null; // { at, answer: Promise } of the last probe

  // Remembers what was seen; true when that differs from before.
  function record(next) {
    const changed = next !== reachable;
    reachable = next;
    return changed;
  }
  const announce = () => {
    try {
      onChange();
    } catch {}
  };

  function observe(next) {
    if (!vault || typeof next !== "boolean" || !record(next)) return;
    // The cached probe is older than this news.
    probed = null;
    announce();
  }

  async function probe() {
    let answer;
    try {
      const version = await keyBackend.probe();
      answer = { reachable: true, updateNeeded: Number(version) < VAULT_PROTOCOL };
    } catch {
      answer = { reachable: false, updateNeeded: false };
    }
    if (record(answer.reachable)) announce();
    return answer;
  }

  async function read() {
    let answer = { reachable: true, updateNeeded: false };
    if (vault) {
      if (!probed || now() - probed.at >= PROBE_CACHE_MS)
        probed = { at: now(), answer: probe() };
      answer = await probed.answer;
    }
    return {
      mode: vault ? "vault" : "file",
      reachable: answer.reachable,
      updateNeeded: answer.updateNeeded,
      passwordlessSudo: vault && enrollment?.passwordlessSudo === true,
      setupCommand,
      exportCommand,
      keysNeedingAttention: keyStore.raw().filter((key) => key?.needsAttention === true)
        .length,
    };
  }

  return { read, observe };
}

/**
 * Wires the vault status of a starting server: moves the key files into the vault (never
 * fails the start), makes the key backend report reachability, and signals the live topic
 * through `hub()` (the live hub starts later, so it may not exist yet). Returns the status.
 */
export async function wireSshVault(config, sshManagement, hub) {
  const { keyBackend, keyStore } = sshManagement.store;
  const changed = () => {
    try {
      vaultStatusChanged(hub());
    } catch {}
  };
  const status = createVaultStatus({
    dataDir: config.dataDir,
    keyBackend,
    keyStore,
    enrollment: readEnrollment({ dataDir: config.dataDir }),
    onChange: changed,
  });
  if (keyBackend.mode === "vault") keyBackend.onReachability = status.observe;
  await moveKeysToVault({ keyStore, backend: keyBackend, onChange: changed });
  changed();
  return status;
}
