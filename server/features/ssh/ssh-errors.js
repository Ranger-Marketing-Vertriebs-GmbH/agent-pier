import { serverMessages } from "../../lib/i18n/de.js";
import { problem } from "../../lib/storage.js";

export function sshProblem(code, message, status = 400) {
  return Object.assign(problem(message, status), { code });
}

export function publicSshError(error) {
  return {
    code: /^S(SH|FTP)_[A-Z_]+$/.test(error?.code || "")
      ? error.code
      : "SSH_OPERATION_FAILED",
    error: error?.status ? error.message : "SSH operation failed.",
    status: error?.status || 500,
  };
}

/** The vault holding this instance's keys does not answer (key-backend-vault.js). */
export const vaultUnreachable = () =>
  sshProblem("SSH_VAULT_UNREACHABLE", serverMessages.ssh.vaultUnreachable, 503);

/**
 * The vault refused this installation's access key (vault-client.js): a key it does not
 * know, or an enrollment without the key's digest.
 */
export const vaultAccessDenied = () =>
  sshProblem("SSH_VAULT_ACCESS_DENIED", serverMessages.ssh.vaultAccessDenied, 503);

/** The vault does not hold the host's key. */
export const keyNotInVault = () =>
  sshProblem("SSH_KEY_NOT_FOUND", serverMessages.ssh.keyNotFound, 409);

/** The vault holds no password for the access revision its relay was asked for. */
export const passwordNotInVault = () =>
  sshProblem("SSH_PASSWORD_NOT_IN_VAULT", serverMessages.ssh.vaultPasswordMissing, 409);

/**
 * The vault holds the access's password but serves no SFTP relay to sign in with it
 * (protocol 1, or a relay it could not set up; its log names the cause).
 */
export const vaultNoRelay = () =>
  sshProblem("SSH_VAULT_NO_RELAY", serverMessages.ssh.vaultNoRelay, 503);

/**
 * Whether `error` is a key backend problem that a connection test or SFTP failure
 * mapping passes on unchanged: it names the vault, not the host.
 */
export const isKeyBackendProblem = (error) =>
  Number.isInteger(error?.status) &&
  (error.code === "SSH_VAULT_UNREACHABLE" ||
    error.code === "SSH_VAULT_ACCESS_DENIED" ||
    error.code === "SSH_KEY_NOT_FOUND" ||
    error.code === "SSH_PASSWORD_NOT_IN_VAULT" ||
    error.code === "SSH_VAULT_NO_RELAY");
