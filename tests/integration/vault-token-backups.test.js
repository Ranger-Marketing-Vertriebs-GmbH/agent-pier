// How host backups, their restores and runtime-update snapshots treat the HTTP tokens
// of an installation whose tokens live in the key vault: Plane connections keep a
// `{ vaultRef }` secret file, Telegram channels a row of `channel_vault_refs`, speech
// keys a row of `voice_vault_refs` (speech is in no backup). Characterisation tests
// against the real vault daemon (unprivileged, temporary folders) and the real stores
// on temporary data folders.
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import test, { after } from "node:test";
import { DatabaseSync } from "node:sqlite";
import { ChannelStore } from "../../server/features/assistant-channels/channel-store.js";
import { NativeTelegramStore } from "../../server/features/assistant-channels/native-telegram-store.js";
import { writeAssistantFeature } from "../../server/features/assistants/assistant-feature.js";
import {
  readBackupKey,
  sealedSuffix,
  unseal,
} from "../../server/features/assistants/backup-credentials.js";
import { runtimePaths } from "../../server/features/assistants/runtime-paths.js";
import { WebSearchSettings } from "../../server/features/assistants/web-search-settings.js";
import {
  createUpdateSnapshot,
  restoreUpdateSnapshot,
} from "../../server/features/assistants/runtime-update-snapshot.js";
import {
  assistantOmissions,
  captureAssistants,
} from "../../server/features/operations/assistant-backup.js";
import { Backup } from "../../server/features/operations/backup.js";
import { Restore } from "../../server/features/operations/restore.js";
import { capture } from "../../server/features/operations/snapshot.js";
import { createFileTokenBackend } from "../../server/features/ssh/token-backend.js";
import { moveTokensToVault } from "../../server/features/ssh/vault-token-move.js";
import { validRef } from "../../server/features/ssh/vault-token-wire.js";
import { SpeechConnections } from "../../server/features/speech/speech-connections.js";
import { TicketService } from "../../server/features/tickets/ticket-service.js";
import { TicketStore } from "../../server/features/tickets/ticket-store.js";
import { loadArchive } from "../helpers/backup-archive.js";
import { createVaultDaemonFixture } from "../helpers/vault-daemon-fixture.js";
import { startDestination } from "../helpers/vault-forwarder-fixture.js";
import { startTokenVault } from "../helpers/vault-token-backend-fixture.js";
import {
  BOT_TOKEN,
  ELEVEN_KEY,
  OPENAI_KEY,
  PLANE_KEY,
  SECRETS,
  collector,
  dataFolder,
  filesBelow,
  openStores,
} from "../helpers/token-store-seed.js";

const vault = createVaultDaemonFixture();
after(vault.cleanup);

const PROJECTS = "/api/v1/workspaces/acme/projects/";
const PASSPHRASE = "vault token backup fixture phrase";
const SPEECH_OMISSION = "Speech connection (Deepgram key and settings)";
const metadata = { previous: { version: "old" }, candidate: { version: "new" } };
const SNAPSHOT_ID = "8b0c5f0e-8f43-4a8e-9a55-3c2f4c1d0e01";

// A fake Plane answering the projects list.
const startPlane = (t) =>
  startDestination(t, (req, res) => {
    res.setHeader("Content-Type", "application/json");
    if (!req.url.startsWith(PROJECTS)) {
      res.statusCode = 404;
      return res.end("{}");
    }
    res.end(JSON.stringify({ results: [] }));
  });

/**
 * An installation with the agent feature on, one Plane connection to `planeOrigin`, one
 * Telegram channel and both speech keys, written in file mode; with `v`, moved into
 * that vault as the next start after an enrollment does.
 */
async function installation(t, { planeOrigin = "https://plane.example.test", v } = {}) {
  const dataDir = dataFolder(t, "ap-vtb-");
  writeAssistantFeature(dataDir, { enabled: true });
  const plane = new TicketStore({ dataDir }).createConnection({
    name: "Plane",
    baseUrl: planeOrigin,
    workspaceSlug: "acme",
    token: PLANE_KEY,
  });
  const channels = new ChannelStore({ dataDir });
  const channel = channels.create({
    assistantId: "assistant-one",
    conversationId: "conversation-one",
    botId: 123456,
    username: "fixture_bot",
    token: BOT_TOKEN,
  });
  channels.close();
  const speech = new SpeechConnections({ dataDir });
  speech.voice.save({
    revision: 0,
    openaiApiKey: OPENAI_KEY,
    elevenlabsApiKey: ELEVEN_KEY,
  });
  speech.close();
  const stores = openStores(t, dataDir);
  if (v) await move(stores, v);
  return { dataDir, stores, planeId: plane.id, channelId: channel.id };
}

