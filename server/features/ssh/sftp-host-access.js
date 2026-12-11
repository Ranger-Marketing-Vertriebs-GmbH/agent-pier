import { serverMessages } from "../../lib/i18n/de.js";
import fs from "node:fs";
import { randomUUID, createHash } from "node:crypto";
import { problem, nameValue } from "../../lib/storage.js";
import { endpoint, publicKeyValue, fingerprint } from "./ssh-keys.js";
import { passwordValue } from "./ssh-password-store.js";
import { hostTypes, sftpAuths, remoteRootValue } from "./sftp-host-fields.js";
import { isKeyBackendProblem, keyNotInVault, sshProblem } from "./ssh-errors.js";
import { openSftp } from "../sftp/sftp-client.js";
import { isSftpProblem, sftpProblem } from "../sftp/sftp-errors.js";
import { testFailureMessage, withTestOutcome } from "./ssh-test-results.js";
import { relayLogin } from "./vault-relay-wire.js";
import { publicKeyBlob } from "./ssh-agent-keys.js";

// SFTP rules of SshAccessStore; each function takes the store it works on.
// SSH rows keep their original digest; SFTP rows also pin auth, root and credential.
export function connectionRevision(row) {
  const { host, port, username, keyId, hostKey } = row;
  const fields = [host, port, username, keyId, hostKey];
  if (row.type === "sftp")
    fields.push(row.type, row.auth, row.remoteRoot, row.credentialRevision);
  else {
    // Appended only when on, so hosts without these switches keep their digest.
    if (row.legacyAlgorithms === true) fields.push("legacy-algorithms:ssh-rsa");
    if (row.interactiveShell === true) fields.push("interactive-shell");
  }
  return createHash("sha256").update(JSON.stringify(fields)).digest("hex");
}
export const isSftp = (row) => row?.type === "sftp";

const bindingFields = ["host", "port", "username", "hostKey"];

/** Whether `next` signs in elsewhere than `stored`: the binding a vault record keeps. */
const bindingChanged = (stored, next) =>
  bindingFields.some((field) => stored[field] !== next[field]);

/** What the vault binds a password revision of `row` to (password-backend.js). */
export const passwordBinding = (row, revision) => ({
  accessId: row.id,
  revision,
  ...Object.fromEntries(bindingFields.map((field) => [field, row[field]])),
});

/**
 * Whether the password of SFTP `row` is in the vault (not a file): then a binding
 * change needs it again. Projected read-only as `passwordInVault` for the form.
 */
export const passwordInVault = (backend, row) =>
  row.auth === "password" &&
  Boolean(row.credentialRevision) &&
  backend?.mode === "vault" &&
  backend.location(row.id, row.credentialRevision) === "vault";

/**
 * Whether the current password of `row` should be in the vault and is not: still a
 * file after the move, or found nowhere (`missing`: access id -> revision, from the
 * drain). Counted by the vault status and marked on the access, by this one rule.
 */
export const passwordNeedsAttention = (backend, missing, row) =>
  isSftp(row) &&
  row.auth === "password" &&
  Boolean(row.credentialRevision) &&
  backend?.mode === "vault" &&
  Boolean(backend.relay) &&
  (missing?.get(row.id) === row.credentialRevision ||
    backend.location(row.id, row.credentialRevision) === "file");

/** The projection's read-only password fields of an access row of `store`. */
export const passwordState = ({ passwordBackend: backend, missingPasswords }, row) => ({
  hasPassword: isSftp(row) && row.auth === "password" && Boolean(row.credentialRevision),
  ...(isSftp(row) && passwordInVault(backend, row) && { passwordInVault: true }),
  ...(passwordNeedsAttention(backend, missingPasswords, row) && {
    passwordNeedsAttention: true,
  }),
  // Found neither as a file nor in the vault: the list gives it no storage mark.
  ...(isSftp(row) &&
    row.auth === "password" &&
    Boolean(row.credentialRevision) &&
    missingPasswords?.get(row.id) === row.credentialRevision && {
      passwordMissing: true,
    }),
});

