import test from "node:test";
import assert from "node:assert/strict";
import path from "node:path";
import fs from "node:fs";
import { randomUUID } from "node:crypto";
import { DatabaseSync } from "node:sqlite";
import { AccessTokens } from "../../server/features/github-broker/access-tokens.js";
import { AssistantProviderSynchronization } from "../../server/features/assistants/assistant-provider-synchronization.js";
import { runtimePaths } from "../../server/features/assistants/runtime-paths.js";
import { ServiceAccess } from "../../server/features/assistants/service-access.js";
import {
  GATEWAY_HOLDER,
  ModelAccess,
} from "../../server/features/providers/model-access.js";
import { readJSON, writePrivate } from "../../server/lib/storage.js";

import { fixture, people, token } from "../helpers/assistant-telegram-senders-fixture.js";

test("an agent's own bot: verified token, allowed people, never the token in answers", async (t) => {
  const h = fixture(t);
  const agent = h.agent();
  const created = await h.senders.save(agent.id, {
    token: token(1),
    people,
    revision: null,
  });
  assert.equal(created.bot.username, "agent_one_bot");
  assert.equal(created.bot.botId, "1001");
  assert.deepEqual(created.bot.people, people);
  assert.equal(created.status.state, "stopped");
  assert.doesNotMatch(JSON.stringify(created), /fixture-token/);
  assert.deepEqual(h.senders.inputs().accounts, [
    {
      assistantId: agent.id,
      botId: "1001",
      token: token(1),
      tokenRevision: 1,
      people: ["111", "222"],
    },
  ]);
  // The people change without a new token; a removed person is gone from the start.
  const fewer = await h.senders.save(agent.id, {
    people: [people[1]],
    revision: created.bot.revision,
  });
  assert.deepEqual(fewer.bot.people, [people[1]]);
  assert.deepEqual(h.senders.inputs().accounts[0].people, ["222"]);
  // Stale revisions and malformed people are refused.
  await assert.rejects(
    h.senders.save(agent.id, { people, revision: created.bot.revision }),
    { status: 409 },
  );
  for (const bad of [
    [{ id: "abc", name: "x" }],
    [{ id: "0", name: "x" }],
    [{ id: "1", name: "" }],
    [
      { id: "1", name: "x" },
      { id: "1", name: "y" },
    ],
    [{ id: "1", name: "x", extra: true }],
  ])
    await assert.rejects(
      h.senders.save(agent.id, { people: bad, revision: fewer.bot.revision }),
      { status: 400 },
    );
  await assert.rejects(
    h.senders.save(agent.id, { token: "nope", revision: fewer.bot.revision }),
    { status: 400, key: "channelToken" },
  );
  assert.deepEqual(
    h.audit.map((e) => [e.action, e.details.kind, e.details.telegram, e.details.count]),
    [
      ["assistant.updated", "telegram", "connected", 2],
      ["assistant.updated", "telegram", "peopleRemoved", 1],
    ],
  );
  // Names and the token never appear; Telegram user ids never appear as a standalone
  // number, while generated UUIDs may contain the same digits.
  const audit = JSON.stringify(h.audit);
  assert.doesNotMatch(audit, /Alice|Bob|fixture-token/);
  assert.doesNotMatch(audit, /(?<![0-9a-f])(?:111|222)(?![0-9a-f])/i);
});

test("one bot serves one purpose: never the AgentPier bot, never two agents", async (t) => {
  const h = fixture(t);
  const [one, two, owner] = [h.agent("One"), h.agent("Two"), h.agent("Owner")];
  // The owner's AgentPier bot first: an agent cannot take it.
  await h.channels.create({ assistantId: owner.id, token: token(3) });
  await assert.rejects(
    h.senders.save(one.id, { token: token(3), people, revision: null }),
    { status: 409, key: "telegramBotInUse" },
  );
  await h.senders.save(one.id, { token: token(1), people, revision: null });
  await assert.rejects(
    h.senders.save(two.id, { token: token(1), people, revision: null }),
    { status: 409, key: "telegramBotInUse" },
  );
  // And the AgentPier bot setup refuses a bot an agent already uses.
  await assert.rejects(h.channels.create({ assistantId: two.id, token: token(1) }), {
    status: 409,
    key: "telegramBotInUse",
  });
  assert.equal(h.channels.store.list().length, 1);
});

