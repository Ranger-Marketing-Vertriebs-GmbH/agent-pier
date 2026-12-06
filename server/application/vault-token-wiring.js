// The HTTP tokens at a server start (vault-token-move.js): once every token store is
// open and before anything listens, the vault's records are reconciled with the stores
// and plaintext tokens move into the vault (vault mode), or exported tokens are taken
// back in (file mode). The vault status then counts the tokens (vault-status.js), and a
// change of the refs the vault holds reaches the views that show them.
//
// The Telegram channel and speech stores belong to the agent feature, which may be
// switched off: their adapters then open the database on disk for one call and close
// it again, so the tokens of a switched-off feature move as well.
import fs from "node:fs";
import path from "node:path";
import { ChannelStore } from "../features/assistant-channels/channel-store.js";
import { agentChannelsChanged } from "../features/assistants/live-topics.js";
import { SpeechConnections } from "../features/speech/speech-connections.js";
import { vaultStatusChanged } from "../features/ssh/live-topics.js";
import { createFileTokenBackend } from "../features/ssh/token-backend.js";
import {
  moveTokensToVault,
  reconcileTokens,
  takeInExportedTokens,
} from "../features/ssh/vault-token-move.js";
import { validSecret } from "../features/ssh/vault-token-wire.js";
import { ticketConnectionsChanged } from "../features/tickets/live-topics.js";

// What an adapter answers while its database does not exist.
const empty = {
  markers: () => [],
  plaintext: () => [],
  commit: () => false,
  settle: () => {},
  takeIn: () => false,
};

/**
 * An adapter of `kind` whose every method asks the store `live()` names, else the one
 * `open()` gives for that call (closed after it) while `file` exists, else answers
 * empty. A database that cannot be opened throws.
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

/** The token stores' adapters, in the order plane, telegram-channel, speech. */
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
      live: () => services.assistantSpeech?.voice,
      file: path.join(dataDir, "speech", "connections.sqlite"),
      open: () => {
        const speech = new SpeechConnections({ dataDir, tokens: tokens() });
        return { adapter: () => speech.voice.tokenStore(), close: () => speech.close() };
      },
    }),
  ];
}

async function attempt(read, fallback) {
  try {
    return await read();
  } catch {
    return fallback;
  }
}

// The vault status's token counts (vault-status.js setTokenCounts).
async function tokenCounts(backend, adapters) {
  const vault = backend.mode === "vault";
  let inVault = 0;
  let needingAttention = 0;
  let leftAsFiles = 0;
  let outsideLimits = false;
  for (const adapter of adapters) {
    for (const ref of await attempt(() => adapter.markers(), [])) {
      const held = backend.holds(ref);
      if (held === true) inVault += 1;
      else if (held === false && vault) needingAttention += 1;
    }
    if (!vault) continue;
    const entries = await attempt(() => adapter.plaintext(), []);
    leftAsFiles += entries.length;
    outsideLimits ||= entries.some(
      (entry) => !validSecret(entry.placement, entry.secret),
    );
  }
  const fileReason =
    leftAsFiles === 0
      ? null
      : (backend.fileReason ?? (outsideLimits ? "outside-limits" : null));
  return { inVault, needingAttention, leftAsFiles, fileReason };
}

/**
 * The start's token step: vault mode reconciles and then moves, file mode takes
 * exported tokens in, both under a lease of the mutation barrier. Gives the vault status
 * its token counts and makes a change of the held refs signal the vault status, the
 * ticket connections and the channels (`services.live` read per call). Never throws.
 */
export async function wireVaultTokens(services, { log = console } = {}) {
  try {
    const backend = services.sshVault?.tokenBackend;
    if (!backend) return;
    backend.onChange = () => {
      const live = services.live;
      vaultStatusChanged(live);
      ticketConnectionsChanged(live);
      agentChannelsChanged(live);
    };
    const adapters = tokenAdapters(services);
    const run = async () => {
      if (backend.mode === "vault") {
        await reconcileTokens({ backend, adapters, log });
        await moveTokensToVault({ backend, adapters, log });
      } else {
        await takeInExportedTokens({ dataDir: services.config.dataDir, adapters, log });
      }
    };
    await (services.mutationBarrier ? services.mutationBarrier.run(run) : run());
    services.sshVault.setTokenCounts?.(() => tokenCounts(backend, adapters));
  } catch (error) {
    log.warn(`HTTP tokens could not be checked at start (${error?.code || "error"}).`);
  }
}
