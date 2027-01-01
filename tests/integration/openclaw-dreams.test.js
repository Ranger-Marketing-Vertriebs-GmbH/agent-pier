import test from "node:test";
import assert from "node:assert/strict";
import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { DreamingBackups } from "../../server/features/assistants/dreaming-backups.js";
import { DreamingService } from "../../server/features/assistants/dreaming-service.js";
import { DreamingSettings } from "../../server/features/assistants/dreaming-settings.js";
import { NativeMemory } from "../../server/features/assistants/native-memory.js";
import { runtimePaths } from "../../server/features/assistants/runtime-paths.js";
import { shellService } from "../helpers/assistant-shell-service.js";

// AgentPier's nightly dream of OpenClaw agents (dreams/agent-dreams.js) over the real
// service, store and agent ports, with a scripted Gateway.
const sha = (text) => crypto.createHash("sha256").update(text).digest("hex");
const hourMs = 3600000;
// 03:00 in Berlin (UTC+1 in December) on 2026-12-28.
const night = new Date(Date.UTC(2026, 11, 28, 2));
const later = (ms) => new Date(night.getTime() + ms);
const before = (ms) => later(-ms);
const memory = "# Facts\n\n- Lives in Berlin\n";

function fixture(t, { version = "2026.12.26", names = ["Orchid"] } = {}) {
  const f = shellService(t, names);
  const paths = (f.runtime.paths = runtimePaths(f.dataDir));
  fs.mkdirSync(paths.workspaces, { recursive: true });
  f.config.workspaces = paths.workspaces;
  f.config.apply = async () => {};
  const state = { version, now: night, files: new Map(), transcripts: {}, asks: [] };
  f.runtime.status = () => ({ availability: "ready", version: state.version });
  state.reply = () => ({
    "MEMORY.md": [{ text: "Likes green tea", under: "H1" }],
    summary: "Added the tea.",
  });
  const fileOf = (key) =>
    state.files.has(key)
      ? { content: state.files.get(key), hash: sha(state.files.get(key)) }
      : { missing: true };
  Object.assign(f.client.answers, {
    "agents.files.get": ({ agentId, name }) => {
      assert.equal(name, "MEMORY.md");
      return { file: { name, ...fileOf(agentId) } };
    },
    "agents.files.set": ({ agentId, name, content, expectedHash, expectedMissing }) => {
      const now = state.files.get(agentId);
      if (expectedMissing ? now !== undefined : sha(now ?? "") !== expectedHash)
        // As the Gateway client reports OpenClaw's refusal (gateway-client.js).
        throw Object.assign(Error("refused"), {
          code: "INVALID_REQUEST",
          answered: true,
          remoteMessage: `agent file "${name}" changed since it was read`,
        });
      state.files.set(agentId, content);
      return { ok: true, file: { name, ...fileOf(agentId) } };
    },
    "chat.history": ({ sessionKey }) => ({
      messages: state.transcripts[sessionKey] ?? [],
      hasMore: false,
    }),
    "agentpier.memoryReview": (params) => {
      state.asks.push(params);
      state.onAsk?.(state.asks.length);
      const reply = state.reply(params);
      if (reply instanceof Error) throw reply;
      return { text: JSON.stringify(reply) };
    },
  });
  const settings = new DreamingSettings({ dataDir: f.dataDir });
  t.after(() => settings.close());
  settings.save(
    { enabled: true, hour: 3, timeZone: "Europe/Berlin" },
    settings.get().revision,
  );
  const dreaming = (f.service.dreaming = new DreamingService({
    settings,
    assistants: f.service,
  }));
  const backups = new DreamingBackups({
    settings,
    assistants: f.service,
    clock: () => state.now,
  });
  const dreams = backups.agentDreams;
  const agents = f.agents.map((agent) => {
    const saved = f.store.updateAssistant(
      agent.id,
      { capabilities: { memory: true, reminders: false } },
      agent.revision,
    );
    fs.mkdirSync(path.join(paths.workspaces, saved.id), { recursive: true });
    state.files.set(saved.runtimeAgentId, memory);
    return saved;
  });
  // A chat of `agent` with rows `[role, text, at]`, and a day note changed at `at`.
  const chat = (agent, rows) => {
    const conversation = f.store.saveConversation({
      assistantId: agent.id,
      runtimeSessionKey: `agent:${agent.runtimeAgentId}:agentpier:${crypto.randomUUID()}`,
    });
    f.store.updateConversation(conversation.id, {
      lastActivityAt: rows.at(-1)[2].toISOString(),
    });
    state.transcripts[conversation.runtimeSessionKey] = rows.map(
      ([role, text, at], i) => ({
        role,
        content: [{ type: "text", text }],
        timestamp: at.getTime(),
        __openclaw: { id: `row-${i}`, seq: i + 1 },
      }),
    );
    return conversation;
  };
  const note = (agent, name, text, at) => {
    const file = path.join(paths.workspaces, agent.id, name);
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(file, text);
    fs.utimesSync(file, at, at);
    return file;
  };
  const tick = (now = night) => {
    state.now = now;
    return dreams.tick(now);
  };
  const view = new NativeMemory(f.service);
  return {
    ...f,
    paths,
    state,
    settings,
    dreaming,
    backups,
    dreams,
    agents,
    chat,
    note,
    tick,
    view,
  };
}
const tea = [
  ["user", "I drink green tea every morning", before(10 * hourMs)],
  ["assistant", "Noted, green tea it is", before(9 * hourMs)],
];