test("shell and an own bot exclude each other", async (t) => {
  const h = fixture(t);
  const shell = h.agent("Shell", { shell: "approval" });
  await assert.rejects(
    h.senders.save(shell.id, { token: token(1), people, revision: null }),
    { status: 409, key: "telegramSendersShell" },
  );
  const member = h.store.createAssistant({
    name: "Member",
    model: { connectionId: "c", modelId: "m" },
  });
  h.store.db
    .prepare("UPDATE assistants SET body=json_set(body,'$.teamMemberId','m') WHERE id=?")
    .run(member.id);
  await assert.rejects(
    h.senders.save(member.id, { token: token(2), people, revision: null }),
    { status: 400 },
  );
});

test("a change the running Gateway was not started with asks to restart it", async (t) => {
  const h = fixture(t);
  const agent = h.agent();
  h.start();
  await assert.rejects(
    h.senders.save(agent.id, { token: token(1), people, revision: null }),
    (error) =>
      error.code === "ASSISTANT_RESTART_REQUIRED" &&
      error.key === "telegramSendersRestartRequired" &&
      error.affected.agents.some((a) => a.id === agent.id),
  );
  assert.equal(h.senders.store.get(agent.id), null, "nothing saved unconfirmed");
  const saved = await h.senders.save(
    agent.id,
    { token: token(1), people, revision: null },
    { confirmed: true },
  );
  assert.equal(h.restarts.length, 1);
  h.start({ a: { accountId: agent.runtimeAgentId, running: true, connected: true } });
  assert.equal((await h.senders.get(agent.id)).status.state, "running");
  // Restating the same people changes nothing the Gateway runs: no restart.
  await h.senders.save(agent.id, { people, revision: saved.bot.revision });
  assert.equal(h.restarts.length, 1);
  // A new speech key leaves the running Gateway behind until the owner applies it.
  h.speech.save({ apiKey: "dg-key", revision: 0 });
  assert.equal((await h.senders.get(agent.id)).status.state, "pending");
  await assert.rejects(h.senders.apply(), { code: "ASSISTANT_RESTART_REQUIRED" });
  assert.deepEqual(await h.senders.apply({ confirmed: true }), { applied: true });
  assert.equal(h.restarts.length, 2);
  assert.deepEqual(await h.senders.apply(), { applied: false });
  // An account error is reported as a state, never as OpenClaw's text.
  h.start({ a: { accountId: agent.runtimeAgentId, running: false, lastError: "x" } });
  assert.deepEqual((await h.senders.get(agent.id)).status, { state: "error" });
  // Disconnecting asks again and removes the token.
  const current = (await h.senders.get(agent.id)).bot;
  await assert.rejects(h.senders.remove(agent.id, current.revision), {
    code: "ASSISTANT_RESTART_REQUIRED",
  });
  const removed = await h.senders.remove(agent.id, current.revision, { confirmed: true });
  assert.equal(removed.bot, null);
  assert.deepEqual(h.senders.inputs().accounts, []);
  const db = new DatabaseSync(path.join(h.dataDir, "assistants", "channels.sqlite"));
  t.after(() => db.close());
  assert.equal(
    db.prepare("SELECT count(*) AS n FROM native_telegram_credentials").get().n,
    0,
  );
});

test("an agent's bot blocks raising its shell level", async (t) => {
  const h = fixture(t);
  const agent = h.agent();
  await h.senders.save(agent.id, { token: token(1), people, revision: null });
  const { AssistantService } =
    await import("../../server/features/assistants/assistant-service.js");
  const service = Object.create(AssistantService.prototype);
  Object.assign(service, {
    store: h.store,
    telegramSenders: h.senders,
    admit: (operation) => operation(),
  });
  await assert.rejects(
    service.update(agent.id, { shell: "approval", confirmShell: true }, agent.revision),
    { status: 409, key: "telegramSendersShell" },
  );
});

