import { personalEligible, personalShell } from "../assistants/native-capabilities.js";
import { isUserAgent } from "../users/user-access.js";

// The agents' own Telegram bots in AgentPier's terms, runtime-neutral: which agents
// may own a bot for other people and what a start reads from the bot store and the
// speech connection. The OpenClaw adapter compiles them into channel accounts and
// bindings (runtimes/openclaw/openclaw-config/telegram-senders.js).

/**
 * Agents that may own a bot for other people: personal, not archived, not a
 * restricted user's agent, without shell, stdio MCP servers or SSH grants. A sender
 * must never reach host commands or a user's agent, whatever the store says.
 */
export function telegramEligible(profile, stdio = new Set(), ssh = new Set()) {
  return (
    !!profile?.runtimeAgentId &&
    personalEligible(profile) &&
    !isUserAgent(profile) &&
    personalShell(profile) === "off" &&
    // A stdio MCP server runs host commands as well; remote servers stay allowed.
    !stdio.has(profile.id) &&
    // So does agentpier_ssh on the hosts the owner granted (assistant-access.js).
    !ssh.has(profile.id)
  );
}

/**
 * Whether an agent's own bot runs: it has a token, the agent may own one
 * (telegramEligible) and somebody is allowed. A runtime compiles the bot exactly then
 * (runtimes/hermes/hermes-config/telegram.js botActive), and the agent's service
 * grants follow the same decision (telegram-senders-own.js ownBotRead).
 */
export const ownBotRuns = (bot, eligible) =>
  !!bot?.token && !!eligible && bot.people?.length > 0;

/**
 * Assistant ids bound to a stdio MCP server, from readMcpInputs' `servers` and
 * `bindings`. Such an agent never owns a bot for other people.
 */
export function stdioAgents({ servers = [], bindings = {} } = {}) {
  const stdio = new Set(servers.filter((s) => s?.transport === "stdio").map((s) => s.id));
  return new Set(
    Object.entries(bindings)
      .filter(([, ids]) => (ids || []).some((id) => stdio.has(id)))
      .map(([assistantId]) => assistantId),
  );
}

export { serviceDoor } from "../assistants/service-access.js";

/**
 * Reads what a Gateway start compiles. Never throws: an unreadable store compiles no
 * bot, an unreadable speech key compiles text only.
 * - `accounts`: `[{ assistantId, botId, token, tokenRevision, people: [userId] }]`.
 * - `speech`: `{ apiKey, keyRevision, model, language }`, or null without a key.
 * Revisions tell a changed token or key; nothing is ever derived from the values.
 * - `apiRoot`, `deepgram`: test seams; production compiles neither.
 * - `door`: the holder's service door (`{ token, url(service) }`, ServiceAccess.door),
 *   or null. A token or key the key vault holds becomes its door values; without a
 *   door such a bot keeps no token (not compiled) and speech is null.
 */
export function readTelegramInputs(store, speech, { apiRoot, deepgram, door } = {}) {
  const inputs = { accounts: [], speech: null, unreadable: false };
  if (apiRoot) inputs.apiRoot = apiRoot;
  if (deepgram) inputs.deepgram = deepgram;
  try {
    inputs.accounts = (store?.compiled() || []).map((account) =>
      doorAccount(account, door),
    );
  } catch {
    inputs.unreadable = true;
  }
  if (!inputs.accounts.length) return inputs;
  try {
    const lease = speech?.acquire();
    if (lease) {
      lease.release();
      inputs.speech = speechInput(lease, door);
    }
  } catch {
    // No key: voice notes stay untranscribed.
  }
  return inputs;
}

// A bot in the vault calls Telegram through the door: its own id with the holder's
// token, at the door's Telegram route. A bot whose token is a file stays as it is.
function doorAccount(account, door) {
  if (!account.vault || !door) return account;
  return {
    ...account,
    token: `${account.botId}:${door.token}`,
    apiRoot: door.url("telegram"),
  };
}

// A Deepgram key in the vault (a lease with `vaultRef`) is the holder's token at the
// door's Deepgram route; without a door voice notes stay untranscribed.
function speechInput(lease, door) {
  const { keyRevision, model, language } = lease;
  if (typeof lease.vaultRef !== "string")
    return { apiKey: lease.apiKey, keyRevision, model, language };
  if (!door) return null;
  const baseUrl = `${door.url("deepgram")}/v1`;
  return { apiKey: door.token, baseUrl, vault: true, keyRevision, model, language };
}