// The vault keeps a password with its binding and never hands it back, so a binding
// change needs the password again.
const rebindRequired = () =>
  sshProblem(
    "SSH_PASSWORD_REBIND_REQUIRED",
    serverMessages.ssh.passwordRebindRequired,
    409,
  );

/** Validated SFTP fields of a create request, or null for an SSH host. */
export function sftpFields(store, input) {
  const type = input.type ?? "ssh";
  if (!hostTypes.includes(type)) throw problem(serverMessages.ssh.invalidAccessFields);
  if (type === "ssh") {
    if (input.password !== undefined)
      throw problem(serverMessages.ssh.passwordNotAllowed);
    if (input.remoteRoot !== undefined)
      throw problem(serverMessages.ssh.invalidAccessFields);
    if (input.auth !== undefined && input.auth !== "key")
      throw problem(serverMessages.ssh.invalidAuth);
    return null;
  }
  // The built-in SFTP client already accepts ssh-rsa and needs no console.
  if (input.legacyAlgorithms !== undefined || input.interactiveShell !== undefined)
    throw problem(serverMessages.ssh.invalidAccessFields);
  if (!store.catalog) throw problem(serverMessages.ssh.managementRequired, 503);
  if (!sftpAuths.includes(input.auth)) throw problem(serverMessages.ssh.invalidAuth);
  const remoteRoot = remoteRootValue(input.remoteRoot);
  if (input.auth === "key") {
    if (input.password !== undefined)
      throw problem(serverMessages.ssh.passwordNotAllowed);
    return { auth: "key", remoteRoot };
  }
  if (input.keyId !== undefined || input.privateKey !== undefined)
    throw problem(serverMessages.ssh.invalidAuth);
  if (input.password === undefined || input.password === "")
    throw problem(serverMessages.ssh.passwordRequired);
  return { auth: "password", remoteRoot, password: passwordValue(input.password) };
}

