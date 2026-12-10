// Vault-mode identity preparation for the key store. Kept apart from ssh-keys.js, which
// the installer loads before dependencies exist: this module needs ssh2 (through
// ssh-agent-keys.js) and only the key store's vault path uses it.
import { serverMessages } from "../../lib/i18n/de.js";
import path from "node:path";
import { problem, writePrivateText } from "../../lib/storage.js";
import { privateKeyPublicLine } from "./ssh-agent-keys.js";
import { vaultAccessDenied, vaultUnreachable } from "./ssh-errors.js";
import { fingerprint, privateKeyText, publicKeyValue, runOpenSsh } from "./ssh-keys.js";

// A vault call during preparation: an unreachable vault and one that refuses the access
// key keep their own problems, any other
// failure (a refused, e.g. encrypted, key) is an unusable key as in file mode.
async function vaultStep(call) {
  try {
    return await call();
  } catch (error) {
    if (error?.code === "SSH_VAULT_UNREACHABLE") throw vaultUnreachable();
    if (error?.code === "SSH_VAULT_ACCESS_DENIED") throw vaultAccessDenied();
    throw problem(serverMessages.ssh.keyPreparationFailed);
  }
}

/**
 * Vault mode: the private key is generated in or imported into the vault and never
 * written to disk; only `identity.pub` goes to `directory`. `added` says whether this
 * call put the key into the vault: one the vault already held must outlive an
 * abandoned preparation.
 */
export async function prepareVaultIdentity(
  directory,
  privateKey,
  backend,
  run = runOpenSsh,
) {
  let text, expected;
  if (privateKey !== undefined) {
    try {
      text = privateKeyText(privateKey);
      expected = privateKeyPublicLine(text);
    } catch {
      throw problem(serverMessages.ssh.keyPreparationFailed);
    }
  }
  const had =
    expected !== undefined &&
    (await vaultStep(() => backend.has({ publicKey: expected })));
  const { publicKey: line } = await vaultStep(() =>
    text === undefined ? backend.generate() : backend.import(text),
  );
  try {
    const publicKey = publicKeyValue(line);
    if (expected !== undefined && publicKey !== expected) throw new Error();
    // `ssh -i` reads this file: it must survive a power cut.
    writePrivateText(path.join(directory, "identity.pub"), `${publicKey}\n`, 0o600, {
      durable: true,
    });
    return {
      publicKey,
      fingerprint: await fingerprint(publicKey, directory, run),
      added: !had,
    };
  } catch {
    if (!had) await backend.remove({ publicKey: line }).catch(() => {});
    throw problem(serverMessages.ssh.keyPreparationFailed);
  }
}
