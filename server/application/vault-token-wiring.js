// The HTTP tokens at a server start (vault-token-move.js): once every token store is
// open and before anything listens, the vault's records are reconciled with the stores
// and plaintext tokens move into the vault (vault mode), or exported tokens are taken
// back in (file mode). The vault status then counts the tokens (vault-status.js), and a
// change of the refs the vault holds reaches the views that show them.
//
// GitHub connection tokens have their own adapter and move (github-vault-wiring.js):
// one connection holds a record per origin, and its move checks the token first.
// Provider keys too (model-vault-wiring.js): their move checks that the vault reaches
// the provider, and the broker's model holders are retained first.
//
// Agents' service keys too (service-vault-wiring.js): their three stores move in the
// generic step below, and the service door is opened on the broker.
//
// MCP header values too (mcp-vault-wiring.js): after the runtime proxy listens they
// move a server at a time, and the CLIs and agents follow while any is in the vault.
// MCP servers' OAuth logins too (wireMcpLogins): right after the header values, a login
// at a time; their records take part in the reconciliation, counts and take-in.
//
// The Telegram channel, agent bot and web search stores belong to the agent feature,
// which may be switched off: their adapters then open the database on disk for one call
// and close it again, so the tokens of a switched-off feature move as well. The speech
// store is the server's (speech-wiring.js); it opens on disk only when it could not.
import fs from "node:fs";
import path from "node:path";
import { ChannelStore } from "../features/assistant-channels/channel-store.js";
import { NativeTelegramStore } from "../features/assistant-channels/native-telegram-store.js";
import { agentChannelsChanged } from "../features/assistants/live-topics.js";
import { WebSearchSettings } from "../features/assistants/web-search-settings.js";
import { SpeechConnections } from "../features/speech/speech-connections.js";
import { currentSpeech } from "./speech-wiring.js";
import { vaultStatusChanged } from "../features/ssh/live-topics.js";
import { createFileTokenBackend } from "../features/ssh/token-backend.js";
import {
  moveTokensToVault,
  reconcileTokens,
  takeInExportedTokens,
} from "../features/ssh/vault-token-move.js";
import {
  AGENT_TELEGRAM_KIND,
  SERVICE_KEY_KINDS,
  validSecret,
} from "../features/ssh/vault-token-wire.js";
import { ticketConnectionsChanged } from "../features/tickets/live-topics.js";
import { updateRecoveryPending } from "../features/assistants/runtime-update-pending.js";
import { wireGithubVault } from "./github-vault-wiring.js";
import { wireMcpLogins, wireMcpVault } from "./mcp-vault-wiring.js";
import { wireModelVault } from "./model-vault-wiring.js";
import { wireServiceVault } from "./service-vault-wiring.js";

// What an adapter answers while its database does not exist. Its markers are unknown,
// not none: the reconciliation keeps the records of its kind (a partial restore may
// bring the database back), and says nothing about it.
const absent = () =>
  Object.assign(new Error("The token store's database does not exist"), {
    code: "TOKEN_STORE_ABSENT",
  });
const empty = {
  markers: () => {
    throw absent();
  },
  plaintext: () => [],
  commit: () => false,
  settle: () => {},
  takeIn: () => false,
};

/**
 * An adapter of `kind` whose every method asks the store `live()` names, else the one
 * `open()` gives for that call (closed after it) while `file` exists, else answers
 * `empty`. A database that cannot be opened throws.
 */
function storeAdapter(kind, { live, file, open }) {
  const call = async (name, args) => {
    const store = live();
    if (store) return store.tokenStore()[name](...args);
    if (!fs.existsSync(file)) return empty[name]();
    const opened = open();
    try {
      return await opened.adapter()[name](...args);
    } finally {
      opened.close();
    }
  };
  const adapter = { kind };
  for (const name of Object.keys(empty)) adapter[name] = (...args) => call(name, args);
  return adapter;
}

/**
 * The token stores' adapters, in the order plane, telegram-channel, speech,
 * agent-telegram, deepgram, brave.
 */