async function move(stores, v) {
  stores.use(v.backend);
  const result = await moveTokensToVault({
    backend: v.backend,
    adapters: stores.adapters(),
    log: collector(),
  });
  assert.deepEqual(result, {
    moved: 4,
    left: 0,
    movedKinds: ["plane", "telegram-channel", "speech"],
  });
}

const secretFile = (dataDir, id) =>
  path.join(dataDir, "ticket-source-secrets", `${id}.json`);
const readJson = (file) => JSON.parse(fs.readFileSync(file, "utf8"));

function rows(file, sql) {
  const db = new DatabaseSync(file, { readOnly: true });
  try {
    return db.prepare(sql).all();
  } finally {
    db.close();
  }
}
const plainRows = (list) => list.map((row) => ({ ...row }));

function noSecretIn(bytes, secrets, where) {
  for (const secret of secrets)
    assert.equal(bytes.includes(Buffer.from(secret)), false, `${where} keeps a token`);
}

/**
 * The archive's public members, decompressed, hold no token; returns them. The
 * credential capsule is encrypted: its members are checked once restored.
 */
function membersWithoutSecrets(file) {
  const members = loadArchive(file).files;
  assert.ok(members.length > 0);
  for (const member of members)
    noSecretIn(Buffer.from(member.content, "base64"), SECRETS, member.path);
  return members;
}

/** A credentialed host backup of `dataDir`, restored into a new folder beside it. */
async function backupAndRestore(
  t,
  dataDir,
  { withCredentials = true, before, vaultTokens } = {},
) {
  const home = path.dirname(dataDir);
  const backup = await new Backup({ dataDir, home }).create({
    withCredentials,
    ...(withCredentials ? { passphrase: PASSPHRASE } : {}),
  });
  await before?.(backup);
  const target = path.join(dataFolder(t, "ap-vtb-restored-"), "data");
  const report = await new Restore({ dataDir }).apply({
    archive: backup.file,
    targetDataDir: target,
    ...(withCredentials ? { passphrase: PASSPHRASE } : {}),
    vaultTokens,
  });
  return { backup, target, report };
}

/** A ticket service on the restored `dataDir` whose store uses `tokens`. */
function ticketService(t, dataDir, tokens) {
  const store = new TicketStore({ dataDir, tokens });
  const service = new TicketService({
    store,
    memory: {
      project() {
        throw Object.assign(new Error("missing"), { status: 404 });
      },
    },
    live: () => ({ invalidate() {} }),
  });
  return { store, service };
}

/** A ChannelStore on `dataDir` using `tokens`; closed after the test. */
function channelStore(t, dataDir, tokens) {
  const store = new ChannelStore({ dataDir, ...(tokens ? { tokens } : {}) });
  t.after(() => store.close());
  return store;
}

test("a credential backup taken in vault mode carries the Plane marker, not the key", async (t) => {
  const v = await startTokenVault(t, vault);
  const { dataDir, stores, planeId } = await installation(t, { v });
  const ref = stores.tickets.marker(planeId);
  assert.ok(validRef(ref));
  const { backup, target, report } = await backupAndRestore(t, dataDir);
  membersWithoutSecrets(backup.file);
  // The capsule member comes back as it was archived: the marker only.
  assert.deepEqual(readJson(secretFile(target, planeId)), { vaultRef: ref });
  // A restored marker counts as a restored secret file: the restore asks for nothing.
  assert.equal(
    report.credentialsNeedingLogin.some((entry) => entry.startsWith("ticket-source:")),
    false,
  );
});

test("restored onto the same vault, the Plane marker works", async (t) => {
  const v = await startTokenVault(t, vault);
  const plane = await startPlane(t);
  const { dataDir, planeId } = await installation(t, { planeOrigin: plane.origin, v });
  const { target } = await backupAndRestore(t, dataDir);
  const { store, service } = ticketService(t, target, v.backend);
  await v.backend.list();
  assert.equal(store.connection(planeId).hasSecret, true);
  assert.deepEqual(await service.planeProjects(planeId), []);
  assert.equal(plane.requests.length, 1);
  assert.equal(plane.requests[0].headers["x-api-key"], PLANE_KEY);
});