test("an OpenClaw agent dreams over its chats and day notes once a night", async (t) => {
  const f = fixture(t);
  const [orchid] = f.agents;
  f.chat(orchid, tea);
  const file = f.note(orchid, "memory/2026-12-27.md", "- Met Grace\n", before(hourMs));
  const [entry] = await f.tick();
  assert.deepEqual(await f.tick(later(60000)), []);
  assert.equal(f.state.asks.length, 1);
  const [ask] = f.state.asks;
  assert.equal(ask.agentId, orchid.runtimeAgentId);
  assert.equal(ask.maxTokens, 8000);
  assert.match(ask.input, /owner: I drink green tea every morning\nagent: Noted/);
  assert.match(ask.input, /--- memory\/2026-12-27\.md\n- Met Grace/);
  assert.match(ask.input, /\[M1\] - Lives in Berlin/);
  const written = `${memory}- Likes green tea\n`;
  assert.equal(f.state.files.get(orchid.runtimeAgentId), written);
  assert.equal(fs.readFileSync(file, "utf8"), "- Met Grace\n");
  assert.deepEqual(entry, {
    at: night.toISOString(),
    night: "2026-12-28",
    outcome: "applied",
    reason: null,
    file: null,
    counts: { "MEMORY.md": { kept: 1, added: 1, merged: 0, replaced: 0, dropped: 0 } },
    chars: { "MEMORY.md": written.trimEnd().length },
    summary: "Added the tea.",
  });
  // What was read was copied first, among the last seven nights'.
  const folder = path.join(f.paths.root, "memory-backups", orchid.runtimeAgentId);
  assert.deepEqual(
    fs
      .readdirSync(folder)
      .map((name) => fs.readFileSync(path.join(folder, name), "utf8")),
    [memory],
  );
  // The next night has nothing new: no call and no entry.
  assert.deepEqual(await f.tick(later(24 * hourMs)), []);
  assert.equal(f.state.asks.length, 1);
  // A note alone is enough for the night after it.
  f.note(orchid, "memory/2026-12-29.md", "- Bought a kettle\n", later(30 * hourMs));
  f.state.reply = () => ({ "MEMORY.md": [], summary: "" });
  assert.equal((await f.tick(later(48 * hourMs))).length, 1);
  assert.match(f.state.asks[1].input, /Bought a kettle/);
  assert.doesNotMatch(f.state.asks[1].input, /Met Grace|=== Chats/);
});

test("while OpenClaw still sweeps, AgentPier's own dream leaves its agents alone", async (t) => {
  const f = fixture(t, { version: "2026.12.18" });
  const [orchid] = f.agents;
  f.chat(orchid, tea);
  assert.deepEqual(f.dreams.due(night), []);
  assert.deepEqual(await f.tick(), []);
  // Updated in the same night: the sweep was this night's dream.
  f.state.version = "2026.12.26";
  assert.deepEqual(await f.tick(later(hourMs)), []);
  assert.equal(f.state.asks.length, 0);
  // The first night after it reads the last 24 hours.
  f.chat(orchid, [["user", "I moved to Bonn", later(20 * hourMs)]]);
  assert.equal((await f.tick(later(24 * hourMs))).length, 1);
  assert.match(f.state.asks[0].input, /I moved to Bonn/);
  assert.doesNotMatch(f.state.asks[0].input, /green tea every morning/);
});

test("a file changed meanwhile is read again, then left for the next night", async (t) => {
  const f = fixture(t);
  const [orchid] = f.agents;
  const id = orchid.runtimeAgentId;
  f.chat(orchid, tea);
  const write = (n) => f.state.files.set(id, `${memory}- Owner's line ${n}\n`);
  f.state.onAsk = (n) => n === 1 && write(1);
  const [entry] = await f.tick();
  assert.equal(entry.outcome, "applied");
  assert.equal(f.state.files.get(id), `${memory}- Owner's line 1\n- Likes green tea\n`);
  f.chat(orchid, [["user", "I like cats", later(10 * hourMs)]]);
  f.state.onAsk = write;
  const [postponed] = await f.tick(later(24 * hourMs));
  assert.deepEqual([postponed.outcome, postponed.file], ["postponed", "MEMORY.md"]);
  assert.equal(f.state.files.get(id), `${memory}- Owner's line 4\n`);
  // The chats it read come again.
  f.state.onAsk = null;
  await f.tick(later(48 * hourMs));
  assert.match(f.state.asks.at(-1).input, /I like cats/);
});