test("token and speech key changes are told by revisions, never by their values", async (t) => {
  const h = fixture(t);
  const agent = h.agent();
  const saved = await h.senders.save(agent.id, {
    token: token(1),
    people,
    revision: null,
  });
  const revision = () => h.senders.inputs().accounts[0].tokenRevision;
  assert.equal(revision(), 1);
  const fewer = await h.senders.save(agent.id, {
    people: [people[0]],
    revision: saved.bot.revision,
  });
  assert.equal(revision(), 1, "people alone keep the token revision");
  await h.senders.save(agent.id, { token: token(2), revision: fewer.bot.revision });
  assert.equal(revision(), 2);
  assert.equal(h.speech.keyRevision(), 0);
  h.speech.save({ apiKey: "dg-one", revision: 0 });
  h.speech.save({ language: "de", revision: 1 });
  assert.equal(h.speech.keyRevision(), 1, "model and language keep the key revision");
  h.speech.save({ apiKey: "dg-two", revision: 2 });
  h.speech.save({ removeApiKey: true, revision: 3 });
  assert.equal(h.speech.keyRevision(), 3);
  h.speech.save({ apiKey: "dg-three", revision: 4 });
  assert.equal(h.senders.inputs().speech.keyRevision, 4);
});

test("with a pending restart a new bot is queued, a removal still restarts at once", async (t) => {
  const h = fixture(t);
  const [one, two] = [h.agent("One"), h.agent("Two")];
  const saved = await h.senders.save(one.id, { token: token(1), people, revision: null });
  h.start();
  const queued = [];
  h.senders.synchronization.pending = {
    request: (reason, affected) => queued.push({ reason, affected }),
  };
  // An addition: saved, the restart left pending.
  const added = await h.senders.save(two.id, {
    token: token(2),
    people,
    revision: null,
  });
  assert.equal(added.bot.username, "agent_two_bot");
  assert.deepEqual(
    queued.map((entry) => entry.reason),
    ["telegram"],
  );
  assert.equal(h.restarts.length, 0);
  // A revocation: the owner confirms and the Gateway restarts at once, as before.
  await assert.rejects(h.senders.remove(one.id, saved.bot.revision), {
    code: "ASSISTANT_RESTART_REQUIRED",
  });
  assert.ok(h.senders.store.get(one.id), "nothing removed unconfirmed");
  await h.senders.remove(one.id, saved.bot.revision, { confirmed: true });
  assert.equal(h.restarts.length, 1);
  assert.equal(queued.length, 1);
});

// ADR 0007, step 7b: an agent whose bot serves other people keeps no memory wiki.
test("an own bot drops the agent's memory wiki", async (t) => {
  const h = fixture(t);
  const agent = h.agent();
  h.store.updateAssistant(
    agent.id,
    { runtimeOptions: { openclaw: { memoryWiki: true } } },
    h.store.getAssistant(agent.id).revision,
  );
  await h.senders.save(agent.id, { token: token(1), people, revision: null });
  assert.equal(h.store.getAssistant(agent.id).runtimeOptions, undefined);
});

// The service door (telegram-inputs.js): a bot or a Deepgram key in the key vault
// compiles the Gateway holder's door values, compared with door values.
const DOOR_TOKEN = "T".repeat(43);
const doorUrl = (service) => "http://127.0.0.1:9/svc/" + service;

/** A key vault over a Map: every put is a record, a marker is held while present. */
function stubVault() {
  const records = new Map();
  return {
    mode: "vault",
    records,
    fileReasonFor: () => null,
    async put(binding, secret) {
      const ref = randomUUID();
      records.set(ref, { ref, ...binding, secret });
      return ref;
    },
    async remove(ref) {
      records.delete(ref);
    },
    holds: (ref) => records.has(ref),
    record: (ref) =>
      records.has(ref) ? { ...records.get(ref), secret: undefined } : null,
    access: (ref) => ({ ref }),
  };
}

/** The telegram fixture with its bot tokens and the Deepgram key in a stub vault. */
function vaultFixture(t) {
  const tokens = stubVault();
  const h = fixture(t, { tokens });
  h.speech.voice.tokens = tokens;
  const doors = [];
  h.senders.assistants.models = {
    serviceAccess: {
      door: (holder) => {
        doors.push(holder);
        return { token: DOOR_TOKEN, url: doorUrl };
      },
    },
  };
  return { h, tokens, doors };
}

