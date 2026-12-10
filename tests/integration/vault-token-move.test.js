// Moving the HTTP tokens of an installation that was enrolled later into the vault at
// the next start, the reconciliation of vault records no store names, and the take-in
// of exported tokens in file mode; against the real vault daemon (unprivileged,
// temporary folders) and the real stores on temporary data folders.
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import fs from "node:fs";
import net from "node:net";
import path from "node:path";
import test, { after } from "node:test";
import { createBackupKey } from "../../server/features/assistants/backup-credentials.js";
import {
  AgentFrameReader,
  agentMessage,
  encodeFrame,
  wireString,
} from "../../server/features/ssh/ssh-agent-protocol.js";
import { createTokenBackend } from "../../server/features/ssh/token-backend.js";
import {
  moveTokensToVault,
  reconcileTokens,
  takeInExportedTokens,
} from "../../server/features/ssh/vault-token-move.js";
import { createVaultDaemonFixture } from "../helpers/vault-daemon-fixture.js";
import { startTokenVault } from "../helpers/vault-token-backend-fixture.js";
import {
  BOT_TOKEN,
  PLANE_KEY,
  PLANE_ORIGIN,
  SECRETS,
  collector,
  dataFolder,
  filesBelow,
  openStores,
  seedFileMode,
} from "../helpers/token-store-seed.js";

const vault = createVaultDaemonFixture();
after(vault.cleanup);

const PLANE_PLACEMENT = { in: "header", name: "x-api-key", prefix: "" };

/** A data folder seeded in file mode whose stores were given `backend`. */
function installation(t, backend, seed) {
  const dataDir = dataFolder(t);
  const seeded = seedFileMode(dataDir, seed);
  const stores = openStores(t, dataDir);
  if (backend) stores.use(backend);
  return { dataDir, stores, ...seeded };
}

const plaintextCounts = async (adapters) => {
  const counts = [];
  for (const adapter of adapters) counts.push((await adapter.plaintext()).length);
  return counts;
};
const markerCounts = async (adapters) => {
  const counts = [];
  for (const adapter of adapters) counts.push((await adapter.markers()).length);
  return counts;
};
const kindsOf = (records) => records.map((record) => record.kind).sort();

function assertNoSecret(dataDir, log) {
  for (const { file, bytes } of filesBelow(dataDir))
    for (const secret of SECRETS)
      assert.ok(!bytes.includes(secret), `${path.relative(dataDir, file)} keeps a token`);
  for (const line of log.lines)
    for (const secret of SECRETS) assert.ok(!line.includes(secret), line);
}

// A stub agent socket answering every request with one version reply.
const u32 = (value) => {
  const buffer = Buffer.alloc(4);
  buffer.writeUInt32BE(value);
  return buffer;
};
const versionReply = (...fields) =>
  Buffer.concat([
    Buffer.from([agentMessage.EXTENSION_RESPONSE]),
    ...fields.map((field) =>
      typeof field === "number" ? u32(field) : wireString(field),
    ),
  ]);
async function stubVault(t, reply) {
  const dir = fs.mkdtempSync("/tmp/apvt-");
  const socket = path.join(dir, "501-a.sock");
  const server = net.createServer((connection) => {
    const reader = new AgentFrameReader({ maxMessage: 1 << 20 });
    connection.on("error", () => {});
    connection.on("data", (chunk) => {
      for (const _frame of reader.push(chunk)) connection.write(encodeFrame(reply));
    });
  });
  await new Promise((resolve) => server.listen(socket, resolve));
  t.after(async () => {
    await new Promise((resolve) => server.close(resolve));
    fs.rmSync(dir, { recursive: true, force: true });
  });
  return socket;
}

test("the move puts each plaintext token under a fresh ref and leaves markers only", async (t) => {
  const v = await startTokenVault(t, vault);
  const { dataDir, stores } = installation(t, v.backend);
  const log = collector();
  const adapters = stores.adapters();
  assert.deepEqual(await moveTokensToVault({ backend: v.backend, adapters, log }), {
    moved: 4,
    left: 0,
    movedKinds: ["plane", "telegram-channel", "speech"],
  });
  for (const adapter of adapters) assert.deepEqual(await adapter.plaintext(), []);
  assert.deepEqual(await markerCounts(adapters), [1, 1, 2]);
  const records = await v.backend.list();
  assert.deepEqual(kindsOf(records), ["plane", "speech", "speech", "telegram-channel"]);
  const named = new Set(
    (await Promise.all(adapters.map((adapter) => adapter.markers()))).flat(),
  );
  assert.deepEqual(new Set(records.map((record) => record.ref)), named);
  assert.equal(
    JSON.parse(fs.readFileSync(v.tokenFile([...named][0]), "utf8")).ref,
    [...named][0],
  );
  assertNoSecret(dataDir, log);
});

