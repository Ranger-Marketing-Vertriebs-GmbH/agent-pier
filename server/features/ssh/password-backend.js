// The seam between AgentPier and where its SFTP passwords live, beside the key backend
// (key-backend.js). The file backend keeps one 0600 file per access revision
// (ssh-password-store.js); the vault backend (password-backend-vault.js) hands them to
// the vault daemon, which signs in through its SFTP relay and never returns one.
//
// backend.mode                       "file" | "vault"
// backend.relay                      { socket, hostKey } | null: the vault's SFTP relay
//                                    as the last probe saw it; always null for files
// backend.onReachability             (reachable) => void | null; the vault backend
//                                    reports each operation's outcome to it
// backend.onRelayChange              (relay) => void | null; the vault backend calls it
//                                    when a probe sees another relay than the last one
// await backend.probe()              { version, relay, passwords }; the file backend
//                                    answers { version: 0, relay: null, passwords: null }
// await backend.put(binding, password)
//                                    "file" | "vault": where the password went; binding
//                                    is { accessId, revision, host, port, username,
//                                    hostKey }
// await backend.remove(accessId, { revision?, keepRevision? })
//                                    one revision, all but one, or all
// await backend.has(accessId, revision)
//                                    boolean
// backend.location(accessId, revision)
//                                    "file" when the password file exists, else "vault"
//                                    (always "file" for the file backend)
// await backend.list(accessId)      [{ revision, host, port, username, hostKey }]: the
//                                    vault's records of the access; the vault only
// backend.settle(accessId)           marks a committed write (SshPasswordStore.settle)
// backend.read(accessId, revision)   the password; the file backend only
//
// The vault backend has no `read`, and no error or log carries a password.
import path from "node:path";
import {
  createVaultPasswordBackend,
  hasPasswordFile,
  removePasswordFiles,
} from "./password-backend-vault.js";
import { SshPasswordStore } from "./ssh-password-store.js";

export function createFilePasswordBackend({ passwords }) {
  return {
    mode: "file",
    relay: null,
    onReachability: null,
    onRelayChange: null,
    async probe() {
      return { version: 0, relay: null, passwords: null };
    },
    async put(binding, password) {
      passwords.write(binding.accessId, binding.revision, password);
      return "file";
    },
    async remove(accessId, options = {}) {
      removePasswordFiles(passwords, accessId, options);
    },
    async has(accessId, revision) {
      return hasPasswordFile(passwords, accessId, revision);
    },
    location() {
      return "file";
    },
    settle(accessId) {
      passwords.settle(accessId);
    },
    read(accessId, revision) {
      return passwords.read(accessId, revision);
    },
  };
}

// The vault backend exactly when the key backend is the vault's: one enrollment decides
// both, and an enrolled instance never falls back to files when the vault is down.
export function createPasswordBackend({
  dataDir,
  keyBackend,
  passwords = new SshPasswordStore({ root: path.join(dataDir, "ssh") }),
}) {
  if (keyBackend?.mode === "vault")
    return createVaultPasswordBackend({ socket: keyBackend.agentSocket, passwords });
  return createFilePasswordBackend({ passwords });
}

/** Adds `listener` to the password backend's relay-change hook, keeping the one set. */
export function chainRelayChange(backend, listener) {
  const previous = backend.onRelayChange;
  backend.onRelayChange = (relay) => {
    try {
      previous?.(relay);
    } finally {
      listener(relay);
    }
  };
}
