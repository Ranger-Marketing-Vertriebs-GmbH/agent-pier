import { ownBotRuns, readTelegramInputs, telegramEligible } from "./telegram-inputs.js";
import { telegramService, DEEPGRAM_SERVICE } from "../assistants/service-access.js";
import { ownProcess } from "../assistants/runtimes/runtime-for.js";
import { agentHolder } from "../providers/model-access.js";

// Agents' own Telegram bots on a runtime that runs each agent in a process set of its
// own (Hermes, ADR 0006 decision 4): the bot runs on the runtime's own Telegram
// adapter inside that agent's set (runtimes/hermes/hermes-config/telegram.js), not
// in the shared OpenClaw Gateway. AgentPier keeps the token, the allowed people and
// the speech key as for OpenClaw (native-telegram-store.js); the agent's apply
// compiles them into its home (assistant-config.js applyOwnProcess `channelBot`), and
// a changed home restarts only that agent's set, so no Gateway restart is asked for.
// Other people's conversations stay in the runtime's own sessions, as on OpenClaw:
// they belong to no AgentPier chat.

/**
 * What the agent's apply compiles for its own bot (desiredAgent `channelBot`):
 * `{ token, people, tokenRevision, speech, apiRoot?, deepgram? }`, null without a bot,
 * undefined while the store cannot be read (the home keeps what it has). A token or
 * Deepgram key the key vault holds reads as the agent's own door values (holder
 * `model:agent:<id>`). The read then sets the agent's "bot" grants to what its home
 * compiles: `t-<botId>` while its bot runs through the door (ownBotRuns), `deepgram`
 * while that bot's speech goes through it; none while the agent's stdio or SSH facts
 * cannot be read.
 */
export function ownBotRead(senders, profile) {
  const access = senders.assistants?.models?.serviceAccess ?? null;
  const holder = agentHolder(profile.id);
  const inputs = readTelegramInputs(senders.store, senders.speech, {
    apiRoot: senders.apiRoot,
    deepgram: senders.deepgram,
    door: doorOf(access, holder),
  });
  if (inputs.unreadable) return undefined;
  const account = inputs.accounts.find((a) => a.assistantId === profile.id);
  const speech = account ? inputs.speech : null;
  // Facts that cannot be read never widen a grant: the bot counts as not running.
  let eligible = false;
  try {
    eligible = telegramEligible(profile, senders.stdioAgents(), senders.sshAgents());
  } catch {}
  const runs = ownBotRuns(account, eligible);
  grantBot(senders, access, holder, [
    ...(runs && account.vault ? [telegramService(account.botId)] : []),
    ...(runs && speech?.vault ? [DEEPGRAM_SERVICE] : []),
  ]);
  if (!account) return null;
  const apiRoot = account.apiRoot ?? inputs.apiRoot;
  return {
    token: account.token,
    tokenRevision: account.tokenRevision,
    people: account.people,
    speech: speech
      ? {
          apiKey: speech.apiKey,
          model: speech.model,
          language: speech.language,
          ...(speech.baseUrl && { baseUrl: speech.baseUrl }),
        }
      : null,
    ...(apiRoot && { apiRoot }),
    ...(inputs.deepgram && { deepgram: inputs.deepgram }),
  };
}

// The agent's service door, issuing its token if it has none; null without one. It
// throws only while issuing a first token, so never for a bot already running on it.
function doorOf(access, holder) {
  try {
    return access?.door(holder) ?? null;
  } catch {
    return null;
  }
}

// A grant that cannot be written never fails the read: the door answers 403 then.
function grantBot(senders, access, holder, names) {
  try {
    access?.grantGroup(holder, "bot", names);
  } catch (error) {
    senders.warn?.(
      `The agent's Telegram service grants could not be set (${error?.code || "ERROR"}).`,
    );
  }
}

/** Applies the agents `ids` that run in their own set; never rejects. */
export async function applyOwnBots(senders, ids) {
  const store = senders.assistants.store;
  const config = senders.assistants.config;
  await Promise.all(
    ids
      .map((id) => store.getAssistant(id))
      .filter((profile) => ownProcess(profile) && !profile.archivedAt)
      .map((profile) =>
        config
          .apply(profile.id)
          .catch((error) =>
            senders.warn(
              `The agent's own Telegram bot could not be applied (${error?.code || error?.key || "ERROR"}).`,
            ),
          ),
      ),
  );
}

/** The agents with a bot that run in their own set. */
export const ownBotAgents = (senders) =>
  senders.store
    .list()
    .map((bot) => bot.assistantId)
    .filter((id) => {
      try {
        return ownProcess(senders.assistants.store.getAssistant(id));
      } catch {
        return false;
      }
    });

/**
 * The state of an agent's own bot on its own set, as TelegramSenders.status names
 * them: `stopped` (the set does not run), `pending` (an apply is on its way),
 * `starting`, `running` or `error` (the adapter gave up: a refused token, another
 * poller), `inactive` (nobody allowed or the agent cannot own a bot).
 */
export async function ownBotStatus(senders, profile, bot) {
  if (
    !bot.people.length ||
    !telegramEligible(profile, senders.stdioAgents(), senders.sshAgents())
  )
    return { state: "inactive" };
  const runtime = senders.runtimeFor(profile);
  if (!runtime.host.ready()) return { state: "stopped" };
  if (senders.assistants.config?.applying?.(profile.id)) return { state: "pending" };
  let account;
  try {
    const status = await runtime.channels.status({ probe: false });
    account = status?.channelAccounts?.telegram?.[0];
  } catch {
    return { state: "stopped" };
  }
  if (!account) return { state: "starting" };
  if (account.lastError) return { state: "error" };
  return { state: account.running && account.connected ? "running" : "starting" };
}
