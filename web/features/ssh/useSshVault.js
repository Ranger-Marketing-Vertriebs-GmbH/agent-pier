import useLiveTopic from "../../lib/live/useLiveTopic.js";

/**
 * The SSH key vault's state from the live `ssh.vault` topic (GET /api/ssh-vault while
 * the channel falls back): `{ mode, reachable, updateNeeded, passwordlessSudo,
 * setupCommand, setupAndRestartCommand, exportCommand, keysNeedingAttention,
 * keysInVault, passwordsNeedingAttention, passwordsInVault, sftpPasswordsInVault, …,
 * vaultProtocol, accessKeyUnknown, accessKeyRefused, accessKeyUnusable }` (all fields:
 * vault-status.js), or null while it is unknown (loading, or no read has succeeded).
 * `vaultMode` also decides whether the lists show storage marks (storage-marks.js). Nothing is guessed from an unknown value: no notice shows and the key
 * card stays as in file mode. After a later read error the last loaded value stays on
 * screen (the topic reader keeps it).
 */
export default function useSshVault() {
  const { data } = useLiveTopic("ssh.vault");
  const value = data && typeof data.mode === "string" ? data : null;
  return { value, vaultMode: value?.mode === "vault" };
}