export function tokenAdapters(services) {
  const dataDir = services.config.dataDir;
  const tokens = () => services.sshVault?.tokenBackend ?? createFileTokenBackend();
  return [
    services.ticketStore.tokenStore(),
    storeAdapter("telegram-channel", {
      live: () => services.assistantChannels?.store,
      file: path.join(dataDir, "assistants", "channels.sqlite"),
      open: () => {
        const store = new ChannelStore({ dataDir, tokens: tokens() });
        return { adapter: () => store.tokenStore(), close: () => store.close() };
      },
    }),
    // Built as the agent feature builds it (assistant-graph.js), so the bindings match
    // the voice the speech output uses.
    storeAdapter("speech", {
      live: () => currentSpeech(services)?.voice,
      file: path.join(dataDir, "speech", "connections.sqlite"),
      open: () => {
        const speech = new SpeechConnections({ dataDir, tokens: tokens() });
        return { adapter: () => speech.voice.tokenStore(), close: () => speech.close() };
      },
    }),
    // The agents' own bots share the channel database (channel-service.js).
    storeAdapter(AGENT_TELEGRAM_KIND, {
      live: () => services.assistantChannels?.nativeBots,
      file: path.join(dataDir, "assistants", "channels.sqlite"),
      open: () => {
        const store = new ChannelStore({ dataDir, tokens: tokens() });
        const bots = new NativeTelegramStore({
          db: store.db,
          root: store.root,
          tokens: () => store.tokens,
        });
        return { adapter: () => bots.tokenStore(), close: () => store.close() };
      },
    }),
    storeAdapter("deepgram", {
      live: () => currentSpeech(services),
      file: path.join(dataDir, "speech", "connections.sqlite"),
      open: () => {
        const speech = new SpeechConnections({ dataDir, tokens: tokens() });
        return { adapter: () => speech.tokenStore(), close: () => speech.close() };
      },
    }),
    // With the provider connections, as assistant-graph.js builds it: without them the
    // store would drop the owner's Perplexity copy as stale.
    storeAdapter("brave", {
      live: () => services.assistantWebSearch,
      file: path.join(dataDir, "assistants", "web-search.sqlite"),
      open: () => {
        const settings = new WebSearchSettings({
          dataDir,
          connections: services.providerConnections,
          tokens: tokens(),
        });
        return { adapter: () => settings.tokenStore(), close: () => settings.close() };
      },
    }),
  ];
}

// Kinds whose tokens an agent update's recovery needs plaintext: Telegram bot tokens.
const RECOVERY_KINDS = ["telegram-channel", AGENT_TELEGRAM_KIND];

// Whether one of the service key adapters names a marker; a store that cannot be read
// names none.
async function serviceKeyHeld(adapters) {
  for (const adapter of adapters)
    if (SERVICE_KEY_KINDS.includes(adapter.kind))
      if ((await attempt(() => adapter.markers(), [])).length > 0) return true;
  return false;
}

async function attempt(read, fallback) {
  try {
    return await read();
  } catch {
    return fallback;
  }
}

// The vault status's token counts (vault-status.js setTokenCounts). The file reason:
// the backend's, whenever tokens are in the vault or left as files (under a proxy or
// own CA the tokens in the vault may fail as well); else, for tokens left as files,
// the reason the backend names for the kind of a token left (github needs a later vault
// protocol), else "outside-limits" when one is outside the vault's limits, else
// "update-recovery" when Telegram bot tokens are left while an agent update needs
// recovery (the start's guard held them; a restart alone does not move them); else, when
// only MCP OAuth logins that stay files for their own reason (entry.loginReason) are
// left, "login-renewal" when each waits for its next renewal (endpoint-unknown: made
// before grants were recorded) or "login-own-reason" (the server's line names it);
// such a login does not count as outside the limits; else none
// (a restart moves them: also GitHub connections left because the vault could not reach
// their host, which every start tries again, and their files' own reasons say so).
// A GitHub connection to a host the broker does not serve is not counted at all: no
// restart moves it, and the GitHub page names its reason (github-token-vault.js).
// A token is one group of refs (adapter.markerGroups, else one per marker): in the vault
// when the vault holds every ref, needing attention when it lacks any.
async function tokenCounts(backend, adapters, recoveryPending) {
  const vault = backend.mode === "vault";
  let inVault = 0;
  let needingAttention = 0;
  let leftAsFiles = 0;
  let outsideLimits = false;
  let telegramLeft = false;
  let kindReason = null;
  const loginReasons = [];
  for (const adapter of adapters) {
    const groups = await attempt(
      async () =>
        adapter.markerGroups
          ? await adapter.markerGroups()
          : (await adapter.markers()).map((ref) => [ref]),
      [],
    );
    for (const group of groups) {
      const held = group.map((ref) => backend.holds(ref));
      if (held.every((each) => each === true)) inVault += 1;
      else if (vault && held.includes(false)) needingAttention += 1;
    }
    if (!vault) continue;
    const entries = await attempt(() => adapter.plaintext(), []);
    leftAsFiles += entries.length;
    telegramLeft ||= RECOVERY_KINDS.includes(adapter.kind) && entries.length > 0;
    if (entries.length) kindReason ??= backend.fileReasonFor?.(adapter.kind) ?? null;
    for (const entry of entries)
      if (entry.loginReason) loginReasons.push(entry.loginReason);
      else outsideLimits ||= !validSecret(entry.placement, entry.secret, adapter.kind);
  }
  let fileReason = null;
  if (inVault > 0 || leftAsFiles > 0) fileReason = backend.fileReason ?? null;
  if (!fileReason && leftAsFiles > 0) {
    if (kindReason) fileReason = kindReason;
    else if (outsideLimits) fileReason = "outside-limits";
    else if (telegramLeft && recoveryPending()) fileReason = "update-recovery";
    else if (loginReasons.length === leftAsFiles)
      fileReason = loginReasons.every((reason) => reason === "endpoint-unknown")
        ? "login-renewal"
        : "login-own-reason";
  }
  return { inVault, needingAttention, leftAsFiles, fileReason };
}

