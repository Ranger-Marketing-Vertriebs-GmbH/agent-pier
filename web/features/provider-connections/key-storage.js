import { serviceKeyStorageLine } from "./service-key-storage.js";

/**
 * Where the key of a provider connection or a catalog-provider account is kept, as one
 * sentence of `messages` (providerCopy.keyStorage), or null for no line: file mode,
 * accounts whose key is the CLI vendor's own, and records without the field. `kind`
 * ("connection" | "account") names what the owner edits to enter a missing key again.
 */
export function keyStorageLine(record, kind, messages) {
  return serviceKeyStorageLine(record?.keyStorage, record?.keyFileReason, {
    vault: messages.vault,
    file: messages.file,
    missing: kind === "account" ? messages.missingAccount : messages.missingConnection,
  });
}
