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
import { nativeChannelAcceptance } from "../../server/application/chat-delivery-wiring.js";
import { chatDeliveryCopy } from "../../server/lib/i18n/de/chat-delivery.js";
import { ChatDelivery } from "../../server/features/chat/chat-delivery.js";
import { openCodeClient } from "../../server/features/clis/opencode/server-client.js";
import { nativePushValue } from "../../server/features/requests/native-push.js";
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
  await client.post("/api/session", { id: OWN, title: "Mine" });
  server.sessions.get(OWN).info.title = "Mine";
  let title = "OC | Mine";
  let hears = true;
  const reported = [];
  const channel = {
    activity() {},
    tasks() {},
    preparing() {},
    streamEnd() {},
    prompt: (event) => {
      reported.push(event);
      if (hears) nativeChannelAcceptance("one", nativePushValue(event), () => delivery);
    },
  };
  let switched = async () => true;
  const stop = followOpenCode({
    client,
    channel,
    sessionId: OWN,
    directory: root,
    onSession: (id) => switched(id),
  });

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
    screen: () => ({ raw, pane: { ...frame.pane, title } }),
    paste: (text) => model.typed.push(text),
    insert: (text) => model.typed.push(text),
    key: (name) => model.keys.push(name),
  };
  const manager = claudeModelManager(model, session);
  manager.directory = path.join(root, "sessions");
  manager.chatInputTiming = { timeoutMs: 50, settleMs: 1 };
  const answers = [];
  let asking = false;
  const commands = {
    connected: () => true,
    async send(_id, { name, params }) {
      const scripted = answers.shift();
      if (scripted instanceof Error) throw scripted;
      if (scripted && scripted !== "lost") return scripted;
      let answer;
      try {
        answer = { ok: true, data: await channel.onCommand(name, params) };
      } catch (error) {
        answer = { ok: false, reason: error.message };
      }
      if (scripted === "lost") throw Error("timeout");
      return answer;
    },
  };
  const create = () =>
    new ChatDelivery({
      dataDir: root,
      sessions: {
        get: async () => session,
        withChatInput: (id, operation) => chat.withChatInput(manager, id, operation),
      },
      requests: {
        list: async () => ({ requests: asking ? [{ id: "open" }] : [] }),
        hasPending: () => asking,
        commands,
      },
      models: { guardInput: () => {} },
      retryMs: 20,
    });
  let delivery = create();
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
    /** The terminal's title, by which the terminal UI names the open conversation. */
    call: (next) => (title = next),
    /** Another conversation of the account. */
    async other(id, info) {
      await client.post("/api/session", { id });
      return Object.assign(server.sessions.get(id).info, info);
    },
    /** How the launch learns whether it may follow a conversation the user opened. */
    onSwitch: (next) => (switched = next),
    /** Whether a request of the CLI waits for the owner. */
    ask: (next) => (asking = next),
    /** AgentPier misses what the launch reports from now on. */
    miss: () => (hears = false),
    restart: () => (delivery = create()),
    settled: (deliveryId) => delivery.settled("one", deliveryId, { timeoutMs: 2000 }),
    recover: (sent, text, mode = "retry") =>
      delivery.recover("one", sent.deliveryId, {
        attemptId: randomUUID(),
        expectedAttemptId: sent.attemptId,
        deliveryScope: scope,
        text,
        mode,
      }),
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
  assert.match(id, /^msg_[0-9a-f]{32}$/);
  // As the terminal UI: with the agent and model it shows.
  assert.equal(f.info().agent, "build");
  assert.deepEqual(f.info().model, { providerID: "spike", id: "spike-model" });
  await f.send("next");
  const posts = f.server.requests.filter(({ method }) => method === "POST").slice(1);
  assert.deepEqual(
    posts.map(({ path: route }) => route.split("/").at(-1)),
    ["agent", "model", "prompt", "prompt"],
  );
  // No one typed them, so each confirms only the message it names.
  const events = () => f.reported.filter(({ type }) => type === "prompt");
  while (events().length < 2) await new Promise((resolve) => setTimeout(resolve, 5));
  assert.deepEqual(
    events().map(({ promptId, textHash }) => [promptId, textHash]),
    f.inbox().map((item) => [item.id, undefined]),
  );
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

