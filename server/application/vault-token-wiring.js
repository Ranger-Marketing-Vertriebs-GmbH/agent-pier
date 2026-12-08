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
import { updateRecoveryPending } from "../features/assistants/runtime-update-pending.js";
import { wireGithubVault } from "./github-vault-wiring.js";
import { wireModelVault } from "./model-vault-wiring.js";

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

// The vault status's token counts (vault-status.js setTokenCounts). The file reason:
// the backend's, whenever tokens are in the vault or left as files (under a proxy or
// own CA the tokens in the vault may fail as well); else, for tokens left as files,
// the reason the backend names for the kind of a token left (github needs a later vault
// protocol), else "outside-limits" when one is outside the vault's limits, else
// "update-recovery" when Telegram bot tokens are left while an agent update needs
// recovery (the start's guard held them; a restart alone does not move them); else none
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
    telegramLeft ||= adapter.kind === "telegram-channel" && entries.length > 0;
    if (entries.length) kindReason ??= backend.fileReasonFor?.(adapter.kind) ?? null;
    outsideLimits ||= entries.some(
      (entry) => !validSecret(entry.placement, entry.secret, adapter.kind),
    );
  }
  let fileReason = null;
  if (inVault > 0 || leftAsFiles > 0) fileReason = backend.fileReason ?? null;
  if (!fileReason && leftAsFiles > 0) {
    if (kindReason) fileReason = kindReason;
    else if (outsideLimits) fileReason = "outside-limits";
    else if (telegramLeft && recoveryPending()) fileReason = "update-recovery";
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
      onLaterStart: () => model?.brokerStarted(),
    });
    model = await wireModelVault(services, {
      log,
      broker: github?.broker ?? null,
      accessTokens: github?.accessTokens ?? null,
      forwarderSocket: github?.forwarderSocket ?? null,
      originFor,
    });
    const own = [github?.adapter, model?.adapter].filter(Boolean);
    adapters = [...tokenAdapters(services), ...own];
    const run = async () => {
      if (backend.mode === "vault") {
        // Telegram bot tokens stay plaintext until the update is recovered.
        // GitHub and provider keys have their own moves: one ref per id and no check
        // before the commit would not do for a credential's record set.
        await model?.retain();
        let moving = adapters.filter((adapter) => !own.includes(adapter));
        if (updateNeedsRecovery(services)) {
          moving = moving.filter((adapter) => adapter.kind !== "telegram-channel");
          log.warn(
            "Telegram bot tokens stay with their channels until the next start: an agent update needs recovery.",
          );
        }
        await moveTokensToVault({ backend, adapters: moving, log });
        // A GitHub move that fails still leaves the provider keys' step its run.
        try {
          await github?.move();
        } finally {
          await model?.move();
        }
        await reconcileTokens({ backend, adapters, log });
      } else {
        await takeInExportedTokens({ dataDir: services.config.dataDir, adapters, log });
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
      live?.invalidate("state");
    } catch {}
  };
}