test("restored where the vault lacks the ref, the connection asks for its key", async (t) => {
  const v = await startTokenVault(t, vault);
  const other = await startTokenVault(t, vault, { instanceId: "b" });
  const plane = await startPlane(t);
  const { dataDir, planeId } = await installation(t, { planeOrigin: plane.origin, v });
  const ref = new TicketStore({ dataDir }).marker(planeId);
  const { target } = await backupAndRestore(t, dataDir);
  const { store, service } = ticketService(t, target, other.backend);
  assert.deepEqual(await other.backend.list(), []);
  assert.equal(store.connection(planeId).hasSecret, false);
  assert.equal(store.credential(planeId), null);
  await assert.rejects(service.planeProjects(planeId), { code: "notConnected" });
  assert.equal(plane.requests.length, 0);
  // The marker stays for the reconciliation to judge; a read changes nothing.
  assert.deepEqual(readJson(secretFile(target, planeId)), { vaultRef: ref });
});

// AGENTPIER-532: the report names a Plane connection whose marker no vault the restore
// can see holds; a marker the live vault holds, or a vault that cannot answer, is quiet.
test("the restore report names a Plane connection whose vault ref is gone", async (t) => {
  const v = await startTokenVault(t, vault);
  const other = await startTokenVault(t, vault, { instanceId: "b" });
  const { dataDir, planeId } = await installation(t, { v });
  const entry = `ticket-source:${planeId}:Plane`;
  const down = {
    mode: "vault",
    list: async () => {
      throw Object.assign(new Error("down"), { code: "SSH_VAULT_UNAVAILABLE" });
    },
    holds: () => false,
  };
  for (const [tokens, listed] of [
    [v.backend, false],
    [other.backend, true],
    [createFileTokenBackend(), true],
    [down, false],
    [undefined, false],
  ]) {
    const { report } = await backupAndRestore(t, dataDir, { vaultTokens: tokens });
    assert.equal(
      report.credentialsNeedingLogin.includes(entry),
      listed,
      `${tokens?.mode ?? "no backend"}: ${listed ? "listed" : "quiet"}`,
    );
    assert.equal(
      report.credentialsNeedingLogin.filter((item) => item.startsWith("ticket-source:"))
        .length,
      listed ? 1 : 0,
    );
  }
});

test("a file-mode backup restored into a vault-mode instance moves at the next start", async (t) => {
  const v = await startTokenVault(t, vault);
  const { dataDir, planeId, channelId } = await installation(t);
  const { target, report } = await backupAndRestore(t, dataDir);
  assert.equal(report.credentialsNeedingLogin.includes("assistants"), false);
  assert.deepEqual(readJson(secretFile(target, planeId)), { token: PLANE_KEY });
  const restored = openStores(t, target);
  assert.equal(restored.channels.secret(channelId), BOT_TOKEN);
  restored.use(v.backend);
  // Speech is in no backup: the restored instance has only the Plane key and the bot.
  assert.deepEqual(
    await moveTokensToVault({
      backend: v.backend,
      adapters: restored.adapters(),
      log: collector(),
    }),
    { moved: 2, left: 0, movedKinds: ["plane", "telegram-channel"] },
  );
  const ref = restored.tickets.marker(planeId);
  assert.ok(validRef(ref));
  assert.deepEqual(readJson(secretFile(target, planeId)), { vaultRef: ref });
  assert.ok(validRef(restored.channels.marker(channelId)));
  assert.equal(restored.channels.get(channelId).hasSecret, true);
  for (const { file, bytes } of filesBelow(target))
    noSecretIn(bytes, [PLANE_KEY, BOT_TOKEN], path.relative(target, file));
});

test("a runtime-update snapshot taken in vault mode seals marker rows", async (t) => {
  const v = await startTokenVault(t, vault);
  const { dataDir, stores, channelId } = await installation(t, { v });
  const ref = stores.channels.marker(channelId);
  const paths = runtimePaths(dataDir);
  const backup = path.join(paths.root, "backups", SNAPSHOT_ID);
  const manifest = await createUpdateSnapshot(paths, backup, metadata);
  assert.ok(manifest.sealed.includes("ledgers/channels.sqlite"));
  const ledger = path.join(backup, "payload", "ledgers", "channels.sqlite");
  // The marker is no secret: it stays in the ledger copy; the credential table travels
  // sealed, and holds no row.
  assert.deepEqual(plainRows(rows(ledger, "SELECT id, ref FROM channel_vault_refs")), [
    { id: channelId, ref },
  ]);
  assert.deepEqual(rows(ledger, "SELECT * FROM channel_credentials"), []);
  const key = readBackupKey(paths.root, SNAPSHOT_ID);
  const dump = JSON.parse(
    unseal(
      key,
      `${SNAPSHOT_ID}\0ledgers/channels.sqlite`,
      fs.readFileSync(ledger + sealedSuffix),
    ).toString(),
  );
  assert.deepEqual(dump.channel_credentials, []);
  for (const { file, bytes } of filesBelow(backup))
    noSecretIn(bytes, [BOT_TOKEN], path.relative(backup, file));
});

