// Telegram channel bot tokens through the token backend: in vault mode the channel
// store keeps a marker and every Bot API request travels through the real vault
// daemon's forwarder to a loopback fake of the Bot API.
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import test, { after } from "node:test";
import { createBackupKey } from "../../server/features/assistants/backup-credentials.js";
import { channelFixture } from "../helpers/assistant-channel-fixture.js";
import { createVaultDaemonFixture } from "../helpers/vault-daemon-fixture.js";
import { startDestination } from "../helpers/vault-forwarder-fixture.js";
import { startTokenVault } from "../helpers/vault-token-backend-fixture.js";

const vault = createVaultDaemonFixture();
after(vault.cleanup);

const TOKEN = "123456:" + "A".repeat(35);
const NEXT = "123456:" + "B".repeat(35);
const FILE = Buffer.from("downloaded file bytes");

/**
 * A fake Bot API. `requests[i].token` is the bot token the path carried, `method` the
 * Bot API method or "file". `hold.getUpdates` (a promise) delays the poll's answer;
 * `reject` lists methods answered with 401.
 */
async function startBot(t) {
  const control = { hold: {}, reject: new Set() };
  const bot = await startDestination(t, async (req, res, entry) => {
    const send = (status, body) =>
      res
        .writeHead(status, { "Content-Type": "application/json" })
        .end(JSON.stringify(body));
    const file = /^\/file\/bot([^/]+)\/documents\/f\.bin$/.exec(req.url);
    if (file) {
      Object.assign(entry, { token: file[1], method: "file" });
      return res.end(FILE);
    }
    const call = /^\/bot([^/]+)\/(\w+)$/.exec(req.url);
    if (!call) return send(404, { ok: false, error_code: 404 });
    const [, token, method] = call;
    Object.assign(entry, { token, method });
    if (control.reject.has(method))
      return send(401, { ok: false, error_code: 401, description: "Unauthorized" });
    await control.hold[method];
    const results = {
      getMe: { id: 123456, is_bot: true, username: "fixture_bot" },
      getWebhookInfo: { url: "" },
      getUpdates: [],
      sendMessage: { message_id: 1, chat: { id: 42 } },
      sendDocument: { message_id: 2, chat: { id: 42 } },
      getFile: { file_id: "f", file_size: FILE.length, file_path: "documents/f.bin" },
    };
    if (!Object.hasOwn(results, method)) return send(404, { ok: false, error_code: 404 });
    send(200, { ok: true, result: results[method] });
  });
  return Object.assign(bot, control, {
    methods: () => bot.requests.map((r) => r.method),
  });
}

/**
 * A ChannelService with the real TelegramClient on the fake Bot API, as the
 * channel fixture builds one; its own channel is removed so `create` can make one.
 */
async function setup(t, { mode = "vault" } = {}) {
  const bot = await startBot(t);
  const v = mode === "vault" ? await startTokenVault(t, vault) : null;
  const f = channelFixture(t, {
    clientFactory: undefined,
    apiRoot: bot.origin,
    ...(v && { tokens: v.backend }),
  });
  const { service } = f;
  const assistantId = f.channel.assistantId;
  const create = () => service.create({ assistantId, token: TOKEN });
  return { bot, v, f, service, store: service.store, assistantId, create };
}
const removeFixtureChannel = (s) => s.store.remove(s.f.channel.id);
// The channel's plaintext token and its marker, as the two tables hold them.
const row = (store, id) => ({
  token: store.db.prepare("SELECT token FROM channel_credentials WHERE id=?").get(id)
    ?.token,
  ref: store.db.prepare("SELECT ref FROM channel_vault_refs WHERE id=?").get(id)?.ref,
});
function databaseBytes(s) {
  return ["channels.sqlite", "channels.sqlite-wal"]
    .map((name) => path.join(s.f.dataDir, "assistants", name))
    .filter((file) => fs.existsSync(file))
    .map((file) => fs.readFileSync(file));
}
function pair(store, id) {
  const { revision } = store.get(id);
  const { code } = store.pairing(id, revision);
  store.acceptPair(id, {
    chat: { id: 42, type: "private" },
    from: { id: 42, is_bot: false },
    text: `/start ${code}`,
  });
}
const clientOf = (s, id) => s.service.clientFactory(s.store.secret(id));
const tokenFiles = (v) => {
  const folder = path.dirname(v.tokenFile("x"));
  return fs.existsSync(folder) ? fs.readdirSync(folder) : [];
};