test("a second run moves nothing", async (t) => {
  const v = await startTokenVault(t, vault);
  const { stores } = installation(t, v.backend);
  const adapters = stores.adapters();
  await moveTokensToVault({ backend: v.backend, adapters, log: collector() });
  const before = (await v.backend.list()).map((record) => record.ref).sort();
  const log = collector();
  assert.deepEqual(await reconcileTokens({ backend: v.backend, adapters, log }), {
    removed: 0,
    skipped: [],
  });
  assert.deepEqual(await moveTokensToVault({ backend: v.backend, adapters, log }), {
    moved: 0,
    left: 0,
    movedKinds: [],
  });
  assert.deepEqual((await v.backend.list()).map((record) => record.ref).sort(), before);
  assert.deepEqual(log.lines, []);
});

test("a crash after the put leaves a stray record that the next start removes and the token moves again", async (t) => {
  const v = await startTokenVault(t, vault);
  const { stores } = installation(t, v.backend);
  const adapters = stores.adapters();
  // The put of an interrupted move: the record exists, no store names it.
  const stray = await v.backend.put(
    { kind: "plane", origin: PLANE_ORIGIN, placement: PLANE_PLACEMENT },
    PLANE_KEY,
  );
  assert.ok(stray);
  const log = collector();
  assert.deepEqual(await reconcileTokens({ backend: v.backend, adapters, log }), {
    removed: 1,
    skipped: [],
  });
  assert.equal(fs.existsSync(v.tokenFile(stray)), false);
  const plane = [adapters[0]];
  assert.deepEqual(
    await moveTokensToVault({ backend: v.backend, adapters: plane, log }),
    {
      moved: 1,
      left: 0,
      movedKinds: ["plane"],
    },
  );
  const records = (await v.backend.list()).filter((record) => record.kind === "plane");
  assert.equal(records.length, 1);
  assert.notEqual(records[0].ref, stray);
  assert.deepEqual(await adapters[0].markers(), [records[0].ref]);
});

test("a crash after the commit is complete: nothing to do", async (t) => {
  const v = await startTokenVault(t, vault);
  const { stores } = installation(t, v.backend);
  const adapters = stores.adapters();
  // The commit happened, the settle did not: the next start finds nothing to do.
  const ref = await v.backend.put(
    { kind: "plane", origin: PLANE_ORIGIN, placement: PLANE_PLACEMENT },
    PLANE_KEY,
  );
  const [plane] = await adapters[0].plaintext();
  assert.equal(await adapters[0].commit(plane.id, ref, PLANE_KEY), true);
  const log = collector();
  assert.deepEqual(await reconcileTokens({ backend: v.backend, adapters, log }), {
    removed: 0,
    skipped: [],
  });
  assert.deepEqual(
    await moveTokensToVault({ backend: v.backend, adapters: [adapters[0]], log }),
    { moved: 0, left: 0, movedKinds: [] },
  );
  assert.deepEqual(
    (await v.backend.list()).map((record) => record.ref),
    [ref],
  );
});

test("a commit that fails removes the record and keeps the plaintext", async (t) => {
  const v = await startTokenVault(t, vault);
  const { stores } = installation(t, v.backend);
  const channel = stores.channels.tokenStore();
  const failing = Object.assign(Object.create(channel), {
    kind: channel.kind,
    plaintext: channel.plaintext,
    commit() {
      throw new Error("disk full");
    },
  });
  const before = await channel.plaintext();
  const log = collector();
  assert.deepEqual(
    await moveTokensToVault({ backend: v.backend, adapters: [failing], log }),
    { moved: 0, left: 1, movedKinds: [] },
  );
  assert.deepEqual(
    (await v.backend.list()).filter((record) => record.kind === "telegram-channel"),
    [],
  );
  assert.deepEqual(await channel.plaintext(), before);
  assert.deepEqual(await channel.markers(), []);
  assert.equal(log.lines.length, 1);
  assert.ok(!log.lines[0].includes(BOT_TOKEN));
  // A commit that answers false is the same.
  const refusing = Object.assign(Object.create(channel), {
    kind: channel.kind,
    plaintext: channel.plaintext,
    commit: () => false,
  });
  assert.deepEqual(
    await moveTokensToVault({ backend: v.backend, adapters: [refusing], log }),
    { moved: 0, left: 1, movedKinds: [] },
  );
  assert.deepEqual(await v.backend.list(), []);
});

