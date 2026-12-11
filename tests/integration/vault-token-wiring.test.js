// The server start's token wiring (server/application/vault-token-wiring.js): the
// stores' adapters also with the agent feature switched off, the move and the
// reconciliation in vault mode, the take-in in file mode, the vault status's token
// counts and the live topics a change of the held refs signals. Against the real vault
// daemon (unprivileged, temporary folders) and the real stores.
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import test, { after } from "node:test";
import { MutationBarrier } from "../../server/application/mutation-barrier.js";
import {
  tokenAdapters,
  wireVaultTokens,
} from "../../server/application/vault-token-wiring.js";
import { createBackupKey } from "../../server/features/assistants/backup-credentials.js";
import { ChannelStore } from "../../server/features/assistant-channels/channel-store.js";
import { SpeechConnections } from "../../server/features/speech/speech-connections.js";
import { createFileKeyBackend } from "../../server/features/ssh/key-backend-file.js";
import { createVaultBackend } from "../../server/features/ssh/key-backend-vault.js";
import { SshIntegration } from "../../server/features/ssh/ssh-integration.js";
import { createVaultTokenBackend } from "../../server/features/ssh/token-backend.js";
import { wireSshVault } from "../../server/features/ssh/vault-status.js";
import { TicketStore } from "../../server/features/tickets/ticket-store.js";
import { createVaultDaemonFixture } from "../helpers/vault-daemon-fixture.js";
import { startTokenVault } from "../helpers/vault-token-backend-fixture.js";
import {
  SECRETS,
  collector,
  dataFolder,
  filesBelow,
  seedFileMode,
} from "../helpers/token-store-seed.js";

const vault = createVaultDaemonFixture();
after(vault.cleanup);

const keys = () => ({ raw: () => [] });

/**
 * The services a start has when wireVaultTokens runs: the ssh vault status (wired as
 * the server does), the ticket store with its token backend, the barrier and a live
 * hub that records what it is told. `feature: true` opens the channel and speech
 * stores as the switched-on agent feature does.
 */
async function start(t, { mode = "vault", env = {}, seed = true, feature = false } = {}) {
  const dataDir = dataFolder(t, "ap-vtw-");
  const seeded = seed ? seedFileMode(dataDir) : {};
  const v = mode === "vault" ? await startTokenVault(t, vault, { env }) : null;
  const keyBackend = v
    ? Object.assign(createVaultBackend({ socket: v.agentSocket }), {
        enrollment: { socket: v.agentSocket, passwordlessSudo: false },
      })
    : createFileKeyBackend({ dataDir });
  const invalidated = [];
  const log = collector();
  const services = {
    config: { dataDir },
    mutationBarrier: new MutationBarrier(),
    live: { invalidate: (name) => invalidated.push(name) },
  };
  services.sshVault = await wireSshVault(
    { dataDir },
    { store: { keyBackend, keyStore: keys() } },
    () => services.live,
    { log, env },
  );
  const tokens = services.sshVault.tokenBackend;
  services.ticketStore = new TicketStore({ dataDir, tokens });
  if (feature) {
    const channels = new ChannelStore({ dataDir, tokens });
    const speech = new SpeechConnections({ dataDir, tokens });
    t.after(() => {
      channels.close();
      speech.close();
    });
    services.assistantChannels = { store: channels };
    services.assistantSpeech = speech;
  }
  return { dataDir, v, services, invalidated, log, tokens, ...seeded };
}

const tokenFields = (read) => ({
  tokensInVault: read.tokensInVault,
  tokensNeedingAttention: read.tokensNeedingAttention,
  tokensLeftAsFiles: read.tokensLeftAsFiles,
  tokensFileReason: read.tokensFileReason,
});