export async function updateSftp(store, id, input, previous) {
  if (input.legacyAlgorithms !== undefined || input.interactiveShell !== undefined)
    throw problem(serverMessages.ssh.invalidAccessFields);
  const stored = store.row(id);
  const auth = input.auth ?? stored.auth;
  if (!sftpAuths.includes(auth)) throw problem(serverMessages.ssh.invalidAuth);
  let keyId = null;
  if (auth === "key") {
    if (input.password !== undefined)
      throw problem(serverMessages.ssh.passwordNotAllowed);
    keyId = input.keyId === undefined ? stored.keyId : input.keyId;
    if (!keyId) throw problem(serverMessages.ssh.invalidAuth);
    if (store.keyStore.get(keyId).projectId !== previous.projectId)
      throw problem(serverMessages.ssh.keyInOtherProject, 409);
  } else if (input.keyId !== undefined) throw problem(serverMessages.ssh.invalidAuth);
  const password =
    auth === "password" && input.password !== undefined
      ? passwordValue(input.password)
      : undefined;
  if (auth === "password" && stored.auth !== "password" && password === undefined)
    throw problem(serverMessages.ssh.passwordRequired);
  const target = endpoint({ ...previous, ...input });
  if (!target.username) throw problem(serverMessages.ssh.invalidUsername);
  if (
    (target.host !== previous.host || target.port !== previous.port) &&
    input.hostKey === undefined
  )
    throw problem(serverMessages.ssh.confirmChangedHostKey);
  const hostKey = publicKeyValue(input.hostKey ?? previous.hostKey);
  const access = {
    ...stored,
    ...target,
    name: input.name === undefined ? stored.name : nameValue(input.name),
    keyId,
    auth,
    remoteRoot:
      input.remoteRoot === undefined
        ? stored.remoteRoot
        : remoteRootValue(input.remoteRoot),
    hostKey,
    hostFingerprint: await fingerprint(hostKey, store.root, store.run),
    updatedAt: new Date().toISOString(),
    credentialRevision:
      password !== undefined || auth !== stored.auth
        ? randomUUID()
        : stored.credentialRevision,
  };
  const backend = store.passwordBackend;
  // A password in a file (no relay, or not moved yet) carries no binding. The stored
  // host key is compared in the form it is saved in now.
  if (
    auth === "password" &&
    password === undefined &&
    bindingChanged({ ...stored, hostKey: publicKeyValue(stored.hostKey) }, access) &&
    passwordInVault(backend, stored)
  )
    throw rebindRequired();
  // A concurrent deletion must not resurrect a deleted access.
  store.get(id);
  if (keyId) store.keyStore.get(keyId);
  if (password !== undefined) {
    const revision = access.credentialRevision;
    let location = null;
    // The host's stored password stays committed: drop the new revision and marker.
    store.catalog.afterRollback(async () => {
      try {
        if (backend.mode === "vault" && location !== "file")
          await store.removeOrQueue(id, { revision });
        else fs.rmSync(store.passwords.file(id, revision), { force: true });
      } finally {
        store.passwords.settle(id);
      }
    });
    try {
      location = await backend.put(passwordBinding(access, revision), password);
    } catch (error) {
      // A fresh revision is never a rebind: the vault refused a limit or a value.
      if (error?.code === "SSH_VAULT_REFUSED")
        throw problem(serverMessages.ssh.accessSaveFailed);
      throw error;
    }
    store.catalog.afterCommit(() => backend.settle(id));
  }
  if (access.credentialRevision !== stored.credentialRevision) {
    if (backend.mode === "vault") store.removePasswordsAfterCommit(id);
    else
      store.catalog.afterCommit(() =>
        store.passwords.removeOthers(id, access.credentialRevision),
      );
  }
  store.save(store.raw().map((item) => (item.id === id ? access : item)));
  return store.project(access);
}

/**
 * The relay login of every password SFTP access without an allowed remote folder whose
 * current password is in the vault, while the vault has a relay (as the last probe saw
 * it): plain sftp and scp in sessions reach those through it (ssh-session-config.js).
 */
export function relayLogins(store) {
  const backend = store.passwordBackend;
  const logins = new Map();
  if (backend?.mode !== "vault" || !backend.relay) return logins;
  for (const row of store.raw()) {
    const revision = row.credentialRevision;
    if (!isSftp(row) || row.auth !== "password" || row.remoteRoot || !revision) continue;
    // Found neither as a file nor in the vault (vault-status.js): the tools say so.
    if (store.missingPasswords?.get(row.id) === revision) continue;
    try {
      if (backend.location(row.id, revision) === "vault")
        logins.set(row.id, relayLogin(row.id, revision));
    } catch {
      // A malformed id or revision never gets a login.
    }
  }
  return logins;
}

/**
 * Runs `store.beforePasswordDrain` (session configs take the new relay login) before a
 * drain removes old password records; a hook that throws, rejects or takes longer than
 * `store.beforePasswordDrainMs` never keeps the removal from going ahead (one log line
 * for the last).
 */
export async function beforeDrain(store) {
  const late = Symbol("late");
  let timer;
  const bound = new Promise((resolve) => {
    timer = setTimeout(() => resolve(late), store.beforePasswordDrainMs);
  });
  const done = Promise.resolve()
    .then(() => store.beforePasswordDrain?.())
    .catch(() => {});
  const outcome = await Promise.race([done, bound]);
  clearTimeout(timer);
  if (outcome === late)
    store.log.warn(
      "Session SSH configs were not refreshed in time; old SFTP passwords go anyway.",
    );
}

