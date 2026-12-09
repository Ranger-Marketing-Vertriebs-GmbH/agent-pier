// The agents' service keys (Telegram bot tokens, the Deepgram key, the Brave key) and
// the key vault, wired from the services at the server start's token step
// (vault-token-wiring.js), after the provider keys (model-vault-wiring.js): in vault
// mode with a GitHub broker, ServiceAccess opens the broker's service door, whose
// lookup is ServiceKeys over the live stores, and hands out its door values
// (`services.serviceAccess`, and `services.providerConnections.serviceAccess`, which
// the agent feature's readers ask through AssistantModels and WebSearchSettings).
// The three stores' adapters and their move are the generic ones (tokenAdapters).
import { ServiceAccess } from "../features/assistants/service-access.js";
import { ServiceKeys } from "../features/assistants/service-keys.js";

/**
 * Sets `services.serviceAccess` and `services.providerConnections.serviceAccess` in
 * vault mode with a broker; answers `{ access }`, `access` null otherwise. Never throws.
 */
export function wireServiceVault(
  services,
  { log = console, broker = null, accessTokens = null, forwarderSocket = null } = {},
) {
  const tokens = services?.sshVault?.tokenBackend;
  if (tokens?.mode !== "vault" || !broker || !accessTokens || !forwarderSocket)
    return { access: null };
  try {
    const keys = new ServiceKeys({
      tokens,
      bots: () => services.assistantChannels?.nativeBots ?? null,
      speech: () => services.assistantSpeech ?? null,
      webSearch: () => services.assistantWebSearch ?? null,
    });
    const access = new ServiceAccess({
      broker,
      keys,
      accessTokens,
      forwarderSocket,
      log,
    });
    services.serviceAccess = access;
    if (services.providerConnections) services.providerConnections.serviceAccess = access;
    return { access };
  } catch (error) {
    log.warn(`The service door could not be set up (${error?.code || "error"}).`);
    return { access: null };
  }
}