test("a put the vault does not confirm keeps the plaintext", async (t) => {
  const v = await startTokenVault(t, vault);
  const { stores } = installation(t, v.backend);
  const speech = stores.speech.voice.tokenStore();
  const put = new Set();
  const backend = Object.assign(Object.create(v.backend), {
    async put(...args) {
      const ref = await v.backend.put(...args);
      if (ref) put.add(ref);
      return ref;
    },
    async list() {
      return (await v.backend.list()).filter((record) => !put.has(record.ref));
    },
  });
  const before = await speech.plaintext();
  assert.deepEqual(
    await moveTokensToVault({ backend, adapters: [speech], log: collector() }),
    { moved: 0, left: 2, movedKinds: [] },
  );
  assert.deepEqual(await speech.plaintext(), before);
  assert.deepEqual(await speech.markers(), []);
  assert.deepEqual(await v.backend.list(), [], "the unconfirmed records were removed");
});

test("a token outside the limits stays a file and is counted", async (t) => {
  const v = await startTokenVault(t, vault);
  const { stores } = installation(t, v.backend, { planeKey: "schlüssel" });
  const adapters = stores.adapters();
  const log = collector();
  assert.deepEqual(await moveTokensToVault({ backend: v.backend, adapters, log }), {
    moved: 3,
    left: 1,
    movedKinds: ["telegram-channel", "speech"],
  });
  assert.equal((await adapters[0].plaintext())[0].secret, "schlüssel");
  assert.deepEqual(await adapters[0].markers(), []);
  assert.equal(log.lines.length, 1);
  assert.ok(!log.lines[0].includes("schlüssel"));
});

test("with a fileReason nothing is tried", async (t) => {
  const v = await startTokenVault(t, vault, {
    env: { HTTPS_PROXY: "http://127.0.0.1:9" },
  });
  const { stores } = installation(t, v.backend);
  const adapters = stores.adapters();
  const log = collector();
  assert.deepEqual(await moveTokensToVault({ backend: v.backend, adapters, log }), {
    moved: 0,
    left: 4,
    movedKinds: [],
  });
  assert.equal(v.backend.fileReason, "proxy-or-ca");
  assert.deepEqual(await v.backend.list(), []);
  assert.deepEqual(await plaintextCounts(adapters), [1, 1, 2]);
  assert.equal(log.lines.length, 1);
  assert.equal(
    log.lines[0],
    "4 HTTP tokens stay plaintext: the key vault takes no new tokens (proxy-or-ca); it holds 0 tokens.",
  );
});

test("the log line under a file reason counts the tokens left and those the vault holds", async (t) => {
  const v = await startTokenVault(t, vault, {
    env: { HTTPS_PROXY: "http://127.0.0.1:9" },
  });
  // A record stored before the proxy setting came.
  const before = createTokenBackend({
    keyBackend: { mode: "vault", agentSocket: v.agentSocket },
    env: {},
  });
  const binding = {
    kind: "plane",
    origin: "https://plane.example.test",
    placement: { in: "header", name: "x-api-key", prefix: "" },
  };
  assert.ok(await before.put(binding, "made-up-one"));
  const { stores } = installation(t, v.backend);
  const log = collector();
  const [plane] = stores.adapters();
  assert.deepEqual(
    await moveTokensToVault({ backend: v.backend, adapters: [plane], log }),
    { moved: 0, left: 1, movedKinds: [] },
  );
  assert.deepEqual(log.lines, [
    "1 HTTP token stays plaintext: the key vault takes no new tokens (proxy-or-ca); it holds 1 token.",
  ]);
});

