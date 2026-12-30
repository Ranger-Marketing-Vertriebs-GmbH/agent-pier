// A chat message for an OpenCode session whose prompt box AgentPier cannot read (the
// `lucent-orng` theme) goes to the session's own server. The real delivery, the
// launch's event follower and a fake server; the screen is recorded from 2.7.0.
import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { randomUUID } from "node:crypto";
import { pathToFileURL } from "node:url";
import * as chat from "../../server/features/sessions/session-chat-input.js";
import { ChatDelivery } from "../../server/features/chat/chat-delivery.js";
import { openCodeClient } from "../../server/features/clis/opencode/server-client.js";
import { followOpenCode } from "../../server/features/requests/opencode-events.js";
import { claudeModelManager } from "../helpers/claude-prompt-model.js";
import { fakeOpenCodeServer } from "../helpers/opencode-server-fixture.js";

const themes = new URL("../fixtures/tui-input/opencode-themes.json", import.meta.url);
const { frames } = JSON.parse(fs.readFileSync(themes, "utf8"));
const OWN = "ses_own";

async function setup(t, { frame = frames["lucent-orng-idle"], raw = frame.raw } = {}) {
  const root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "direct-")));
  const server = await fakeOpenCodeServer({ directory: root });
  server.models.push(
    { providerID: "spike", id: "spike-model", name: "Spike", variants: [{ id: "low" }] },
    { providerID: "spike", id: "other", name: "Other" },
  );
  server.providers.push({ id: "spike", name: "spike" });
  const client = openCodeClient(server);
  await client.post("/api/session", { id: OWN });
  const reported = [];
  const channel = {
    activity() {},
    tasks() {},
    preparing() {},
    streamEnd() {},
    prompt: (event) => reported.push(event.type === "prompt" ? event.kind : event.type),
  };
  const stop = followOpenCode({ client, channel, sessionId: OWN, directory: root });

  const own = path.join(root, "native-sessions", "one");
  fs.mkdirSync(own, { recursive: true });
  const bound = { id: "one", accountId: "fixture", tool: "opencode", cwd: root };
  fs.writeFileSync(
    path.join(own, "one.launch.json"),
    JSON.stringify({ ...bound, token: "launch", providerSessionId: OWN }),
  );
  const session = { ...bound, createdAt: "x", nativeBinding: { enabled: true } };
  const model = {
    typed: [],
    keys: [],
    screen: () => ({ raw, pane: frame.pane }),
    paste: (text) => model.typed.push(text),
    insert: (text) => model.typed.push(text),
    key: (name) => model.keys.push(name),
  };
  const manager = claudeModelManager(model, session);
  manager.directory = path.join(root, "sessions");
  manager.chatInputTiming = { timeoutMs: 50, settleMs: 1 };
  const answers = [];
  const commands = {
    connected: () => true,
    async send(_id, { name, params }) {
      const scripted = answers.shift();
      if (scripted instanceof Error) throw scripted;
      if (scripted) return scripted;
      try {
        return { ok: true, data: await channel.onCommand(name, params) };
      } catch (error) {
        return { ok: false, reason: error.message };
      }
    },
  };
  const delivery = new ChatDelivery({
    dataDir: root,
    sessions: {
      get: async () => session,
      withChatInput: (id, operation) => chat.withChatInput(manager, id, operation),
    },
    requests: { list: async () => ({ requests: [] }), hasPending: () => false, commands },
    models: { guardInput: () => {} },
    retryMs: 20,
  });
  t.after(async () => {
    stop();
    await server.close();
    fs.rmSync(root, { recursive: true, force: true });
  });
  const scope = JSON.stringify(["one", "fixture", "opencode", "x"]);
  return {
    root,
    server,
    model,
    answers,
    reported,
    show: (next) => (raw = next),
    info: () => server.sessions.get(OWN).info,
    cancel: (deliveryId) => delivery.cancel("one", deliveryId, scope),
    inbox: () => server.sessions.get(OWN).inbox,
    send: (text) =>
      delivery.send("one", {
        deliveryId: randomUUID(),
        deliveryScope: scope,
        text,
        submit: true,
      }),
  };
}

