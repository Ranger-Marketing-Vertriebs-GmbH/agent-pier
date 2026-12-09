import { mcpOAuthCopy as copy } from "../../lib/i18n/messages/mcp-oauth.js";
import { serviceKeyStorageLine } from "../provider-connections/service-key-storage.js";

/** Whether the server's OAuth login is kept in the key vault. */
export const oauthInVault = (server) => server?.oauthStorage === "vault";

/**
 * The sentence for where an OAuth login is kept, or null for none (no login, or a
 * storage this app does not know). A login that is no longer in the vault names why
 * the vault cannot be reached, when the server says so.
 */
export function oauthStorageLine(server) {
  return serviceKeyStorageLine(server?.oauthStorage, server?.oauthFileReason, {
    vault: copy.storage.vault,
    file: copy.storage.file,
    missing: copy.storage.missing(server?.oauthFileReason),
  });
}