// An agent runtime update whose recovery failed (runtime-updates.js): its rollback
// checks channels.sqlite at its boundary, and its snapshot's sealed credentials need the
// update backup keys a Telegram move destroys.
// With the agent feature switched off there is no RuntimeUpdates: the files on disk say
// it. A status that cannot be read counts as needing recovery.
function updateNeedsRecovery(services) {
  try {
    const updates = services.assistantUpdates;
    if (updates) return updates.status().recoveryRequired === true;
    return updateRecoveryPending(services.config.dataDir);
  } catch {
    return true;
  }
}

/** How old the token counts may be before a status read takes them again. */
const COUNTS_MAX_AGE_MS = 15_000;

/**
 * The start's token step: vault mode moves and then reconciles (so a record a stale
 * marker named before the move replaced it goes at the same start), file mode takes
 * exported tokens in, both under a lease of the mutation barrier. The token counts are
 * taken once afterwards, again at each change of the held refs and on a status read
 * once they are 15 s old (`now`), not on every read (which would open a switched-off
 * feature's databases each time); a change of the held refs then
 * signals the vault status, the ticket connections and the channels (`services.live`
 * read per call). Never throws; the counts and signals are wired also when the step
 * failed. While an agent update needs recovery, Telegram bot tokens do not move.
 * GitHub tokens move after the others and before the reconciliation (wireGithubVault;
 * `originFor` and `brokerSeams` are its test seams), provider keys right after them
 * (wireModelVault; its model holders are retained before anything moves). A change of
 * the held refs also signals the live `state` topic. A broker that listens only on a
 * later try compiles the agents' providers again (`startRetryMs` is its test seam).
 * The agents' service keys move in the generic step (agent bot tokens held back like
 * the channels' during a recovery) and the service door opens (wireServiceVault). The
 * agents compile again once per start when a provider or service key moved, or when
 * one of either is in the vault and the broker listens (Hermes homes compile only at
 * an apply; the broker's port may be new); after a later broker start when one of
 * either is in the vault; and in file mode when a service key was taken back in.
 * MCP header values move after GitHub and before the provider keys, once the runtime
 * proxy listens (wireMcpVault): a moved server, or any server in the vault, writes the
 * CLIs again and refreshes the agents in the same refresh; in file mode a header value
 * taken back in, or a marker left, does both. MCP OAuth logins move right after the
 * header values (wireMcpLogins), with no refresh: the proxy URL and credential stay.
 */