test("a message goes to the server at once, the terminal's draft stays", async (t) => {
  const f = await setup(t);
  const text = "first\n\n\tsecond";
  const sent = await f.send(text);
  assert.equal(sent.status, "accepted");
  assert.equal(sent.confirmation, "events");
  assert.equal(sent.notices, undefined);
  assert.deepEqual([f.model.typed, f.model.keys], [[], []]);
  const [{ id, payload, delivery }, ...more] = f.inbox();
  assert.deepEqual([payload, delivery, more], [{ text }, "steer", []]);
  assert.match(id, /^msg_[0-9a-f]{26}$/);
  // As the terminal UI: with the agent and model it shows.
  assert.equal(f.info().agent, "build");
  assert.deepEqual(f.info().model, { providerID: "spike", id: "spike-model" });
  await f.send("next");
  const posts = f.server.requests.filter(({ method }) => method === "POST").slice(1);
  assert.deepEqual(
    posts.map(({ path: route }) => route.split("/").at(-1)),
    ["agent", "model", "prompt", "prompt"],
  );
  // No one typed them, so they confirm no other message.
  assert.ok(!f.reported.includes("accepted"));
});

test("the message runs as the agent, model and variant the screen shows", async (t) => {
  const f = await setup(t);
  const { raw } = frames["lucent-orng-idle"];
  const row = raw.split("\n").findLast((line) => /┃/.test(line));
  f.show(raw.replace(row, "  ┃  Plan · Other spike"));
  await f.send("plan it");
  assert.equal(f.info().agent, "plan");
  assert.deepEqual(f.info().model, { providerID: "spike", id: "other" });
  f.show(raw.replace(row, "  ┃  Build · Spike spike · low      │ sidebar · text"));
  await f.send("do it");
  assert.equal(f.info().agent, "build");
  assert.deepEqual(f.info().model, {
    providerID: "spike",
    id: "spike-model",
    variant: "low",
  });
  // Neither known: the terminal, which knows them, takes the message.
  for (const label of ["Else · Spike spike", "Build · Gone spike", "Spike"]) {
    f.model.typed.length = 0;
    f.show(raw.replace(row, `  ┃  ${label}`));
    const sent = await f.send(`as ${label}`);
    assert.deepEqual(f.model.typed, [`as ${label}`]);
    assert.deepEqual(sent.notices, ["CHAT_PROMPT_UNREADABLE"]);
  }
  assert.equal(f.inbox().length, 2);
});

test("images go along as the terminal would attach them", async (t) => {
  const f = await setup(t);
  const files = ["one image.png", "two.png"].map((name) => path.join(f.root, name));
  for (const file of files) fs.writeFileSync(file, "image");
  await f.send(`${files.join("\n")}\nlook`);
  const { payload } = f.inbox()[0];
  assert.equal(payload.text, "[Image 1] [Image 2] look");
  assert.deepEqual(
    payload.files.map(({ uri, name, mention }) => [uri, name, mention]),
    files.map((file, index) => [
      pathToFileURL(file).href,
      path.basename(file),
      { start: index * 10, end: index * 10 + 9, text: `[Image ${index + 1}]` },
    ]),
  );
});

test("commands and the start screen stay with the terminal, without a wait", async (t) => {
  const f = await setup(t);
  for (const text of ["/review main", "!ls", "/two\nlines"]) {
    f.model.typed.length = 0;
    const sent = await f.send(text);
    assert.notEqual(sent.status, "pending", text);
    assert.deepEqual(f.model.typed, [text]);
  }
  // The server does not know that `/new` left the conversation.
  const { raw } = frames["lucent-orng-idle"];
  f.model.typed.length = 0;
  f.show(raw.replace("New session", "+ New session"));
  await f.send("a new topic");
  assert.deepEqual(f.model.typed, ["a new topic"]);
  assert.deepEqual(f.inbox(), []);
});

test("a dialog AgentPier sees holds the message", async (t) => {
  const f = await setup(t, { frame: frames["lucent-orng-model"] });
  const sent = await f.send("wait");
  assert.deepEqual([sent.status, sent.waiting], ["pending", "dialog"]);
  assert.deepEqual([f.inbox(), f.model.typed], [[], []]);
  assert.equal((await f.cancel(sent.deliveryId)).status, "rejected");
});

test("an unclear answer is asked again and never sends twice", async (t) => {
  const f = await setup(t);
  f.answers.push(Error("timeout"));
  assert.equal((await f.send("once")).status, "accepted");
  assert.equal(f.inbox().length, 1);
  // Taken, but the answer got lost.
  f.server.failing.add(`/api/session/${OWN}/prompt`);
  const sent = await f.send("lost");
  assert.deepEqual([sent.status, sent.pasted], ["uncertain", false]);
  assert.deepEqual(f.model.typed, []);
});

test("a launch from before the command leaves the message to the terminal", async (t) => {
  const f = await setup(t);
  f.answers.push({ ok: false, reason: "unknown command" });
  const sent = await f.send("typed");
  assert.deepEqual(f.model.typed, ["typed"]);
  assert.deepEqual(sent.notices, ["CHAT_PROMPT_UNREADABLE"]);
  assert.deepEqual(f.inbox(), []);
});