test("a rollback to a snapshot from before the move leaves the channel without a token", async (t) => {
  const v = await startTokenVault(t, vault);
  const { dataDir, stores, channelId } = await installation(t);
  const paths = runtimePaths(dataDir);
  const backup = path.join(paths.root, "backups", SNAPSHOT_ID);
  await createUpdateSnapshot(paths, backup, metadata);
  assert.ok(readBackupKey(paths.root, SNAPSHOT_ID));
  await move(stores, v);
  const ref = stores.channels.marker(channelId);
  // The channel move destroys every backup key: the snapshot's sealed bot token can
  // never come back.
  assert.equal(readBackupKey(paths.root, SNAPSHOT_ID), null);
  // An update rollback never writes AgentPier's ledgers back; one that changed since
  // the snapshot (the move did) refuses the rollback, and the live marker stays.
  await assert.rejects(restoreUpdateSnapshot(paths, backup), {
    message: "Update restore boundary no longer matches.",
  });
  assert.equal(stores.channels.marker(channelId), ref);
  await v.backend.list();
  assert.equal(stores.channels.get(channelId).hasSecret, true);
  // Were the ledger copy put back by hand, it would hold neither token nor marker.
  const ledger = path.join(backup, "payload", "ledgers", "channels.sqlite");
  assert.deepEqual(rows(ledger, "SELECT * FROM channel_credentials"), []);
  assert.deepEqual(rows(ledger, "SELECT * FROM channel_vault_refs"), []);
});

test("a rollback to a snapshot from after the move restores the marker", async (t) => {
  const v = await startTokenVault(t, vault);
  const { dataDir, stores, channelId } = await installation(t, { v });
  const ref = stores.channels.marker(channelId);
  const paths = runtimePaths(dataDir);
  const backup = path.join(paths.root, "backups", SNAPSHOT_ID);
  await createUpdateSnapshot(paths, backup, metadata);
  const restored = await restoreUpdateSnapshot(paths, backup);
  assert.equal(restored.credentialsWithheld, false);
  assert.equal(stores.channels.marker(channelId), ref);
  await v.backend.list();
  assert.deepEqual(stores.channels.secret(channelId), { ref });
  assert.equal(stores.channels.get(channelId).hasSecret, true);
});

test("a host backup with agent data taken in vault mode holds no bot token", async (t) => {
  const v = await startTokenVault(t, vault);
  const other = await startTokenVault(t, vault, { instanceId: "b" });
  const { dataDir, stores, channelId } = await installation(t, { v });
  const ref = stores.channels.marker(channelId);
  const { backup, target, report } = await backupAndRestore(t, dataDir);
  const members = membersWithoutSecrets(backup.file);
  // The public configuration copy of channels.sqlite carries the marker.
  const copy = path.join(path.dirname(dataDir), "channels-copy.sqlite");
  t.after(() => fs.rmSync(copy, { force: true }));
  fs.writeFileSync(
    copy,
    Buffer.from(
      members.find((member) => member.path === "assistants/channels.sqlite").content,
      "base64",
    ),
  );
  assert.deepEqual(plainRows(rows(copy, "SELECT id, ref FROM channel_vault_refs")), [
    { id: channelId, ref },
  ]);
  assert.deepEqual(rows(copy, "SELECT * FROM channel_credentials"), []);
  // Restored, the channel reads its marker; nothing asks for a login.
  assert.equal(report.credentialsNeedingLogin.includes("assistants"), false);
  const restored = path.join(target, "assistants", "channels.sqlite");
  assert.deepEqual(rows(restored, "SELECT * FROM channel_credentials"), []);
  // Older builds insert two-column credential rows: the table keeps its two columns.
  assert.deepEqual(
    rows(restored, "PRAGMA table_info(channel_credentials)").map((c) => c.name),
    ["id", "token"],
  );
  const same = channelStore(t, target, v.backend);
  await v.backend.list();
  assert.equal(same.marker(channelId), ref);
  assert.equal(same.get(channelId).hasSecret, true);
  // Another vault does not hold the ref: the channel needs its token again.
  const elsewhere = channelStore(t, target, other.backend);
  await other.backend.list();
  assert.equal(elsewhere.get(channelId).hasSecret, false);
  assert.equal(elsewhere.secret(channelId), null);
});