test("a protocol 2 vault and a vault without forwarder leave every token where it is", async (t) => {
  const socket = await stubVault(t, versionReply(2, "", "", 0));
  const old = createTokenBackend({ keyBackend: { mode: "vault", agentSocket: socket } });
  const first = installation(t, old);
  assert.deepEqual(
    await moveTokensToVault({
      backend: old,
      adapters: first.stores.adapters(),
      log: collector(),
    }),
    { moved: 0, left: 4, movedKinds: [] },
  );
  assert.equal(old.fileReason, "update-needed");
  assert.deepEqual(await plaintextCounts(first.stores.adapters()), [1, 1, 2]);

  const v = await startTokenVault(t, vault);
  await v.stop();
  const folder = path.dirname(v.tokenFile(randomUUID()));
  fs.rmSync(folder, { recursive: true, force: true });
  fs.writeFileSync(folder, "not a folder");
  await v.restart();
  const second = installation(t, v.backend);
  assert.deepEqual(
    await moveTokensToVault({
      backend: v.backend,
      adapters: second.stores.adapters(),
      log: collector(),
    }),
    { moved: 0, left: 4, movedKinds: [] },
  );
  assert.equal(v.backend.fileReason, "no-forwarder");
  assert.deepEqual(await plaintextCounts(second.stores.adapters()), [1, 1, 2]);
  // Reconciliation finds no records while no forwarder is served: nothing goes.
  assert.deepEqual(
    await reconcileTokens({
      backend: v.backend,
      adapters: second.stores.adapters(),
      log: collector(),
    }),
    { removed: 0, skipped: [] },
  );
});

test("an unreachable vault leaves every token and logs one line", async (t) => {
  const v = await startTokenVault(t, vault);
  const { stores } = installation(t, v.backend);
  await v.stop();
  const adapters = stores.adapters();
  const log = collector();
  assert.deepEqual(await moveTokensToVault({ backend: v.backend, adapters, log }), {
    moved: 0,
    left: 4,
    movedKinds: [],
  });
  assert.deepEqual(await plaintextCounts(adapters), [1, 1, 2]);
  assert.equal(log.lines.length, 1);
  assert.match(log.lines[0], /not reachable/);
  const reconciled = collector();
  assert.deepEqual(
    await reconcileTokens({ backend: v.backend, adapters, log: reconciled }),
    { removed: 0, skipped: [] },
  );
  assert.equal(reconciled.lines.length, 1);
});