test("file mode: unchanged row and URL", async (t) => {
  const s = await setup(t, { mode: "file" });
  removeFixtureChannel(s);
  const channel = await s.create();
  assert.deepEqual(row(s.store, channel.id), { token: TOKEN, ref: undefined });
  assert.equal(s.store.secret(channel.id), TOKEN);
  assert.equal(s.store.marker(channel.id), null);
  assert.equal(s.bot.requests[0].url, `/bot${TOKEN}/getMe`);
  assert.equal(s.store.get(channel.id).hasSecret, true);
  // File mode names no storage in the owner's list.
  const [listed] = s.service.list().channels.filter((c) => c.id === channel.id);
  assert.equal(listed.keyStorage, null);
  assert.equal(listed.keyFileReason, null);
});

test("vault mode: create stores a marker row and the vault holds the token", async (t) => {
  const s = await setup(t);
  removeFixtureChannel(s);
  const channel = await s.create();
  const ref = s.store.marker(channel.id);
  assert.ok(ref);
  assert.deepEqual(row(s.store, channel.id), { token: undefined, ref });
  assert.deepEqual(s.store.secret(channel.id), { ref });
  assert.equal(channel.hasSecret, true);
  // The owner's list marks it as kept in the vault (StorageMark).
  const [listed] = s.service.list().channels.filter((c) => c.id === channel.id);
  assert.equal(listed.keyStorage, "vault");
  // The identity check ran with the entered token, before the vault took it.
  assert.deepEqual(s.bot.methods(), ["getMe", "getWebhookInfo"]);
  assert.equal(s.bot.requests[0].url, `/bot${TOKEN}/getMe`);
  const records = await s.v.backend.list();
  assert.deepEqual(records, [
    {
      ref,
      kind: "telegram-channel",
      origin: s.bot.origin,
      placement: { in: "path", prefix: "bot" },
    },
  ]);
  const stored = JSON.parse(fs.readFileSync(s.v.tokenFile(ref), "utf8"));
  assert.equal(stored.secret, TOKEN);
  for (const bytes of databaseBytes(s)) assert.ok(!bytes.includes(TOKEN));
});

test("vault mode: polling, sending, an upload and a download reach the Bot API with the token", async (t) => {
  const s = await setup(t);
  removeFixtureChannel(s);
  const { id } = await s.create();
  pair(s.store, id);
  const before = s.bot.requests.length;
  await s.service.ingress.poll(id, new AbortController().signal);
  const client = clientOf(s, id);
  assert.equal(client.token, "AGENTPIER_VAULT_TOKEN");
  assert.deepEqual(await client.call("sendMessage", { chat_id: 42, text: "Hi" }), {
    message_id: 1,
    chat: { id: 42 },
  });
  const upload = Buffer.from("upload \u0000 bytes\r\n--boundary-like\r\n");
  await client.upload(
    "sendDocument",
    { chat_id: 42, caption: "file" },
    { name: "report.bin", type: "application/octet-stream", body: upload },
  );
  const downloaded = await client.download("f", undefined, 1024);
  assert.deepEqual(downloaded, FILE);
  const seen = s.bot.requests.slice(before);
  const urls = seen.map((r) => r.url);
  for (const url of [
    `/bot${TOKEN}/getUpdates`,
    `/bot${TOKEN}/sendMessage`,
    `/bot${TOKEN}/sendDocument`,
    `/bot${TOKEN}/getFile`,
    `/file/bot${TOKEN}/documents/f.bin`,
  ])
    assert.ok(urls.includes(url), url);
  assert.ok(seen.every((r) => !r.url.includes("AGENTPIER_VAULT_TOKEN")));
  // The multipart upload arrives intact.
  const sent = seen.find((r) => r.method === "sendDocument");
  const form = await new Request("http://x/", {
    method: "POST",
    headers: { "Content-Type": sent.headers["content-type"] },
    body: sent.body,
  }).formData();
  assert.equal(form.get("chat_id"), "42");
  assert.equal(form.get("caption"), "file");
  const document = form.get("document");
  assert.equal(document.name, "report.bin");
  assert.deepEqual(Buffer.from(await document.arrayBuffer()), upload);
  assert.equal(s.store.get(id).diagnostic, null);
});