test("a people-only change to a bot in the vault is patched live, without a restart prompt", async (t) => {
  const { h, tokens, doors } = vaultFixture(t);
  const agent = h.agent();
  const saved = await h.senders.save(agent.id, {
    token: token(1),
    people,
    revision: null,
  });
  assert.ok(h.senders.store.marker(agent.id), "the token is a marker");
  const [account] = h.senders.inputs().accounts;
  assert.equal(account.token, "1001:" + DOOR_TOKEN);
  assert.equal(account.apiRoot, doorUrl("telegram"));
  assert.ok(doors.length && doors.every((holder) => holder === "model:gateway"));
  h.start();
  assert.equal(h.senders.differs(), false);
  // A person removed: patched live, never a restart.
  const fewer = await h.senders.save(agent.id, {
    people: [people[1]],
    revision: saved.bot.revision,
  });
  assert.equal(h.restarts.length, 0);
  assert.equal(h.gateway.patches.length, 1);
  assert.deepEqual(
    h.gateway.patches[0].patch.channels.telegram.accounts[agent.runtimeAgentId].allowFrom,
    ["222"],
  );
  assert.doesNotMatch(h.gateway.patches[0].raw, /TTTT/);
  assert.equal(fewer.pending, false);
  // A person added: patched live as well.
  const more = await h.senders.save(agent.id, { people, revision: fewer.bot.revision });
  assert.equal(h.restarts.length, 0);
  assert.equal(h.gateway.patches.length, 2);
  // A real rotation of the vault bot's token still asks for the restart.
  const next = ["1001", "next".repeat(8) + "abc"].join(":");
  h.bots.set(next, { id: 1001, username: "agent_one_bot" });
  await assert.rejects(
    h.senders.save(agent.id, { token: next, revision: more.bot.revision }),
    { code: "ASSISTANT_RESTART_REQUIRED", key: "telegramSendersRestartRequired" },
  );
  const rotated = await h.senders.save(
    agent.id,
    { token: next, revision: more.bot.revision },
    { confirmed: true },
  );
  assert.equal(h.restarts.length, 1);
  assert.equal(rotated.bot.keyStorage, "vault");
  assert.equal(h.senders.inputs().accounts[0].tokenRevision, 2);
  assert.equal(tokens.records.size, 1);
});

test("a speech save that changes only the model asks for no restart beyond today's", async (t) => {
  const KEY = "spoken-words-for-a-test";
  const outcome = async (h) => {
    const agent = h.agent();
    await h.senders.save(agent.id, { token: token(1), people, revision: null });
    await h.senders.saveSpeech({ revision: 0, apiKey: KEY });
    h.start();
    const result = [h.senders.differs(), h.runtime.telegram.voice];
    // The same model again: nothing the Gateway runs changes.
    await h.senders.saveSpeech({ revision: 1, model: "nova-3" });
    result.push(h.restarts.length);
    // Another model: what a key that is a file asks today.
    result.push(
      await h.senders.saveSpeech({ revision: 2, model: "nova-2" }).then(
        () => "saved",
        (error) => error.code,
      ),
    );
    return result;
  };
  const { h } = vaultFixture(t);
  const vault = await outcome(h);
  assert.ok(h.speech.marker(), "the key is a marker");
  assert.equal(h.senders.inputs().speech.baseUrl, doorUrl("deepgram") + "/v1");
  const file = await outcome(fixture(t));
  assert.deepEqual(vault, [false, true, 0, "ASSISTANT_RESTART_REQUIRED"]);
  assert.deepEqual(vault, file);
});