test("a conversation the screen does not show gets nothing, neither agent nor model", async (t) => {
  const f = await setup(t);
  await f.other("ses_b", { title: "Other", agent: "build" });
  await f.other("ses_child", { title: "Twin", parentID: "ses_b" });
  const long = "A title that is longer than the terminal shows of it";
  await f.other("ses_long", { title: `${long}, the other` });
  f.info().agent = "plan";
  const requests = () =>
    f.server.requests.filter(({ method }) => method === "POST").length;
  const before = requests();
  for (const [title, shown] of [
    // `/sessions` to a conversation that was seen before: the server hears nothing.
    ["Mine", "OC | Other"],
    // The start screen, a conversation without a title, titles turned off.
    ["Mine", "OpenCode"],
    [undefined, "OpenCode"],
    ["Mine", ""],
    // Two conversations of one name.
    ["Twin", "OC | Twin"],
    [long, `OC | ${long.slice(0, 37)}…`],
  ]) {
    f.info().title = title;
    f.call(shown);
    f.model.typed.length = 0;
    const sent = await f.send("typed");
    assert.deepEqual(f.model.typed, ["typed"], shown);
    assert.deepEqual(sent.notices, ["CHAT_PROMPT_UNREADABLE"]);
  }
  assert.deepEqual([requests(), f.info().agent, f.inbox()], [before, "plan", []]);
  // A long title is as good as a short one when it is the only such.
  f.info().title = `Größe: ${long}`;
  f.call(`OC | ${f.info().title.slice(0, 37)}…`);
  assert.equal((await f.send("direct")).status, "accepted");
  assert.equal(f.inbox().length, 1);
});

test("a switch the launch is still looking at counts", async (t) => {
  const f = await setup(t);
  await f.other("ses_b", { title: "Other" });
  let answer;
  const asked = new Promise((resolve) =>
    f.onSwitch(() => {
      resolve();
      return new Promise((done) => (answer = done));
    }),
  );
  f.server.emit("session.viewed", { sessionID: "ses_b" });
  await asked;
  const sending = f.send("typed");
  setTimeout(() => answer(true), 100);
  await sending;
  assert.deepEqual(f.model.typed, ["typed"]);
  assert.deepEqual(f.inbox(), []);
});

test("an unclear answer is asked again and never sends twice", async (t) => {
  const f = await setup(t);
  f.answers.push(Error("timeout"));
  assert.equal((await f.send("once")).status, "accepted");
  assert.equal(f.inbox().length, 1);
  // Taken, and the second answer says so without another prompt.
  f.answers.push("lost");
  assert.equal((await f.send("taken")).status, "accepted");
  f.server.failing.add(`/api/session/${OWN}/prompt`);
  f.server.failing.add(`/api/session/${OWN}/inbox`);
  const sent = await f.send("unknown");
  assert.deepEqual([sent.status, sent.pasted], ["uncertain", false]);
  assert.equal(f.inbox().length, 2);
  assert.deepEqual(f.model.typed, []);
});

test("the server's event confirms a message whose answer got lost", async (t) => {
  const f = await setup(t);
  f.answers.push("lost", Error("timeout"));
  const sent = await f.send("lost");
  assert.equal((await f.settled(sent.deliveryId)).status, "accepted");
  // It names the one message, not another with the same text.
  f.miss();
  f.answers.push("lost", Error("timeout"));
  assert.equal((await f.send("lost")).status, "uncertain");
  assert.equal(f.inbox().length, 2);
});