test("tokenAdapters reads the channel and speech databases of a switched-off agent feature", async (t) => {
  const s = await start(t, { mode: "file" });
  const adapters = tokenAdapters(s.services);
  assert.deepEqual(
    adapters.map((adapter) => adapter.kind),
    ["plane", "telegram-channel", "speech", "agent-telegram", "deepgram", "brave"],
  );
  assert.equal((await adapters[0].plaintext()).length, 1);
  assert.equal((await adapters[1].plaintext()).length, 1);
  assert.equal((await adapters[2].plaintext()).length, 2);
  assert.deepEqual(await adapters[1].markers(), []);
  // Every call opened and closed its database: nothing holds the files.
  for (const file of [
    path.join(s.dataDir, "assistants", "channels.sqlite"),
    path.join(s.dataDir, "speech", "connections.sqlite"),
  ]) {
    assert.equal(fs.existsSync(`${file}-wal`), false, `${file} has no open WAL`);
    fs.renameSync(file, `${file}.moved`);
    fs.renameSync(`${file}.moved`, file);
  }
  // A commit through such an adapter writes the database on disk.
  const [channel] = await adapters[1].plaintext();
  const ref = randomUUID();
  assert.equal(await adapters[1].commit(channel.id, ref, channel.secret), true);
  assert.deepEqual(await adapters[1].markers(), [ref]);
  assert.equal(await adapters[1].takeIn(ref, channel.secret), true);
  assert.equal((await adapters[1].plaintext()).length, 1);
});

// AGENTPIER-554: the speech store is the server's and stays open with agents off; its
// adapters use it rather than opening a second connection to the same database.
test("tokenAdapters use the server's open speech store while agents are off", async (t) => {
  const s = await start(t, { mode: "file" });
  const speech = new SpeechConnections({ dataDir: s.dataDir, tokens: s.tokens });
  t.after(() => speech.close());
  speech.save({ revision: speech.get().revision, apiKey: "synthetic-deepgram" });
  s.services.speech = speech;
  let asked = 0;
  const own = speech.tokenStore.bind(speech);
  speech.tokenStore = () => (asked++, own());
  const adapters = tokenAdapters(s.services);
  assert.equal(s.services.assistantSpeech, undefined);
  const [deepgram] = await adapters[4].plaintext();
  const ref = randomUUID();
  assert.equal(await adapters[4].commit(deepgram.id, ref, deepgram.secret), true);
  // The open store was the one asked and written.
  assert.equal(asked, 2);
  assert.equal(speech.marker(), ref);
  assert.equal((await adapters[2].plaintext()).length, 2);
});

test("tokenAdapters: a database that does not exist names no plaintext and cannot be asked for markers", async (t) => {
  const s = await start(t, { mode: "file", seed: false });
  const [, channels, speech] = tokenAdapters(s.services);
  for (const adapter of [channels, speech]) {
    await assert.rejects(adapter.markers(), { code: "TOKEN_STORE_ABSENT" });
    assert.deepEqual(await adapter.plaintext(), []);
    assert.equal(await adapter.commit("x", randomUUID(), "secret"), false);
    assert.equal(await adapter.takeIn(randomUUID(), "secret"), false);
    await adapter.settle();
  }
  assert.equal(
    fs.existsSync(path.join(s.dataDir, "assistants", "channels.sqlite")),
    false,
  );
  assert.equal(
    fs.existsSync(path.join(s.dataDir, "speech", "connections.sqlite")),
    false,
  );
});

test("an adapter whose database cannot be opened throws from markers", async (t) => {
  const s = await start(t, { mode: "file" });
  const file = path.join(s.dataDir, "assistants", "channels.sqlite");
  fs.rmSync(file);
  fs.mkdirSync(file);
  const [, channels] = tokenAdapters(s.services);
  await assert.rejects(channels.markers());
});

test("wireVaultTokens moves at start and the status counts follow", async (t) => {
  for (const feature of [false, true]) {
    const s = await start(t, { feature });
    await wireVaultTokens(s.services, { log: s.log });
    assert.deepEqual(tokenFields(await s.services.sshVault.read()), {
      tokensInVault: 4,
      tokensNeedingAttention: 0,
      tokensLeftAsFiles: 0,
      tokensFileReason: null,
    });
    assert.equal((await s.v.backend.list()).length, 4);
    for (const { bytes } of filesBelow(s.dataDir))
      for (const secret of SECRETS) assert.ok(!bytes.includes(secret));
    for (const line of s.log.lines)
      for (const secret of SECRETS) assert.ok(!line.includes(secret));
  }
});