export async function wireVaultTokens(
  services,
  { log = console, now = Date.now, originFor, brokerSeams, startRetryMs } = {},
) {
  const backend = services?.sshVault?.tokenBackend;
  if (!backend) return;
  let adapters = [];
  try {
    let model = null;
    const github = wireGithubVault(services, {
      log,
      originFor,
      brokerSeams,
      startRetryMs,
      // Never rejects: the retry does not wait for it.
      onLaterStart: async () => {
        if (!services.assistants) return;
        let also = false;
        try {
          also = await serviceKeyHeld(tokenAdapters(services));
        } catch {}
        model?.brokerStarted({ also });
      },
    });
    model = await wireModelVault(services, {
      log,
      broker: github?.broker ?? null,
      accessTokens: github?.accessTokens ?? null,
      forwarderSocket: github?.forwarderSocket ?? null,
      originFor,
    });
    wireServiceVault(services, {
      log,
      broker: github?.broker ?? null,
      accessTokens: github?.accessTokens ?? null,
      forwarderSocket: github?.forwarderSocket ?? null,
    });
    const mcp = wireMcpVault(services, { log });
    const logins = wireMcpLogins(services, { log });
    const own = [github?.adapter, model?.adapter, mcp?.adapter, logins?.adapter].filter(
      Boolean,
    );
    adapters = [...tokenAdapters(services), ...own];
    const run = async () => {
      if (backend.mode === "vault") {
        // Telegram bot tokens stay plaintext until the update is recovered.
        // GitHub and provider keys have their own moves: one ref per id and no check
        // before the commit would not do for a credential's record set.
        await model?.retain();
        let moving = adapters.filter((adapter) => !own.includes(adapter));
        if (updateNeedsRecovery(services)) {
          moving = moving.filter((adapter) => !RECOVERY_KINDS.includes(adapter.kind));
          log.warn(
            "Telegram bot tokens stay plaintext until the next start: an agent update needs recovery.",
          );
        }
        const { movedKinds } = await moveTokensToVault({
          backend,
          adapters: moving,
          log,
        });
        const serviceMoved = movedKinds.some((kind) => SERVICE_KEY_KINDS.includes(kind));
        // A GitHub move that fails still leaves the provider keys' step its run.
        try {
          await github?.move();
        } finally {
          // Header values are host data: they move also while an update needs recovery
          // or the agent feature is off; only the agents' refresh waits for those.
          const headers = await mcp?.move();
          // OAuth logins too; what the CLIs and agents compile for them stays.
          await logins?.move();
          // One refresh of the agents per start, for the provider keys and the service
          // keys: after a move, and while the broker listens whenever a key is in the
          // vault, as Hermes homes compile only at an apply and the broker's port may be
          // new. A broker that listens only later refreshes them then (onLaterStart).
          const listening = !!github?.broker?.port;
          const alsoRefresh =
            serviceMoved ||
            headers?.refresh === true ||
            (listening && (await serviceKeyHeld(adapters)));
          // The service keys' refresh needs providerConnections too: without them no model.
          await model?.move({ alsoRefresh, whenHeld: listening });
        }
        // Before the server listens: no save (each comes through a route) is between
        // its put and its marker write, so no record a save just put goes here. The
        // runtime proxy listens already: a server-side renewal may seal an MCP OAuth
        // login meanwhile, and the logins' adapter reads its markers only once the
        // seals in flight settled (McpLoginVault tokenStore).
        await reconcileTokens({ backend, adapters, log });
      } else {
        // A service key or MCP header value taken back in refreshes the agents once:
        // Hermes homes compile only at an apply, and would keep naming the door or
        // the proxy.
        let serviceTaken = false;
        let mcpTaken = false;
        const watched = adapters.map((adapter) =>
          SERVICE_KEY_KINDS.includes(adapter.kind) || adapter === mcp?.adapter
            ? {
                ...adapter,
                takeIn: async (...args) => {
                  const taken = (await adapter.takeIn(...args)) === true;
                  if (adapter === mcp?.adapter) mcpTaken ||= taken;
                  else serviceTaken ||= taken;
                  return taken;
                },
              }
            : adapter,
        );
        await takeInExportedTokens({
          dataDir: services.config.dataDir,
          adapters: watched,
          log,
        });
        // Markers left without their export skip their servers: the agents too.
        const headersChanged = (await mcp?.afterTakeIn(mcpTaken)) === true;
        if (serviceTaken || headersChanged) model?.refreshAgents();
      }
    };
    await (services.mutationBarrier ? services.mutationBarrier.run(run) : run());
  } catch (error) {
    log.warn(`HTTP tokens could not be checked at start (${error?.code || "error"}).`);
  }
  let counts = null;
  let countedAt = -Infinity;
  let generation = 0;
  // The newest count wins; one that fails keeps the last.
  const recount = async () => {
    const started = ++generation;
    countedAt = now();
    try {
      const next = await tokenCounts(backend, adapters, () =>
        updateNeedsRecovery(services),
      );
      if (started === generation) counts = next;
    } catch {}
  };
  await recount();
  try {
    // A token saved or removed while a file reason holds changes no held ref.
    services.sshVault.setTokenCounts?.(async () => {
      if (now() - countedAt >= COUNTS_MAX_AGE_MS) await recount();
      return counts;
    });
  } catch {}
  backend.onChange = async () => {
    await recount();
    const live = services.live;
    try {
      vaultStatusChanged(live);
      ticketConnectionsChanged(live);
      agentChannelsChanged(live);
      // An agent's own bot shows where its token lives.
      live?.invalidate("agent.senders");
      live?.invalidate("state");
    } catch {}
  };
}
