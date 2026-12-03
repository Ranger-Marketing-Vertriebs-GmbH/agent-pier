// The seam between AgentPier and where its managed SSH private keys live. Today the
// only backend keeps them as files (key-backend-file.js); a later one will hand them to
// the vault daemon. Callers use this interface and never read a key themselves.
//
// backend.mode                       "file" | "vault"
// backend.agentSocket                string | null: an SSH agent serving this instance's keys
// await backend.generate()           { publicKey }; the file backend throws (the key store
//                                    creates its own files)
// await backend.import(keyText)      { publicKey }; the file backend throws
// await backend.sign(key, data, flags, { allowSha1, keyBlob })
//                                    Buffer, as signUserauth (ssh-agent-keys.js)
// await backend.remove(key)          void; the file backend does nothing (the key store
//                                    deletes its own files)
// await backend.has(key)             boolean
//
// `key` is `{ id, publicKey? }`, a catalog key row; `id` is enough for the file backend.
import { createFileKeyBackend } from "./key-backend-file.js";

export function createKeyBackend({ dataDir }) {
  return createFileKeyBackend({ dataDir });
}
