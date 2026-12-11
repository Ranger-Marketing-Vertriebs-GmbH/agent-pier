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
import { launcherPath } from "../../lib/operator-commands.js";
import { runsAsInstalledService } from "../operations/service-unit.js";
import { VAULT_PROTOCOL } from "./key-backend-vault.js";
import { accessKeyFolder } from "./vault-access-key.js";
import { moveKeysToVault } from "./vault-move.js";
import { movePasswordsToVault } from "./vault-password-move.js";
import { drainPasswordRemovals } from "./vault-password-removals.js";
import { readEnrollment } from "./vault-enrollment.js";
import { passwordInVault, passwordNeedsAttention } from "./sftp-host-access.js";
import { chainRelayChange } from "./password-backend.js";
import { vaultStatusChanged } from "./live-topics.js";
import { createTokenBackend } from "./token-backend.js";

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
 * The setup command followed by the restart of the installed service, run without sudo
 * as the user who pasted it (`agentpier service restart`), so one paste does both. Only
 * for a release installation (its launcher, `env.AGENTPIER_INSTALL_ROOT`) whose server
 * runs as that service (`asService`); null otherwise, and the owner restarts it.
 */
export function vaultSetupAndRestartCommand(
  setupCommand,
  { env = process.env, asService = runsAsInstalledService } = {},
) {
  const launcher = launcherPath(env);
  if (!launcher || asService({ env }) !== true) return null;
  return `${setupCommand} && ${shellQuote(launcher)} service restart`;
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
 * setupAndRestartCommand, exportCommand, keysNeedingAttention, keysInVault,
 * passwordsNeedingAttention, passwordsInVault, sftpPasswordsInVault,
 * tokensInVault, tokensNeedingAttention, tokensLeftAsFiles, tokensFileReason,
 * mailPasswordsInVault, vaultProtocol, accessKeyUnknown, accessKeyRefused,
 * accessKeyUnusable }`. In
 * vault mode it probes the vault, at most once per 5 s (concurrent readers share one
 * probe). `vaultProtocol` is the protocol the vault last answered with (null in file
 * mode or while it does not answer), so the notice can say what an older vault lacks.
 * The access fields come from the key backend's VaultAccess (vault-access.js):
 * `accessKeyUnknown` a reachable vault of protocol 10 or newer has no digest for this
 * installation, `accessKeyRefused` it has one of another key (the key file was
 * replaced) — both are mended by running install again;
 * `accessKeyUnusable` `{ folder, reason }` while the key file cannot be used, which
 * install cannot mend (null otherwise). None of them falls back to files. A change of
 * the access state runs `onChange`; while the key is refused, each probe asks the vault
 * once with the key, so a mended installation clears it.
 * `enrollment` is this instance's entry (vault-enrollment.js) or null;
 * `passwordsNeedingAttention()` counts the SFTP passwords that could not move into the
 * vault (always 0 in file mode); `passwordRelay()` whether the vault serves the relay
 * that holds SFTP passwords (`passwordsInVault`, last known while it does not answer);
 * `sftpPasswordsInVault()` counts the SFTP passwords the vault holds. `keysInVault` and
 * `sftpPasswordsInVault` are the vault line's counts (0 in file mode or while the
 * catalog cannot be read).
 * `setTokenCounts(counts)` names the function the token fields come from
 * (vault-token-wiring.js); until then, and while it fails, they are 0 and null.
 * `setupAndRestartCommand` is the setup command that also restarts the service, or
 * null (vaultSetupAndRestartCommand, `serviceOptions` for tests): the notice shows it
 * where a restart follows, and the plain one where reloading the page is enough.
 * `setMailCounts(count)` names the function that counts the mail passwords in the vault
 * (mail-vault-wiring.js; 0 in file mode, without one or while it fails). `changed()`
 * announces a change that no probe sees (a mail password saved or moved).
 */
export function createVaultStatus({
  dataDir,
  keyBackend,
  keyStore,
  enrollment = null,
  onChange = () => {},
  passwordsNeedingAttention = () => 0,
  passwordRelay = () => false,
  sftpPasswordsInVault = () => 0,
  relayProbe = null,
  now = Date.now,
  setupOptions = {},
  serviceOptions = {},
}) {
  const vault = keyBackend?.mode === "vault";
  const access = vault ? (keyBackend.access ?? null) : null;
  const setupCommand = vaultSetupCommand({ dataDir, ...setupOptions });
  const setupAndRestartCommand = vaultSetupAndRestartCommand(
    setupCommand,
    serviceOptions,
  );
  const exportCommand = vaultExportCommand({
    dataDir,
    nodePath: setupOptions.nodePath,
    script: setupOptions.script,
  });
  // Reachable until a vault operation says otherwise.
  let reachable = true;
  let probed = null; // { at, answer: Promise } of the last probe
  // Counts observations: a probe answers only if none arrived while it ran, so an
  // older answer never overwrites newer news.
  let generation = 0;
  let tokenCounts = null;
  let mailCount = null;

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
    if (!vault || typeof next !== "boolean") return;
    generation += 1;
    if (!record(next)) return;
    // The cached probe is older than this news.
    probed = null;
    announce();
  }

  async function probe() {
    const started = generation;
    let answer;
    try {
      const version = await keyBackend.probe();
      const protocol = Number.isSafeInteger(Number(version)) ? Number(version) : null;
      answer = {
        reachable: true,
        updateNeeded: Number(version) < VAULT_PROTOCOL,
        protocol,
      };
      // Only a keyed request shows whether the vault accepts the key again.
      if (access?.standing() === "key-refused")
        await Promise.resolve()
          .then(() => keyBackend.checkAccess?.())
          .catch(() => {});
      await Promise.resolve()
        .then(() => relayProbe?.())
        .catch(() => {});
    } catch {
      answer = { reachable: false, updateNeeded: false, protocol: null };
    }
    if (started !== generation) return { ...answer, reachable };
    if (record(answer.reachable)) announce();
    return answer;
  }

  async function read() {
    let answer = { reachable: true, updateNeeded: false, protocol: null };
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
      setupAndRestartCommand,
      exportCommand,
      keysNeedingAttention: count(
        () => keyStore.raw().filter((key) => key?.needsAttention === true).length,
      ),
      // The keys whose identity file is gone into the vault (SshKeyStore.storageOf).
      keysInVault: vault
        ? count(
            () =>
              keyStore.raw().filter((key) => keyStore.storageOf(key) === "vault").length,
          )
        : 0,
      passwordsNeedingAttention: vault ? count(passwordsNeedingAttention) : 0,
      passwordsInVault: vault && passwordRelay() === true,
      sftpPasswordsInVault: vault ? countOf(count(sftpPasswordsInVault)) : 0,
      ...(await tokenFields(tokenCounts)),
      mailPasswordsInVault: vault && mailCount ? countOf(count(mailCount)) : 0,
      vaultProtocol: answer.reachable ? answer.protocol : null,
      ...accessFields(access, answer.reachable),
    };
  }

  const setTokenCounts = (counts) => {
    tokenCounts = typeof counts === "function" ? counts : null;
  };
  const setMailCounts = (counts) => {
    mailCount = typeof counts === "function" ? counts : null;
  };
  if (access) access.onChange = announce;
  return { read, observe, setTokenCounts, setMailCounts, changed: announce };
}

// What stands between this installation and its vault (VaultAccess.standing).
function accessFields(access, reachable) {
  const standing = access?.standing() ?? null;
  return {
    accessKeyUnknown: reachable && standing === "key-unknown",
    accessKeyRefused: reachable && standing === "key-refused",
    accessKeyUnusable:
      standing === "key-unusable"
        ? { folder: accessKeyFolder(access.dataDir), reason: access.problem }
        : null,
  };
}

const tokenReasons = new Set([
  "update-needed",
  "no-forwarder",
  "proxy-or-ca",
  "outside-limits",
  "update-recovery",
  "login-renewal",
  "login-own-reason",
]);
const countOf = (value) => (Number.isSafeInteger(value) && value >= 0 ? value : 0);

// The token fields of the status; the defaults while no count is set or it fails.
async function tokenFields(counts) {
  let value = null;
  try {
    value = counts ? await counts() : null;
  } catch {}
  return {
    tokensInVault: countOf(value?.inVault),
    tokensNeedingAttention: countOf(value?.needingAttention),
    tokensLeftAsFiles: countOf(value?.leftAsFiles),
    tokensFileReason: tokenReasons.has(value?.fileReason) ? value.fileReason : null,
  };
}

// An attention count, 0 while the catalog cannot be read (its own 503 names that): the
// rest of the status still answers.
function count(read) {
  try {
    return read();
  } catch {
    return 0;
  }
}

// The password accesses that need the owner while the vault serves a relay: those still
// in a file (not moved: an unreadable file, a put the vault refused) and those whose
// current password the start's reconciliation found nowhere (`missing`: id → revision).
function passwordAttention(store, missing) {
  if (!store.catalog) return 0;
  return (store.catalog.read().sftpHosts || []).filter(
    (row) => row && passwordNeedsAttention(store.passwordBackend, missing, row),
  ).length;
}

/**
 * Wires the vault status of a starting server: moves the key files and then the SFTP
 * password files into the vault (never fails the start), makes the key and password
 * backends report reachability, and signals the live topic through `hub()`. The password
 * move, with the reconciliation of queued removals before and after it, holds a lease of
 * the mutation barrier, so no backup snapshot interleaves; saves are not excluded by it,
 * but the move runs before the HTTP server listens and each of its steps re-reads the
 * catalog in a transaction of its own. The live hub starts later: until then `hub()` reads a
 * binding that is not initialised yet (a ReferenceError) or answers undefined, and
 * nothing is signalled; any other error is not swallowed. Returns the status, with the
 * token backend of HTTP tokens as `status.tokenBackend` (its reachability observed in
 * vault mode, probed with each status probe). In file
 * mode it notes once when the enrollment lists this user for another data directory,
 * and leaves hosts a vault-mode backup restored without their password asking for it.
 */
export async function wireSshVault(
  config,
  sshManagement,
  hub,
  { log = console, env = process.env } = {},
) {
  const { store, barrier } = sshManagement;
  const { keyBackend, keyStore } = store;
  const currentHub = () => {
    try {
      return hub();
    } catch (error) {
      if (error instanceof ReferenceError) return undefined;
      throw error;
    }
  };
  const changed = () => vaultStatusChanged(currentHub());
  // Where passwords are also decides the access list's problem marks.
  const marksChanged = () => {
    changed();
    currentHub()?.invalidate("connections.problems");
  };
  const vault = keyBackend.mode === "vault";
  if (!vault)
    readEnrollment({ dataDir: config.dataDir, notice: (message) => log.warn(message) });
  // Shared with the store: such a password gets no relay block (sftp-host-access.js).
  const missing = store.missingPasswords ?? new Map();
  const status = createVaultStatus({
    dataDir: config.dataDir,
    keyBackend,
    keyStore,
    enrollment: vault ? keyBackend.enrollment : null,
    onChange: changed,
    passwordsNeedingAttention: () => passwordAttention(store, missing),
    passwordRelay: () => Boolean(store.passwordBackend?.relay),
    sftpPasswordsInVault: () =>
      store.catalog
        ? (store.catalog.read().sftpHosts || []).filter(
            (row) => row && passwordInVault(store.passwordBackend, row),
          ).length
        : 0,
    // Each status probe also lets the password backend see a relay that came or went,
    // and then the token backend renew the refs the vault holds.
    relayProbe: vault
      ? () =>
          Promise.resolve()
            .then(() => store.passwordBackend?.probe?.())
            .catch(() => {})
            .then(() => tokenBackend.probe())
      : null,
  });
  // HTTP tokens follow the same enrollment (token-backend.js); the start's move and
  // reconciliation run later, once every token store is open (vault-token-wiring.js).
  const tokenBackend = createTokenBackend({ keyBackend, env });
  status.tokenBackend = tokenBackend;
  if (vault) keyBackend.onReachability = status.observe;
  if (vault) tokenBackend.onReachability = status.observe;
  // A password operation tells as much about the vault as a key operation.
  if (vault && store.passwordBackend)
    store.passwordBackend.onReachability = status.observe;
  // A relay that came or went changes where passwords are: the topic hears it.
  if (vault && store.passwordBackend)
    chainRelayChange(store.passwordBackend, marksChanged);
  await moveKeysToVault({ keyStore, backend: keyBackend, onChange: changed });
  if (vault && store.passwordBackend?.mode === "vault") {
    const move = () =>
      movePasswordsToVault({
        store,
        backend: store.passwordBackend,
        log,
        onChange: marksChanged,
        onMissing: (accessId, revision) => missing.set(accessId, revision),
      });
    await (barrier ? barrier.run(move) : move());
  } else if (store.catalog && store.passwordBackend?.mode === "file") {
    // Hosts a vault-mode backup brought back without a password ask for it.
    const settle = () =>
      drainPasswordRemovals({
        catalog: store.catalog,
        backend: store.passwordBackend,
        log,
        restoredOnly: true,
      });
    await (barrier ? barrier.run(settle) : settle());
  }
  changed();
  return status;
}