test("a new delivery of an unclear message asks the server, also after a restart", async (t) => {
  const f = await setup(t);
  f.miss();
  f.info().agent = "plan";
  f.answers.push("lost", Error("timeout"));
  const taken = await f.send("taken");
  assert.equal(taken.status, "uncertain");
  f.restart();
  const check = await f.recover(taken, "taken", "check");
  assert.deepEqual([check.status, check.recovery.action], ["uncertain", "none"]);
  // Whatever the screen shows by now, and whatever was picked since.
  f.info().agent = "plan";
  f.call("OC | Other");
  const again = await f.recover(taken, "taken");
  assert.deepEqual([again.status, again.recovery.action], ["accepted", "resent"]);
  assert.deepEqual([f.inbox().length, f.info().agent], [1, "plan"]);

  // One that never arrived is sent once the conversation is open, and never typed.
  f.call("OC | Mine");
  f.answers.push(Error("timeout"), Error("timeout"));
  const gone = await f.send("gone");
  assert.equal(gone.status, "uncertain");
  f.restart();
  f.call("OC | Other");
  const blocked = await f.recover(gone, "gone");
  assert.deepEqual([blocked.status, blocked.recovery.action], ["uncertain", "blocked"]);
  assert.equal(blocked.recovery.reason, chatDeliveryCopy.recoveryMissing);
  f.call("OC | Mine");
  // A failing server does not say whether it has the message.
  f.server.failing.add(`/api/session/${OWN}/inbox`);
  const unknown = await f.recover({ ...gone, attemptId: blocked.attemptId }, "gone");
  assert.equal(unknown.recovery.reason, chatDeliveryCopy.recoveryUncertain);
  f.server.failing.clear();
  const sent = await f.recover({ ...gone, attemptId: unknown.attemptId }, "gone");
  assert.deepEqual([sent.status, sent.recovery.action], ["accepted", "resent"]);
  assert.deepEqual(
    f.inbox().map(({ payload }) => payload.text),
    ["taken", "gone"],
  );
  assert.deepEqual(f.model.typed, []);
});

test("a new delivery overtakes neither an open request nor held messages", async (t) => {
  const f = await setup(t);
  f.miss();
  f.answers.push("lost", Error("timeout"));
  const taken = await f.send("taken");
  f.answers.push(Error("timeout"), Error("timeout"));
  let gone = await f.send("gone");
  const retry = async () => {
    const { attemptId, status, recovery } = await f.recover(gone, "gone");
    gone = { ...gone, attemptId };
    return [status, recovery.reason];
  };
  f.ask(true);
  const held = await f.send("held");
  assert.deepEqual([held.status, held.waiting], ["pending", "request"]);
  assert.deepEqual(await retry(), ["uncertain", chatDeliveryCopy.recoveryMissingQueued]);
  await f.cancel(held.deliveryId);
  assert.deepEqual(await retry(), ["uncertain", chatDeliveryCopy.recoveryMissingRequest]);
  // One the server has is confirmed all the same.
  assert.equal((await f.recover(taken, "taken")).status, "accepted");
  assert.equal(f.inbox().length, 1);
  f.ask(false);
  assert.deepEqual(await retry(), ["accepted", chatDeliveryCopy.recoveryTaken]);
  assert.equal(f.inbox().length, 2);
  assert.deepEqual(f.model.typed, []);
});

test("a message that never left goes to the terminal", async (t) => {
  const f = await setup(t);
  const down = () => Object.assign(Error("down"), { unsent: true });
  f.answers.push(down(), down());
  await f.send("typed");
  assert.deepEqual(f.model.typed, ["typed"]);
  f.answers.push(Error("timeout"), down());
  assert.equal((await f.send("unclear")).status, "uncertain");
  assert.deepEqual(f.model.typed, ["typed"]);
});

test("a launch from before the command leaves the message to the terminal", async (t) => {
  const f = await setup(t);
  f.answers.push({ ok: false, reason: "unknown command" });
  const sent = await f.send("typed");
  assert.deepEqual(f.model.typed, ["typed"]);
  assert.deepEqual(sent.notices, ["CHAT_PROMPT_UNREADABLE"]);
  assert.deepEqual(f.inbox(), []);
});
