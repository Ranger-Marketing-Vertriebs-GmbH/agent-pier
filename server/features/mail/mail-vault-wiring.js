// Builds the mail account store of a starting server (services.js): its passwords live
// in the key vault exactly when the SSH keys do (one enrollment), the vault status
// (ssh/vault-status.js, wireSshVault) hears whether the vault answers and counts the
// passwords it holds, and the start's move and reconciliation (MailAccountStore#ready)
// hold a lease of the mutation barrier, so no backup snapshot interleaves.
import path from "node:path";
import { SshPasswordStore } from "../ssh/ssh-password-store.js";
import { MailAccountStore, mailPasswordMessages } from "./mail-account-store.js";
import { createMailPasswordBackend } from "./mail-password-backend.js";

/** The mail account store, wired to the SSH vault status `sshVault`. */
export function createMailAccounts(
  config,
  audit,
  sshManagement,
  sshVault,
  { env = process.env, log = console } = {},
) {
  const passwordBackend = createMailPasswordBackend({
    keyBackend: sshManagement.store.keyBackend,
    passwords: new SshPasswordStore({
      root: path.join(path.resolve(config.dataDir), "mail"),
      messages: mailPasswordMessages,
    }),
    env,
  });
  if (passwordBackend.mode === "vault") passwordBackend.onReachability = sshVault.observe;
  const store = new MailAccountStore({
    dataDir: config.dataDir,
    audit,
    passwordBackend,
    log,
    barrier: sshManagement.barrier,
    onStorageChange: () => sshVault.changed(),
  });
  sshVault.setMailCounts(() => store.vaultCounts().inVault);
  return store;
}