test("a marker whose record is gone counts as needing attention", async (t) => {
  const s = await start(t);
  await wireVaultTokens(s.services, { log: s.log });
  const [plane] = await tokenAdapters(s.services)[0].markers();
  // The record goes behind the server's back (another client of the same vault).
  const other = createVaultTokenBackend({ socket: s.v.agentSocket, env: {} });
  await other.remove(plane);
  await s.tokens.list();
  assert.deepEqual(tokenFields(await s.services.sshVault.read()), {
    tokensInVault: 3,
    tokensNeedingAttention: 1,
    tokensLeftAsFiles: 0,
    tokensFileReason: null,
  });
});

test("the status names why tokens stay files", async (t) => {
  const proxied = await start(t, { env: { HTTPS_PROXY: "http://127.0.0.1:9" } });
  await wireVaultTokens(proxied.services, { log: proxied.log });
  assert.deepEqual(tokenFields(await proxied.services.sshVault.read()), {
    tokensInVault: 0,
    tokensNeedingAttention: 0,
    tokensLeftAsFiles: 4,
    tokensFileReason: "proxy-or-ca",
  });

  const s = await start(t);
  // A Plane key the vault cannot hold (not printable ASCII), written after the seed.
  fs.writeFileSync(
    path.join(s.dataDir, "ticket-source-secrets", `${s.planeId}.json`),
    JSON.stringify({ token: "schlüssel" }),
    { mode: 0o600 },
  );
  await wireVaultTokens(s.services, { log: s.log });
  assert.deepEqual(tokenFields(await s.services.sshVault.read()), {
    tokensInVault: 3,
    tokensNeedingAttention: 0,
    tokensLeftAsFiles: 1,
    tokensFileReason: "outside-limits",
  });
});

test("a proxy that came after the move is named while every token is in the vault", async (t) => {
  const env = {};
  const s = await start(t, { env });
  await wireVaultTokens(s.services, { log: s.log });
  env.HTTPS_PROXY = "http://127.0.0.1:9";
  // The next operation sees the setting; the change of the file reason recounts.
  await s.tokens.list();
  for (let i = 0; i < 200; i += 1) {
    if ((await s.services.sshVault.read()).tokensFileReason) break;
    await new Promise((resolve) => setTimeout(resolve, 5));
  }
  assert.deepEqual(tokenFields(await s.services.sshVault.read()), {
    tokensInVault: 4,
    tokensNeedingAttention: 0,
    tokensLeftAsFiles: 0,
    tokensFileReason: "proxy-or-ca",
  });
});

test("file mode: counts are zero and exported tokens are taken in", async (t) => {
  const s = await start(t, { mode: "file" });
  const adapters = tokenAdapters(s.services);
  const folder = path.join(s.dataDir, "vault-export", "http-tokens");
  fs.mkdirSync(folder, { recursive: true, mode: 0o700 });
  for (const adapter of adapters)
    for (const entry of await adapter.plaintext()) {
      const ref = randomUUID();
      assert.equal(await adapter.commit(entry.id, ref, entry.secret), true);
      const { id: _id, ...binding } = entry;
      fs.writeFileSync(
        path.join(folder, `${ref}.json`),
        JSON.stringify({ ref, kind: adapter.kind, ...binding }),
        { mode: 0o600 },
      );
    }
  await wireVaultTokens(s.services, { log: s.log });
  assert.equal(fs.existsSync(path.join(s.dataDir, "vault-export")), false);
  for (const [index, count] of [1, 1, 2].entries())
    assert.equal((await adapters[index].plaintext()).length, count);
  assert.deepEqual(tokenFields(await s.services.sshVault.read()), {
    tokensInVault: 0,
    tokensNeedingAttention: 0,
    tokensLeftAsFiles: 0,
    tokensFileReason: null,
  });
});