test("a vault that refuses the access key stops the move at its first put", async (t) => {
  const v = await startTokenVault(t, vault);
  const { stores } = installation(t, v.backend);
  let puts = 0;
  const backend = Object.assign(Object.create(v.backend), {
    async put() {
      puts += 1;
      throw Object.assign(new Error("denied"), { code: "SSH_VAULT_ACCESS_DENIED" });
    },
  });
  const adapters = stores.adapters();
  const log = collector();
  assert.deepEqual(await moveTokensToVault({ backend, adapters, log }), {
    moved: 0,
    left: 4,
    movedKinds: [],
  });
  assert.equal(puts, 1);
  assert.deepEqual(await plaintextCounts(adapters), [1, 1, 2]);
  assert.equal(log.lines.length, 1);
  assert.match(log.lines[0], /refused this installation's access key/);
});

test("reconciliation removes records a readable store does not name", async (t) => {
  const v = await startTokenVault(t, vault);
  const { stores } = installation(t, v.backend);
  const adapters = stores.adapters();
  await moveTokensToVault({ backend: v.backend, adapters, log: collector() });
  const strays = [];
  for (const record of await v.backend.list())
    strays.push(
      await v.backend.put(
        { kind: record.kind, origin: record.origin, placement: record.placement },
        "made-up-stray",
      ),
    );
  assert.equal((await v.backend.list()).length, 8);
  assert.deepEqual(
    await reconcileTokens({ backend: v.backend, adapters, log: collector() }),
    { removed: 4, skipped: [] },
  );
  const left = (await v.backend.list()).map((record) => record.ref);
  assert.equal(left.length, 4);
  for (const stray of strays) assert.ok(!left.includes(stray));
});

test("reconciliation keeps the records of a store that cannot be read", async (t) => {
  const v = await startTokenVault(t, vault);
  const { stores } = installation(t, v.backend);
  const adapters = stores.adapters();
  await moveTokensToVault({ backend: v.backend, adapters, log: collector() });
  const unreadable = Object.assign(Object.create(adapters[1]), {
    kind: adapters[1].kind,
    markers() {
      throw new Error("database is locked");
    },
  });
  // Without the channel's marker the record would look unused.
  stores.channels.db.exec("DELETE FROM channel_vault_refs");
  const log = collector();
  assert.deepEqual(
    await reconcileTokens({
      backend: v.backend,
      adapters: [adapters[0], unreadable, adapters[2]],
      log,
    }),
    { removed: 0, skipped: ["telegram-channel"] },
  );
  assert.deepEqual(kindsOf(await v.backend.list()), [
    "plane",
    "speech",
    "speech",
    "telegram-channel",
  ]);
  assert.equal(log.lines.length, 1);
  assert.match(log.lines[0], /telegram-channel/);
});

test("reconciliation never touches records of an unknown kind", async (t) => {
  const v = await startTokenVault(t, vault);
  const { stores } = installation(t, v.backend);
  // A kind of a later AgentPier (oauth is a known kind now, put only as a login).
  const later = await v.backend.put(
    {
      kind: "later-kind",
      origin: "https://auth.example.test",
      placement: PLANE_PLACEMENT,
    },
    "made-up-later-kind-value",
  );
  assert.deepEqual(
    await reconcileTokens({
      backend: v.backend,
      adapters: stores.adapters(),
      log: collector(),
    }),
    { removed: 0, skipped: [] },
  );
  assert.deepEqual(
    (await v.backend.list()).map((record) => record.ref),
    [later],
  );
});

// An installation in file mode whose stores hold markers, and the export of their
// tokens as scripts/vault.mjs export writes it.
function exported(t) {
  const { dataDir, stores } = installation(t, null);
  const adapters = stores.adapters();
  const folder = path.join(dataDir, "vault-export", "http-tokens");
  fs.mkdirSync(folder, { recursive: true, mode: 0o700 });
  const files = [];
  const write = (record, { mode = 0o600, name = `${record.ref}.json` } = {}) => {
    const file = path.join(folder, name);
    fs.writeFileSync(file, JSON.stringify(record), { mode });
    fs.chmodSync(file, mode);
    files.push(name);
    return file;
  };
  return { dataDir, stores, adapters, folder, write, files };
}

async function markAll(adapters) {
  const records = [];
  for (const adapter of adapters)
    for (const entry of await adapter.plaintext()) {
      const ref = randomUUID();
      assert.equal(await adapter.commit(entry.id, ref, entry.secret), true);
      records.push({
        ref,
        kind: adapter.kind,
        origin: entry.origin,
        placement: entry.placement,
        secret: entry.secret,
      });
    }
  return records;
}

test("take-in writes an exported token back and deletes its file", async (t) => {
  const e = exported(t);
  const before = [];
  for (const adapter of e.adapters) before.push(await adapter.plaintext());
  const records = await markAll(e.adapters);
  assert.deepEqual(await plaintextCounts(e.adapters), [0, 0, 0]);
  for (const record of records) e.write(record);
  const log = collector();
  assert.deepEqual(
    await takeInExportedTokens({ dataDir: e.dataDir, adapters: e.adapters, log }),
    { taken: 4, left: [] },
  );
  for (const [index, adapter] of e.adapters.entries()) {
    assert.deepEqual(
      (await adapter.plaintext()).map((entry) => entry.secret).sort(),
      before[index].map((entry) => entry.secret).sort(),
    );
    assert.deepEqual(await adapter.markers(), []);
  }
  assert.equal(fs.existsSync(path.join(e.dataDir, "vault-export")), false);
  assert.deepEqual(log.lines, []);
});

test("take-in leaves files no store names, of unknown kinds, with group bits or that are links", async (t) => {
  const e = exported(t);
  const records = await markAll(e.adapters);
  const [plane, channel, openai, eleven] = records;
  const unnamed = { ...plane, ref: randomUUID() };
  const oauth = { ...plane, ref: randomUUID(), kind: "oauth" };
  e.write(unnamed);
  e.write(oauth);
  e.write(channel, { mode: 0o640 });
  // A link to a valid file elsewhere.
  const target = path.join(e.dataDir, "elsewhere.json");
  fs.writeFileSync(target, JSON.stringify(openai), { mode: 0o600 });
  fs.symlinkSync(target, path.join(e.folder, `${openai.ref}.json`));
  // A file whose name does not match its record.
  e.write(eleven, { name: `${randomUUID()}.json` });
  // A usable one is still taken in.
  e.write(plane);
  const log = collector();
  const answer = await takeInExportedTokens({
    dataDir: e.dataDir,
    adapters: e.adapters,
    log,
  });
  const expected = [
    `${unnamed.ref}.json`,
    `${oauth.ref}.json`,
    `${channel.ref}.json`,
    `${openai.ref}.json`,
    e.files.at(-2),
  ].sort();
  assert.deepEqual(answer, { taken: 1, left: expected });
  for (const name of expected)
    assert.ok(fs.lstatSync(path.join(e.folder, name)), `${name} stays`);
  assert.equal(fs.existsSync(path.join(e.folder, `${plane.ref}.json`)), false);
  assert.equal((await e.adapters[0].plaintext())[0].secret, PLANE_KEY);
  assert.equal((await e.adapters[1].plaintext()).length, 0);
  const text = log.lines.join("\n");
  for (const name of expected) assert.ok(text.includes(name), name);
  for (const secret of SECRETS) assert.ok(!text.includes(secret));
});

test("take-in without an export folder does nothing", async (t) => {
  const e = exported(t);
  fs.rmSync(path.join(e.dataDir, "vault-export"), { recursive: true });
  assert.deepEqual(
    await takeInExportedTokens({
      dataDir: e.dataDir,
      adapters: e.adapters,
      log: collector(),
    }),
    { taken: 0, left: [] },
  );
});

test("the Telegram move destroys the update backup keys", async (t) => {
  const v = await startTokenVault(t, vault);
  const { stores } = installation(t, v.backend);
  await createBackupKey(stores.channels.root, randomUUID());
  const keyFolder = path.join(stores.channels.root, "backup-keys");
  assert.ok(fs.readdirSync(keyFolder).some((name) => name.endsWith(".key")));
  assert.deepEqual(
    await moveTokensToVault({
      backend: v.backend,
      adapters: [stores.channels.tokenStore()],
      log: collector(),
    }),
    { moved: 1, left: 0, movedKinds: ["telegram-channel"] },
  );
  assert.deepEqual(
    fs.readdirSync(keyFolder).filter((name) => name.endsWith(".key")),
    [],
  );
});

test("reconciliation keeps the records of an absent store without a log line", async (t) => {
  const v = await startTokenVault(t, vault);
  const { stores } = installation(t, v.backend);
  const adapters = stores.adapters();
  await moveTokensToVault({ backend: v.backend, adapters, log: collector() });
  const absent = {
    kind: "speech",
    markers() {
      throw Object.assign(new Error("absent"), { code: "TOKEN_STORE_ABSENT" });
    },
  };
  const log = collector();
  assert.deepEqual(
    await reconcileTokens({
      backend: v.backend,
      adapters: [adapters[0], adapters[1], absent],
      log,
    }),
    { removed: 0, skipped: ["speech"] },
  );
  assert.equal((await v.backend.list()).length, 4);
  assert.deepEqual(log.lines, []);
});

test("a token taken in whose file cannot be deleted counts as taken and names the file", async (t) => {
  const e = exported(t);
  const [plane] = await markAll([e.adapters[0]]);
  e.write(plane);
  // A folder without write permission: the file cannot be unlinked.
  fs.chmodSync(e.folder, 0o500);
  const log = collector();
  let answer;
  try {
    answer = await takeInExportedTokens({
      dataDir: e.dataDir,
      adapters: e.adapters,
      log,
    });
  } finally {
    fs.chmodSync(e.folder, 0o700);
  }
  assert.deepEqual(answer, { taken: 1, left: [] });
  assert.ok(fs.existsSync(path.join(e.folder, `${plane.ref}.json`)));
  assert.equal((await e.adapters[0].plaintext())[0].secret, PLANE_KEY);
  assert.equal(log.lines.length, 1);
  assert.ok(log.lines[0].includes(`${plane.ref}.json`));
  assert.match(log.lines[0], /delete/i);
  assert.ok(!log.lines[0].includes(PLANE_KEY));
});