test("prepare grants the Gateway exactly the compiled services and keeps its models", async (t) => {
  const h = fixture(t);
  const agent = h.agent();
  const paths = runtimePaths(h.dataDir);
  const accessTokens = new AccessTokens({
    file: path.join(h.dataDir, "access-tokens.json"),
    log: { warn() {} },
  });
  const broker = {
    port: 41234,
    issueToken: (holder, grants) => accessTokens.issue(holder, grants),
    useServiceDoor() {},
    useModelDoor() {},
  };
  const options = {
    broker,
    keys: { vaultMode: true, refs: () => null, target: () => null },
    accessTokens,
    forwarderSocket: path.join(h.dataDir, "forwarder.sock"),
    log: { warn() {} },
  };
  const serviceAccess = new ServiceAccess(options);
  const door = serviceAccess.door(GATEWAY_HOLDER);
  const lease = {
    provider: { baseUrl: "http://127.0.0.1:41234/m/c-one", models: [] },
    providerId: "ap-c-one",
    modelRef: "ap-c-one/m",
    name: "c-one",
    release() {},
  };
  const assistants = {
    store: h.store,
    runtime: { paths, client: { ready: false } },
    config: { reset() {} },
    models: {
      vaultMode: true,
      modelAccess: new ModelAccess(options),
      serviceAccess,
      resolve: async () => lease,
    },
  };
  const sync = new AssistantProviderSynchronization({
    assistants,
    connections: {},
    maintenance: {},
  });
  const fileToken = ["7000000002", "word".repeat(8) + "abc"].join(":");
  const prepare = async (extra = {}) => {
    writePrivate(paths.config, {
      agents: { defaults: {}, entries: { [agent.runtimeAgentId]: {} } },
      channels: {
        telegram: {
          accounts: {
            [agent.runtimeAgentId]: {
              botToken: "7000000001:" + door.token,
              apiRoot: door.url("telegram"),
            },
            other: { botToken: fileToken },
          },
        },
      },
      models: {
        providers: {
          deepgram: { apiKey: door.token, baseUrl: door.url("deepgram") + "/v1" },
        },
      },
      plugins: {
        entries: {
          brave: {
            config: { webSearch: { apiKey: door.token, baseUrl: door.url("brave") } },
          },
        },
      },
      ...extra,
    });
    await sync.prepare();
  };
  const grants = () => accessTokens.resolve(accessTokens.token(GATEWAY_HOLDER)).grants;
  await prepare();
  assert.deepEqual(grants(), {
    models: ["c-one"],
    services: ["brave", "deepgram", "t-7000000001"],
  });
  assert.equal(accessTokens.token(GATEWAY_HOLDER), door.token, "the token stays");
  const config = readJSON(paths.config);
  assert.equal(config.models.providers["ap-c-one"].baseUrl, lease.provider.baseUrl);
  // Equal grants write nothing.
  const file = path.join(h.dataDir, "access-tokens.json");
  const before = fs.readFileSync(file, "utf8");
  await prepare();
  assert.equal(fs.readFileSync(file, "utf8"), before);
  // A start without the services takes them away and keeps the model.
  await prepare({ channels: {}, plugins: {}, models: {} });
  assert.deepEqual(grants(), { models: ["c-one"] });
});

// Records saved before token revisions existed carry none; compiled() reads them as 1.
const dropTokenRevision = (h, assistantId) =>
  h.channels.store.db
    .prepare(
      "UPDATE native_telegram SET body=json_remove(body,'$.tokenRevision') WHERE assistant_id=?",
    )
    .run(assistantId);

test("rotating the token of a record without a token revision asks for the restart", async (t) => {
  const next = ["1001", "next".repeat(8) + "abc"].join(":");
  for (const vault of [false, true]) {
    const h = vault ? vaultFixture(t).h : fixture(t);
    h.bots.set(next, { id: 1001, username: "agent_one_bot" });
    const agent = h.agent();
    await h.senders.save(agent.id, { token: token(1), people, revision: null });
    dropTokenRevision(h, agent.id);
    assert.equal(h.senders.inputs().accounts[0].tokenRevision, 1);
    h.start();
    const { revision } = h.senders.store.get(agent.id);
    await assert.rejects(
      h.senders.save(agent.id, { token: next, revision }),
      { code: "ASSISTANT_RESTART_REQUIRED" },
      vault ? "vault bot" : "file bot",
    );
    await h.senders.save(agent.id, { token: next, revision }, { confirmed: true });
    // The stored and the compiled revision agree, and differ from the running one.
    assert.equal(h.senders.store.get(agent.id).tokenRevision, 2);
    assert.equal(h.senders.inputs().accounts[0].tokenRevision, 2);
  }
});

test("a door that cannot be issued compiles file bots as before and skips vault bots", async (t) => {
  const { h, tokens } = vaultFixture(t);
  const [inVault, inFile] = [h.agent("Vault"), h.agent("File")];
  await h.senders.save(inVault.id, { token: token(1), people, revision: null });
  tokens.put = async () => null;
  await h.senders.save(inFile.id, { token: token(2), people, revision: null });
  h.senders.assistants.models.serviceAccess.door = () => {
    throw Object.assign(Error("access.json not written"), { code: "EACCES" });
  };
  const inputs = h.senders.inputs();
  const byAgent = Object.fromEntries(inputs.accounts.map((a) => [a.assistantId, a]));
  assert.equal(byAgent[inFile.id].token, token(2));
  assert.equal("token" in byAgent[inVault.id], false);
  assert.deepEqual(h.snapshot().accounts, [
    h.store.getAssistant(inFile.id).runtimeAgentId,
  ]);
  assert.equal((await h.senders.get(inVault.id)).bot.assistantId, inVault.id);
});