test("a change of the held refs invalidates ssh.vault, the ticket connections, the channels and the state", async (t) => {
  const s = await start(t);
  await wireVaultTokens(s.services, { log: s.log });
  s.invalidated.length = 0;
  await s.tokens.onChange();
  // The state carries the provider connections and accounts with their key storage.
  for (const name of ["ssh.vault", "tickets.connections", "agent.channels", "state"])
    assert.ok(s.invalidated.includes(name), name);
  // The hub is read per call: one that comes later is the one told.
  const later = [];
  s.services.live = { invalidate: (name) => later.push(name) };
  await s.tokens.put(
    {
      kind: "plane",
      origin: "https://plane.example.test",
      placement: { in: "header", name: "x-api-key", prefix: "" },
    },
    "made-up-key",
  );
  // The change is counted first, then signalled.
  for (let i = 0; i < 200 && !later.includes("ssh.vault"); i += 1)
    await new Promise((resolve) => setTimeout(resolve, 5));
  assert.ok(later.includes("ssh.vault"));
});

test("the forwarder socket is in no session's sandbox grants", async (t) => {
  const dataDir = dataFolder(t, "ap-vtw-grants-");
  const socket = "/var/run/agentpier-vault/501-abc.sock";
  const integration = new SshIntegration({
    dataDir,
    accesses: {
      list: () => [],
      keyBackend: {
        mode: "vault",
        agentSocket: socket,
        enrollment: { socket, file: path.join(dataDir, "etc", "enrolled.json") },
      },
    },
  });
  const prepared = await integration.prepare({
    id: "sandboxed-vault",
    account: { id: "account", tool: "codex" },
    cwd: dataDir,
    launch: { command: "codex", args: [], env: {} },
    sandboxProfile: "codex-default",
    sshAccessIds: ["access-one"],
  });
  // No vault socket at all: neither the agent's nor the forwarder's.
  assert.equal(prepared.sshTools.enabled, true);
  assert.deepEqual(
    prepared.sandboxGrants.filter(
      (grant) => grant.path === socket || grant.path.endsWith(".http.sock"),
    ),
    [],
  );
});

test("the token backend reports reachability to the vault status", async (t) => {
  const s = await start(t);
  assert.equal((await s.services.sshVault.read()).reachable, true);
  await s.v.stop();
  s.invalidated.length = 0;
  await assert.rejects(s.tokens.list(), { code: "SSH_VAULT_UNREACHABLE" });
  assert.ok(s.invalidated.includes("ssh.vault"));
  assert.equal((await s.services.sshVault.read()).reachable, false);
  await s.v.restart();
  await s.tokens.list();
  assert.equal((await s.services.sshVault.read()).reachable, true);
});

test("wireVaultTokens never throws", async (t) => {
  const s = await start(t);
  const broken = () => {
    throw new Error("broken store");
  };
  s.services.ticketStore = { tokenStore: broken };
  s.services.assistantChannels = {
    store: {
      tokenStore: () => ({
        kind: "telegram-channel",
        markers: broken,
        plaintext: broken,
        commit: broken,
        settle: broken,
        takeIn: broken,
      }),
    },
  };
  await wireVaultTokens(s.services, { log: s.log });
  const read = await s.services.sshVault.read();
  assert.equal(typeof read.tokensInVault, "number");
  await wireVaultTokens({}, { log: s.log });
  await wireVaultTokens({ sshVault: {} }, { log: s.log });
  for (const line of s.log.lines)
    for (const secret of SECRETS) assert.ok(!line.includes(secret));
});

test("records of a switched-off store whose database is missing survive, and no line is logged", async (t) => {
  const s = await start(t);
  await wireVaultTokens(s.services, { log: s.log });
  assert.equal((await s.v.backend.list()).length, 4);
  // A partial restore: the data folder came back without the agent databases.
  fs.rmSync(path.join(s.dataDir, "assistants"), { recursive: true, force: true });
  fs.rmSync(path.join(s.dataDir, "speech"), { recursive: true, force: true });
  const log = collector();
  await wireVaultTokens(s.services, { log });
  assert.deepEqual((await s.v.backend.list()).map((record) => record.kind).sort(), [
    "plane",
    "speech",
    "speech",
    "telegram-channel",
  ]);
  assert.deepEqual(log.lines, []);
  assert.equal((await s.services.sshVault.read()).tokensInVault, 1);
});

