// The seam between AgentPier and where its managed SSH private keys live. Today the
// only backend keeps them as files (key-backend-file.js); a later one will hand them to
// the vault daemon. Callers use this interface and never read a key themselves.
//
// backend.mode                       "file" | "vault"
// backend.agentSocket                string | null: an SSH agent serving this instance's keys
// backend.enrollment                 the vault backend only: the enrollment entry it was
//                                    built from (vault-enrollment.js)
// backend.access                     the vault backend only: the instance's VaultAccess
//                                    (vault-access.js)
// await backend.generate()           { publicKey }; the file backend throws (the key store
//                                    creates its own files)
// await backend.import(keyText)      { publicKey }; the file backend throws
// await backend.sign(key, data, flags, { allowSha1, keyBlob })
//                                    Buffer, as signUserauth (ssh-agent-keys.js)
// await backend.remove(key)          void; the file backend does nothing (the key store
//                                    deletes its own files)
// await backend.has(key)             boolean
// await backend.probe()              the vault's protocol version (the file backend: void);
//                                    throws SSH_VAULT_UNREACHABLE when the vault
//                                    does not answer; the file backend always passes
//
// `key` is `{ id, publicKey? }`, a catalog key row; `id` is enough for the file backend.
import { createFileKeyBackend } from "./key-backend-file.js";
import { createVaultBackend } from "./key-backend-vault.js";
import { vaultAccessFor } from "./vault-access.js";
import { readEnrollment } from "./vault-enrollment.js";

// An enrolled instance always gets the vault backend, even when the vault is down: the
// socket is never probed here, so signing fails visibly instead of falling back to files.
// `enrollment` is for tests; otherwise the enrollment file decides.
export function createKeyBackend({
  dataDir,
  log = console,
  onReachability = null,
  enrollment = readEnrollment({ dataDir, warn: (message) => log.warn(message) }),
}) {
  if (enrollment) {
    const access = vaultAccessFor(enrollment.socket, { dataDir, log });
    return Object.assign(
      createVaultBackend({ socket: enrollment.socket, onReachability, access }),
      { enrollment, access },
    );
  }
  return createFileKeyBackend({ dataDir });
}