test("vault mode: a long poll runs beside a send", async (t) => {
  const s = await setup(t);
  removeFixtureChannel(s);
  const { id } = await s.create();
  pair(s.store, id);
  let release;
  s.bot.hold.getUpdates = new Promise((resolve) => (release = resolve));
  const client = clientOf(s, id);
  let polled = false;
  const poll = client.call("getUpdates", { timeout: 25 }).then((result) => {
    polled = true;
    return result;
  });
  while (!s.bot.methods().includes("getUpdates"))
    await new Promise((resolve) => setTimeout(resolve, 5));
  await client.call("sendMessage", { chat_id: 42, text: "beside" });
  assert.equal(polled, false, "the send finished while the poll was still open");
  release();
  assert.deepEqual(await poll, []);
});

test("vault mode: rotation puts a new ref, removes the old record and destroys the backup keys", async (t) => {
  const s = await setup(t);
  removeFixtureChannel(s);
  const channel = await s.create();
  const old = s.store.marker(channel.id);
  await createBackupKey(s.store.root, randomUUID());
  const keyFolder = path.join(s.store.root, "backup-keys");
  assert.ok(fs.readdirSync(keyFolder).some((name) => name.endsWith(".key")));
  const rotated = await s.service.update(channel.id, {
    token: NEXT,
    revision: channel.revision,
  });
  const ref = s.store.marker(channel.id);
  assert.ok(ref && ref !== old);
  assert.deepEqual(row(s.store, channel.id), { token: undefined, ref });
  assert.equal(rotated.hasSecret, true);
  assert.equal(fs.existsSync(s.v.tokenFile(old)), false);
  assert.equal(JSON.parse(fs.readFileSync(s.v.tokenFile(ref), "utf8")).secret, NEXT);
  assert.deepEqual(
    (await s.v.backend.list()).map((r) => r.ref),
    [ref],
  );
  assert.deepEqual(
    fs.readdirSync(keyFolder).filter((name) => name.endsWith(".key")),
    [],
  );
  await clientOf(s, channel.id).call("getMe");
  assert.equal(s.bot.requests.at(-1).url, `/bot${NEXT}/getMe`);
  for (const bytes of databaseBytes(s)) assert.ok(!bytes.includes(NEXT));
});

test("vault mode: disconnect and forget remove the record", async (t) => {
  const s = await setup(t);
  removeFixtureChannel(s);
  const channel = await s.create();
  const first = s.store.marker(channel.id);
  const disconnected = await s.service.disconnect(channel.id, channel.revision);
  assert.equal(disconnected.hasSecret, false);
  assert.equal(s.store.marker(channel.id), null);
  assert.equal(fs.existsSync(s.v.tokenFile(first)), false);
  assert.deepEqual(await s.v.backend.list(), []);
  // A new token for the disconnected bot, then the channel goes for good.
  await s.service.update(channel.id, { token: TOKEN, revision: disconnected.revision });
  const second = s.store.marker(channel.id);
  assert.ok(second && second !== first);
  assert.ok(fs.existsSync(s.v.tokenFile(second)));
  await s.service.forget(channel.id);
  assert.equal(fs.existsSync(s.v.tokenFile(second)), false);
  assert.deepEqual(await s.v.backend.list(), []);
  assert.deepEqual(tokenFiles(s.v), []);
});

test("vault mode: a failed store write removes the record it put", async (t) => {
  const s = await setup(t);
  // The fixture's channel still holds the agent: the store refuses a second one
  // after the vault took the token.
  await assert.rejects(s.create(), { status: 409 });
  assert.deepEqual(await s.v.backend.list(), []);
  assert.deepEqual(tokenFiles(s.v), []);
  removeFixtureChannel(s);
  const channel = await s.create();
  const ref = s.store.marker(channel.id);
  // A token the identity check accepts but the store refuses as too long.
  const long = "1".repeat(60) + ":" + "C".repeat(200);
  await assert.rejects(
    s.service.update(channel.id, { token: long, revision: channel.revision }),
    { status: 400 },
  );
  assert.equal(s.store.marker(channel.id), ref);
  assert.deepEqual(
    (await s.v.backend.list()).map((r) => r.ref),
    [ref],
  );
});