test("a record a stale marker named goes at the same start that replaced the marker", async (t) => {
  const s = await start(t, { feature: true });
  await wireVaultTokens(s.services, { log: s.log });
  const store = s.services.assistantChannels.store;
  const [old] = store.tokenStore().markers();
  // An older build rotated the token beside the marker.
  store.db
    .prepare("INSERT INTO channel_credentials VALUES (?,?)")
    .run(s.channelId, `123456:${"R".repeat(35)}`);
  await wireVaultTokens(s.services, { log: s.log });
  const refs = (await s.v.backend.list())
    .filter((record) => record.kind === "telegram-channel")
    .map((record) => record.ref);
  assert.equal(refs.length, 1);
  assert.notEqual(refs[0], old);
  assert.deepEqual(store.tokenStore().markers(), refs);
});

test("a stray record of an interrupted move goes and the token moves once", async (t) => {
  const s = await start(t);
  await s.tokens.put(
    {
      kind: "plane",
      origin: "https://plane.example.test",
      placement: { in: "header", name: "x-api-key", prefix: "" },
    },
    "made-up-stray",
  );
  await wireVaultTokens(s.services, { log: s.log });
  const records = await s.v.backend.list();
  assert.equal(records.length, 4);
  assert.equal(records.filter((record) => record.kind === "plane").length, 1);
});

test("a status read with the agent feature off opens no database", async (t) => {
  const s = await start(t);
  await wireVaultTokens(s.services, { log: s.log });
  const first = await s.services.sshVault.read();
  assert.equal(first.tokensInVault, 4);
  // Moved away between reads: a count that opened the files would change.
  fs.renameSync(path.join(s.dataDir, "assistants"), path.join(s.dataDir, "assistants.x"));
  fs.renameSync(path.join(s.dataDir, "speech"), path.join(s.dataDir, "speech.x"));
  const second = await s.services.sshVault.read();
  assert.equal(second.tokensInVault, 4);
  assert.equal(fs.existsSync(path.join(s.dataDir, "assistants")), false);
  fs.renameSync(path.join(s.dataDir, "assistants.x"), path.join(s.dataDir, "assistants"));
  fs.renameSync(path.join(s.dataDir, "speech.x"), path.join(s.dataDir, "speech"));
  // A change of the held refs counts again.
  const [plane] = await tokenAdapters(s.services)[0].markers();
  await s.tokens.remove(plane);
  await s.tokens.onChange();
  const third = await s.services.sshVault.read();
  assert.equal(third.tokensInVault, 3);
  assert.equal(third.tokensNeedingAttention, 1);
});

test("a barrier that rejects still leaves the counts and the signals wired", async (t) => {
  const s = await start(t);
  s.services.mutationBarrier = {
    run: async () => {
      throw new Error("barrier closed");
    },
  };
  await wireVaultTokens(s.services, { log: s.log });
  const read = await s.services.sshVault.read();
  assert.equal(read.tokensLeftAsFiles, 4);
  assert.equal(typeof s.tokens.onChange, "function");
  s.invalidated.length = 0;
  await s.tokens.onChange();
  assert.ok(s.invalidated.includes("ssh.vault"));
});