test("a host backup taken in vault mode holds the agents' service key markers, not the keys", async (t) => {
  const v = await startTokenVault(t, vault);
  const { dataDir, stores } = await installation(t);
  const botToken = [4242, "word".repeat(8) + "abc"].join(":");
  const deepgramKey = ["spoken", "words", "for", "a", "test"].join("-");
  const braveKey = ["searched", "words", "for", "a", "test"].join("-");
  const bots = new NativeTelegramStore({
    db: stores.channels.db,
    root: stores.channels.root,
    tokens: () => stores.channels.tokens,
  });
  bots.save(
    "assistant-two",
    { identity: { id: 4242, username: "agent_two_bot", token: botToken }, people: [] },
    null,
  );
  stores.speech.save({ revision: 0, apiKey: deepgramKey });
  const webSearch = new WebSearchSettings({ dataDir });
  t.after(() => webSearch.close());
  webSearch.save({ revision: 0, provider: "brave", braveKey });
  stores.use(v.backend);
  webSearch.tokens = v.backend;
  const result = await moveTokensToVault({
    backend: v.backend,
    adapters: [
      ...stores.adapters(),
      bots.tokenStore(),
      stores.speech.tokenStore(),
      webSearch.tokenStore(),
    ],
    log: collector(),
  });
  assert.equal(result.moved, 7);
  const botRef = bots.marker("assistant-two");
  const braveRef = webSearch.braveMarker();
  assert.ok(validRef(botRef));
  assert.ok(validRef(braveRef));
  const { backup } = await backupAndRestore(t, dataDir);
  const members = loadArchive(backup.file).files;
  for (const member of members)
    noSecretIn(
      Buffer.from(member.content, "base64"),
      [...SECRETS, botToken, deepgramKey, braveKey],
      member.path,
    );
  // The public copies of the two databases carry the markers.
  const copyOf = (name) => {
    const copy = path.join(path.dirname(dataDir), `${name}-copy.sqlite`);
    t.after(() => fs.rmSync(copy, { force: true }));
    const member = members.find((entry) => entry.path === `assistants/${name}.sqlite`);
    assert.ok(member, name);
    fs.writeFileSync(copy, Buffer.from(member.content, "base64"));
    return copy;
  };
  assert.deepEqual(
    plainRows(rows(copyOf("channels"), "SELECT * FROM native_telegram_vault_refs")),
    [{ assistant_id: "assistant-two", ref: botRef }],
  );
  const search = copyOf("web-search");
  assert.deepEqual(plainRows(rows(search, "SELECT * FROM brave_vault_ref")), [
    { id: 1, ref: braveRef },
  ]);
  assert.deepEqual(rows(search, "SELECT * FROM credentials"), []);
});

test("a host backup from before the move restores the channel without a token", async (t) => {
  const v = await startTokenVault(t, vault);
  const { dataDir, stores, channelId } = await installation(t);
  const { target, report } = await backupAndRestore(t, dataDir, {
    // The move runs between the backup and its restore; it destroys the backup's key.
    before: () => move(stores, v),
  });
  assert.ok(report.credentialsNeedingLogin.includes("assistants"));
  const restored = channelStore(t, target, v.backend);
  await v.backend.list();
  assert.equal(restored.marker(channelId), null);
  assert.equal(restored.secret(channelId), null);
  assert.equal(restored.get(channelId).hasSecret, false);
});

test("the speech database is in no backup", async (t) => {
  const v = await startTokenVault(t, vault);
  const { dataDir } = await installation(t, { v });
  assert.ok(fs.existsSync(path.join(dataDir, "speech", "connections.sqlite")));
  const planned = capture({ dataDir, includeHistory: true, withCredentials: true });
  const assistants = await captureAssistants({
    dataDir,
    id: SNAPSHOT_ID,
    withCredentials: true,
    includeHistory: true,
  });
  const names = [...planned.files, ...planned.credentials, ...assistants.files].map(
    (member) => member.path,
  );
  assert.ok(names.length > 0);
  assert.deepEqual(
    names.filter((name) => /(^|\/)speech\//.test(name)),
    [],
  );
  assert.ok(assistants.omissions.includes(SPEECH_OMISSION));
  assert.ok(assistantOmissions.includes(SPEECH_OMISSION));
  const { backup, target } = await backupAndRestore(t, dataDir);
  assert.ok(backup.manifest.omissions.includes(SPEECH_OMISSION));
  assert.equal(fs.existsSync(path.join(target, "speech")), false);
});