test("a marker whose ref the vault lacks reads as no token and stops polling", async (t) => {
  const s = await setup(t);
  removeFixtureChannel(s);
  const channel = await s.create();
  pair(s.store, channel.id);
  await s.v.backend.remove(s.store.marker(channel.id));
  assert.equal(s.store.secret(channel.id), null);
  const current = s.store.get(channel.id);
  assert.equal(current.enabled, true);
  assert.equal(current.hasSecret, false);
  const before = s.bot.requests.length;
  s.service.tick();
  assert.equal(s.service.pollers.size, 0);
  await new Promise((resolve) => setTimeout(resolve, 50));
  assert.equal(s.bot.requests.length, before);
  assert.ok(!s.bot.methods().includes("getUpdates"));
});

test("an unreachable vault keeps hasSecret and fails as TELEGRAM_UNAVAILABLE / DELIVERY_UNCERTAIN", async (t) => {
  const s = await setup(t);
  removeFixtureChannel(s);
  const channel = await s.create();
  const ref = s.store.marker(channel.id);
  await s.v.stop();
  await assert.rejects(s.v.backend.probe(), { code: "SSH_VAULT_UNREACHABLE" });
  assert.deepEqual(s.store.secret(channel.id), { ref });
  assert.equal(s.store.get(channel.id).hasSecret, true);
  const client = clientOf(s, channel.id);
  await assert.rejects(client.call("getUpdates"), { code: "TELEGRAM_UNAVAILABLE" });
  await assert.rejects(client.call("sendMessage", { chat_id: 42, text: "x" }), {
    code: "DELIVERY_UNCERTAIN",
  });
  // A rotation cannot reach the vault: nothing changes, the token stays where it was.
  await assert.rejects(
    s.service.update(channel.id, { token: NEXT, revision: channel.revision }),
    { code: "SSH_VAULT_UNREACHABLE" },
  );
  assert.equal(s.store.marker(channel.id), ref);
  assert.deepEqual(row(s.store, channel.id), { token: undefined, ref });
});

test("no diagnostic, error or log line carries the token", async (t) => {
  const lines = [];
  for (const name of ["log", "warn", "error", "info"]) {
    t.mock.method(console, name, (...args) => lines.push(args.map(String).join(" ")));
  }
  const s = await setup(t);
  removeFixtureChannel(s);
  const channel = await s.create();
  pair(s.store, channel.id);
  const errors = [];
  // Telegram refuses the bot: the poll records a diagnostic.
  s.bot.reject.add("getUpdates");
  await s.service.ingress.poll(channel.id, new AbortController().signal);
  const halted = s.store.get(channel.id);
  assert.ok(halted.diagnostic);
  s.bot.reject.clear();
  // Failures through a refused download and an unreachable vault.
  const client = clientOf(s, channel.id);
  await client.download("missing", undefined, 1).catch((error) => errors.push(error));
  await s.v.stop();
  for (const call of [
    () => client.call("getMe"),
    () => client.call("sendMessage", { chat_id: 42, text: "x" }),
    () => client.download("f", undefined, 1024),
    () => s.service.update(channel.id, { token: NEXT, revision: halted.revision }),
  ])
    await call().catch((error) => errors.push(error));
  assert.ok(errors.length >= 4);
  const text = [
    ...lines,
    ...errors.flatMap((error) => [String(error), error.stack, JSON.stringify(error)]),
    JSON.stringify(s.service.list()),
    JSON.stringify(s.store.get(channel.id)),
    s.v.log(),
  ].join("\n");
  for (const secret of [TOKEN, NEXT, `bot${TOKEN}`]) assert.ok(!text.includes(secret));
});

test("a vault access that cannot be built fails as TELEGRAM_UNAVAILABLE without its path", async (t) => {
  const path = "/tmp/apv-secret-path/501-a.sock";
  const tokens = {
    holds: () => true,
    access() {
      throw new TypeError(`The vault serves no forwarder at ${path}`);
    },
  };
  const f = channelFixture(t, { clientFactory: undefined, tokens });
  let error;
  try {
    f.service.clientFactory({ ref: "6f1c2f7e-1b8a-4a57-9d38-8f1e0a7d2c11" });
  } catch (caught) {
    error = caught;
  }
  assert.equal(error?.code, "TELEGRAM_UNAVAILABLE");
  assert.ok(!`${error.message}\n${error.stack}`.includes(path));
});