test("while an agent update needs recovery the Telegram tokens stay where they are", async (t) => {
  const s = await start(t);
  let recoveryRequired = true;
  s.services.assistantUpdates = { status: () => ({ recoveryRequired }) };
  const root = path.join(s.dataDir, "assistants");
  await createBackupKey(root, randomUUID());
  const keys = () =>
    fs
      .readdirSync(path.join(root, "backup-keys"))
      .filter((name) => name.endsWith(".key"));
  assert.equal(keys().length, 1);
  await wireVaultTokens(s.services, { log: s.log });
  const [plane, channels, speech] = tokenAdapters(s.services);
  assert.equal((await channels.plaintext()).length, 1);
  assert.deepEqual(await plane.plaintext(), []);
  assert.deepEqual(await speech.plaintext(), []);
  assert.equal(keys().length, 1, "the pending snapshot's key is kept");
  assert.deepEqual((await s.v.backend.list()).map((record) => record.kind).sort(), [
    "plane",
    "speech",
    "speech",
  ]);
  assert.equal(s.log.lines.length, 1);
  assert.match(s.log.lines[0], /recovery/);
  assert.deepEqual(tokenFields(await s.services.sshVault.read()), {
    tokensInVault: 3,
    tokensNeedingAttention: 0,
    tokensLeftAsFiles: 1,
    tokensFileReason: "update-recovery",
  });
  for (const secret of SECRETS) assert.ok(!s.log.lines[0].includes(secret));
  // Once the recovery is done, the next start moves them.
  recoveryRequired = false;
  await wireVaultTokens(s.services, { log: s.log });
  assert.deepEqual(await channels.plaintext(), []);
  assert.equal(keys().length, 0);
  assert.equal((await s.v.backend.list()).length, 4);
});

// Agents switched off: the update journal on disk decides (runtime-update-pending.js).
async function offWithJournal(t, journal) {
  const s = await start(t);
  const root = path.join(s.dataDir, "assistants");
  if (journal !== undefined) fs.writeFileSync(path.join(root, "update.json"), journal);
  await createBackupKey(root, randomUUID());
  const keys = () =>
    fs
      .readdirSync(path.join(root, "backup-keys"))
      .filter((name) => name.endsWith(".key"));
  await wireVaultTokens(s.services, { log: s.log });
  const channels = tokenAdapters(s.services)[1];
  return { s, keys, channels };
}

test("agents off and an update journal that needs recovery: Telegram tokens stay", async (t) => {
  const { s, keys, channels } = await offWithJournal(
    t,
    JSON.stringify({
      phase: "recovery_required",
      diagnostic: "UPDATE_RECOVERY_REQUIRED",
    }),
  );
  assert.equal((await channels.plaintext()).length, 1);
  assert.equal(keys().length, 1);
  assert.equal((await s.v.backend.list()).length, 3);
});

test("agents off and an unreadable update journal: Telegram tokens stay", async (t) => {
  const { keys, channels } = await offWithJournal(t, "{ not json");
  assert.equal((await channels.plaintext()).length, 1);
  assert.equal(keys().length, 1);
});

test("agents off and no update or a finished one: Telegram tokens move", async (t) => {
  for (const journal of [undefined, JSON.stringify({ phase: "complete" })]) {
    const { s, keys, channels } = await offWithJournal(t, journal);
    assert.deepEqual(await channels.plaintext(), []);
    assert.equal(keys().length, 0);
    assert.equal((await s.v.backend.list()).length, 4);
  }
});

test("the counts are taken again once they are 15 s old, and not before", async (t) => {
  const s = await start(t, { env: { HTTPS_PROXY: "http://127.0.0.1:9" } });
  let clock = 1_000_000;
  await wireVaultTokens(s.services, { log: s.log, now: () => clock });
  assert.equal((await s.services.sshVault.read()).tokensLeftAsFiles, 4);
  // A key saved after the start: under a file reason no change of the held refs follows.
  await s.services.ticketStore.createConnection({
    name: "Second",
    baseUrl: "https://plane2.example.test",
    workspaceSlug: "acme",
    token: "plane_api_second",
  });
  const moved = (name) => [path.join(s.dataDir, name), path.join(s.dataDir, `${name}.x`)];
  for (const name of ["assistants", "speech"]) fs.renameSync(...moved(name));
  clock += 14_999;
  // Within the interval: the cached counts, no database opened.
  assert.equal((await s.services.sshVault.read()).tokensLeftAsFiles, 4);
  for (const name of ["assistants", "speech"]) fs.renameSync(...moved(name).reverse());
  clock += 1;
  assert.equal((await s.services.sshVault.read()).tokensLeftAsFiles, 5);
  assert.equal((await s.services.sshVault.read()).tokensFileReason, "proxy-or-ca");
});
