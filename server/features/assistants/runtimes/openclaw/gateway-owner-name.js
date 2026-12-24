import { gatewayError } from "./gateway-protocol.js";

// OpenClaw 2026.12.18 keeps a profile for the Gateway's owner and attaches it to
// every operator connection that authenticates by token, as AgentPier's does. While
// that profile has no display name, each such connection (and the Gateway's own
// startup) fills in the full name of the operating system account (`id -F` or the
// directory's RealName on macOS, the GECOS field on Linux), and every turn then
// tells the model who sent it: `"sender":{"id":"gateway-owner","name":"…"}`. The
// owner never gave AgentPier that name, and it would reach the agent's model
// provider. OpenClaw has no setting for the lookup or for the sender's name, but it
// keeps a display name the profile already has. So AgentPier owns that name: a fixed
// neutral word, the same one its own guidance uses for the person ("the owner"),
// never the account's name, the login or an email address.
export const GATEWAY_OWNER_NAME = "Owner";
const methods = ["users.self", "users.setDisplayName"];
const attempts = 3;

/**
 * Gives the connection's own profile AgentPier's name, unless it already has it.
 * `request(method, params)` asks on the connection that is being opened: the
 * Gateway refreshes that connection's sender with the write, so the next turn on it
 * already carries the new name. A Gateway that offers no profiles (`supports`) has no
 * name to correct. Any other outcome than the wanted name is an error (OWNER_NAME)
 * after a few attempts: the caller must not send turns on this connection.
 */
export async function claimGatewayOwnerName({ request, supports, retryMs = 250 }) {
  if (!methods.every((method) => supports(method))) return false;
  for (let attempt = 1; ; attempt++) {
    try {
      const { profile } = (await request("users.self", {})) || {};
      if (typeof profile?.id !== "string" || !profile.id) throw gatewayError();
      if (profile.displayName === GATEWAY_OWNER_NAME) return false;
      const written = await request("users.setDisplayName", {
        profileId: profile.id,
        displayName: GATEWAY_OWNER_NAME,
      });
      if (written?.profile?.displayName !== GATEWAY_OWNER_NAME) throw gatewayError();
      return true;
    } catch (error) {
      // A closed connection cannot answer a repeat; its connect fails as it did.
      if (attempt >= attempts || error?.code === "CLOSED")
        throw gatewayError("OWNER_NAME");
      await new Promise((resolve) => setTimeout(resolve, retryMs));
    }
  }
}