/**
 * SFTP credentials for the server itself; a session's `sftp_*` tools get only the
 * server's `sftp_connection` answer made from them (ssh-management-session.js). Never
 * returned to a browser or an agent.
 * A key sign-in carries `agent: { publicKey, sign, probe }` in both modes: `sign(data,
 * flags)` signs through the key backend with exactly that key (sftp-key-agent.js), and
 * `probe` checks that the key backend answers and holds that key. A password sign-in
 * carries the password while it is in a file, and once it is in the vault
 * `relay: { login, info }` instead: the vault's SFTP relay signs in for it
 * (sftp-client.js), `info()` asks the vault for the relay's `{ socket, hostKey }` (null
 * without a relay), with the relay's first line `preamble` (the login and the access
 * key) once the vault requires the key. `info()` probes the vault each time, so a
 * refused connection's next one goes with what the vault answers then;
 * `refusesAccess()` whether the vault refuses this installation's access key, and
 * `checkAccess()` asks the vault once with the key so that it says so now.
 */
export function sftpConnection(store, id) {
  store.get(id);
  const row = store.row(id);
  if (!isSftp(row))
    throw sshProblem("SSH_HOST_TYPE", serverMessages.ssh.accessNotFound, 404);
  const { host, port, username } = endpoint(row);
  const connection = {
    revision: connectionRevision(row),
    host,
    port,
    username,
    hostKey: row.hostKey,
    remoteRoot: row.remoteRoot ?? null,
  };
  if (row.auth === "password") {
    const backend = store.passwordBackend;
    const revision = row.credentialRevision;
    // No fallback to a file: a password in the vault is reached only through its relay.
    if (
      backend.mode === "vault" &&
      revision &&
      backend.location(id, revision) === "vault"
    )
      connection.relay = {
        login: relayLogin(id, revision),
        info: async () => {
          const { relay } = await backend.probe();
          const preamble = relay
            ? backend.relayPreamble?.(relayLogin(id, revision))
            : null;
          return preamble ? { ...relay, preamble } : relay;
        },
        refusesAccess: () => backend.refusesAccess?.() === true,
        checkAccess: () => backend.checkAccess?.(),
      };
    else connection.password = store.passwords.read(id, revision);
  } else {
    if (store.project(row).keyMissing) throw problem(serverMessages.ssh.keyNotFound, 409);
    const { publicKey } = store.keyStore.get(row.keyId);
    const keyBlob = publicKeyBlob(publicKey);
    // The key backend signs in both modes; the private key never reaches this caller.
    // SFTP hosts have no Legacy switch: SHA-1 when the server asks for it, as always.
    connection.agent = {
      publicKey,
      sign: (data, flags) =>
        store.keyBackend.sign({ id: row.keyId, publicKey }, data, flags, {
          allowSha1: true,
          keyBlob,
        }),
      // A key the backend does not hold fails before the host is asked.
      probe: async () => {
        const version = await store.keyBackend.probe();
        if (!(await store.keyBackend.has({ id: row.keyId, publicKey })))
          throw keyNotInVault();
        return version;
      },
    };
  }
  return connection;
}

export async function testSftp(store, id) {
  const connection = sftpConnection(store, id);
  let session;
  try {
    session = await openSftp(connection);
    const root = await session.realpath(connection.remoteRoot ?? ".");
    // Some servers resolve missing paths; the allowed folder must exist.
    if ((await session.lstat(root))?.type !== "dir") throw sftpProblem("SFTP_NOT_FOUND");
    return { ok: true };
  } catch (error) {
    // The vault's problems name the vault, not the host: passed on, unrecorded.
    if (isKeyBackendProblem(error)) throw error;
    // The SFTP client's stable problem code names the cause, never a host or secret;
    // the answer and the stored result carry its message (AGENTPIER-529).
    const code = isSftpProblem(error) ? error.code : "SFTP_FAILED";
    throw withTestOutcome(problem(testFailureMessage(code), 502), {
      code,
      hostKeyMismatch: code === "SFTP_HOST_KEY_MISMATCH",
      detail: code,
    });
  } finally {
    session?.close();
  }
}
