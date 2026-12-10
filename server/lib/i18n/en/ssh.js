/** English product copy, addressed through the same semantic keys as the German catalog. */
export const ssh = Object.freeze({
  invalidBinding: "Invalid SSH assignment.",
  invalidStoredBinding: "Invalid stored SSH assignment.",
  accessNotBound: "This SSH access is not assigned to the session.",
  helperNeedsAgent:
    "This session has no SSH agent, so the SSH helper cannot sign in. The agent needs OpenSSH 8.9 or newer; Reload & resume the session after installing it.",
  loginSessionsUnsupported: "SSH access is not available for sign-in sessions.",
  invalidProjectReassignment: "Invalid SSH project reassignment.",
  projectCollision: "The target project already contains a matching key or host.",
  downloadRateLimited: "Too many private key downloads. Try again in a minute.",
  downloadFailed: "SSH key download failed.",
  keyInVault:
    "This key is kept in the key vault and cannot be downloaded. To turn all keys and passwords back into files, an administrator runs the command under “Export keys and passwords back to files” in the SSH settings.",
  managementRequired: "SSH catalog requires its management service.",
  keyNotFound: "SSH key not found.",
  signRefused: "This sign-in is not signed with the access's SSH key.",
  vaultUnreachable:
    "The key vault is not running. Start the service dev.agentpier.vault.",
  callAgentUnavailable:
    "The server could not open an SSH agent for this SSH connection. Please try again shortly.",
  vaultAccessDenied:
    "The key vault refused this installation's access key. Set up the key vault again.",
  vaultSocketUnusable:
    "The key vault's socket path cannot be used. Set up the key vault again.",
  keySaveFailed: "SSH key could not be saved.",
  invalidKeyPreparation: "Invalid SSH key preparation.",
  keyNameTaken: (name) =>
    `An SSH key named “${name}” already exists. Choose another name.`,
  keyInUse: "SSH key is still used by a host.",
  invalidIdentity: "Invalid SSH identity.",
  invalidAccessFields: "Invalid SSH access fields.",
  invalidEndpoint: "Invalid SSH host or port.",
  invalidUsername: "Invalid SSH username.",
  invalidPublicKey: "Invalid SSH public key.",
  keyPreparationFailed:
    "SSH key could not be prepared. Import an unencrypted private key or generate a new key.",
  migrationFailed:
    "Existing SSH keys could not be migrated. Check the local SSH data files.",
  accessNotFound: "SSH access not found.",
  chooseOneKey: "Choose either a saved SSH key or a private key.",
  keyInOtherProject: "SSH key belongs to another project.",
  accessSaveFailed: "SSH access could not be saved.",
  confirmChangedHostKey: "Confirm the SSH host key for the changed endpoint.",
  hostKeyScanFailed: "SSH host key scan failed.",
  connectionFailed:
    "SSH connection failed. Check the endpoint, installed public key and confirmed host key.",
  sftpTestFailed: "SFTP connection failed. Check the endpoint and the sign-in details.",
  sftpTestAuthFailed:
    "The SFTP server refused the sign-in. Check the user name and the password or the installed public key.",
  sftpTestHostKeyMismatch:
    "The SFTP server's host key does not match the confirmed host key.",
  sftpTestUnreachable:
    "The SFTP server could not be reached. Check the host name and the port.",
  sftpTestTimeout: "The SFTP server did not answer in time.",
  sftpTestBusy: "The SFTP connection was dropped before sign-in. Try again in a moment.",
  sftpTestNoFolder:
    "Signed in, but the allowed folder does not exist on the server or cannot be read.",
  catalogUnavailable: "SSH catalog is unavailable.",
  catalogCapacity: "SSH catalog capacity reached.",
  managementBusy: "SSH management is busy; retry with the same request ID.",
  requestInterrupted: "SSH request was interrupted.",
  projectUnavailable: "SSH project is unavailable.",
  projectChanged: "SSH project identity changed.",
  projectChangedReload:
    "The project of this session changed. Reload the session to keep using SSH.",
  projectDirectoryUnavailable: "SSH project directory is unavailable.",
  targetProjectRequired: "A target project is required.",
  sourceProjectUnavailable: "The source SSH project is unavailable.",
  unsupportedAccount: "Unsupported SSH tool account.",
  reservedMcpName: "Reserved SSH MCP name already configured.",
  discoveryFailed: "SSH discovery hooks could not be configured.",
  interactiveSessionsOnly:
    "SSH access can only be assigned to running interactive sessions.",
  unknownManagementAction: "Unknown SSH management action.",
  passwordRequired: "Password sign-in requires a password.",
  passwordNotAllowed: "This access does not use a password.",
  invalidPassword: "The password must be 1 to 1024 bytes long without line breaks.",
  passwordUnavailable:
    "The saved SFTP password is unavailable. Enter the password again in the SSH settings.",
  vaultPasswordMissing:
    "The SFTP password is not in the key vault. Enter the password again in the SSH settings.",
  passwordRebindRequired:
    "The password is kept in the key vault. Enter it again to change the host, port, username or host key.",
  vaultNoRelay:
    "The key vault serves no SFTP relay, so it cannot sign in with this password. The vault's log names the cause.",
  invalidRemoteRoot:
    "The allowed remote folder must be an absolute path without “..” or control characters.",
  hostTypeFixed: "A host's type cannot be changed.",
  sftpOnly: "This host is set up for SFTP only.",
  sshOnly: "This host is set up for SSH, not SFTP.",
  sftpRecordInvalid: "Invalid SFTP record.",
  sftpNotAssigned: "SFTP host is not assigned.",
  sftpRevoked: "SFTP assignment or capability revoked.",
  sftpClosing: "SSH transport is closing.",
  sftpSyncLocalPath: "sftp_sync down with deleteExtra needs an explicit localPath.",
  sftpInvalidArguments: "Invalid SFTP arguments.",
  sftpUnknownTool: "Unknown SFTP tool.",
  invalidAuth: "Choose password or key sign-in for SFTP.",
});