test("nights that fail read less each time and lose nothing", async (t) => {
  const f = fixture(t);
  const [orchid] = f.agents;
  f.chat(
    orchid,
    Array.from({ length: 40 }, (_, i) => [
      "user",
      `message ${i} ${"x".repeat(1900)}`,
      before(10 * hourMs - i * 1000),
    ]),
  );
  f.note(orchid, "memory/2026-12-27.md", "- Met Grace\n", before(hourMs));
  t.mock.method(console, "warn", () => {});
  f.state.reply = () => Object.assign(Error("context"), { code: "UNAVAILABLE" });
  const count = () => f.state.asks.at(-1).input.match(/message \d+/g).length;
  const counts = [];
  for (const day of [0, 1, 2]) {
    const [entry] = await f.tick(later(day * 24 * hourMs));
    assert.equal(entry.outcome, "failed");
    counts.push(count());
  }
  assert.ok(counts[0] > counts[1] && counts[1] > counts[2], String(counts));
  assert.match(f.state.asks.at(-1).input, /message 0 /);
  assert.match(f.state.asks.at(-1).input, /Met Grace/);
  f.state.reply = () => ({ "MEMORY.md": [], summary: "" });
  await f.tick(later(72 * hourMs));
  const last = count();
  await f.tick(later(96 * hourMs));
  // The next night goes on right behind what was read, with the full room again.
  const read = f.state.asks.at(-1).input.match(/message \d+/g);
  assert.equal(read[0], `message ${last}`);
  assert.ok(read.length > 25, `only ${read.length} messages`);
});

test("a model with a small context window is asked with less", async (t) => {
  const f = fixture(t);
  const [orchid] = f.agents;
  f.service.models.listCapabilities = () => [
    { id: "c", models: [{ modelId: "m", contextTokens: 8192 }] },
  ];
  f.chat(
    orchid,
    Array.from({ length: 40 }, (_, i) => [
      "user",
      `message ${i} ${"x".repeat(1900)}`,
      before(10 * hourMs - i * 1000),
    ]),
  );
  await f.tick();
  const [ask] = f.state.asks;
  assert.equal(ask.maxTokens, 2048);
  assert.ok((ask.input.length + ask.instructions.length) / 3 + 2048 < 8192);
});

test("a session the Gateway cannot read yet fails the night, an unknown one does not", async (t) => {
  const f = fixture(t);
  const [orchid] = f.agents;
  f.chat(orchid, tea);
  t.mock.method(console, "warn", () => {});
  const refusal = (code) => Object.assign(Error(code), { code, answered: true });
  f.client.answers["chat.history"] = () => {
    throw refusal("UNAVAILABLE");
  };
  assert.equal((await f.tick())[0].outcome, "failed");
  f.client.answers["chat.history"] = () => {
    throw refusal("INVALID_REQUEST");
  };
  assert.deepEqual(await f.tick(later(24 * hourMs)), []);
});

test("the diary shows AgentPier's nights and, below, what OpenClaw wrote", async (t) => {
  const f = fixture(t);
  const [orchid] = f.agents;
  const old = "# Dream Diary\n\nI dreamed of orchids.\n";
  f.note(orchid, "DREAMS.md", old, before(48 * hourMs));
  // Only the old diary: as it always read.
  assert.deepEqual((await f.view.files(orchid.id)).files[0], {
    name: "DREAMS.md",
    diary: true,
    size: Buffer.byteLength(old),
    modifiedAt: before(48 * hourMs).toISOString(),
  });
  const plain = await f.view.read(orchid.id, "DREAMS.md");
  assert.deepEqual([plain.content, plain.entries], [old, undefined]);
  f.chat(orchid, tea);
  await f.tick();
  const both = await f.view.read(orchid.id, "DREAMS.md");
  assert.equal(both.content, old);
  assert.deepEqual(
    both.entries.map((e) => e.night),
    ["2026-12-28"],
  );
  assert.equal(both.readOnly, true);
  const diaries = (await f.view.files(orchid.id)).files.filter((x) => x.diary);
  assert.equal(diaries.length, 1);
  assert.equal(diaries[0].modifiedAt, night.toISOString());
  // Without a file of OpenClaw's, the entries alone.
  fs.rmSync(path.join(f.paths.workspaces, orchid.id, "DREAMS.md"));
  const own = await f.view.read(orchid.id, "DREAMS.md");
  assert.deepEqual([own.content, own.entries.length], ["", 1]);
  assert.equal((await f.view.files(orchid.id)).files[0].name, "DREAMS.md");
});
