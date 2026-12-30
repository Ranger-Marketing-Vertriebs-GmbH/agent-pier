// test-runner-timeout-ms: 300000
// What AgentPier relies on in a real OpenCode 2, with a scripted loopback model
// (tests/helpers/opencode-real.js). Skipped without AGENTPIER_TEST_OPENCODE.
import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { execFileSync } from "node:child_process";
import { oneShot } from "../../server/features/clis/opencode/definition.js";
import { parseAuthStatus } from "../../server/features/clis/opencode/profile.js";
import { run } from "../helpers/cli-contract.js";
import { OTHER_MODEL, VARIANT, realOpenCode } from "../helpers/opencode-real.js";

async function until(check, what, timeout = 30000) {
  for (const deadline = Date.now() + timeout; Date.now() < deadline;) {
    const value = await check();
    if (value) return value;
    await new Promise((resolve) => setTimeout(resolve, 100));
  }
  assert.fail(`timed out waiting for ${what}`);
}

/** The server's events, collected from the moment the stream is open. */
async function follow(t, server) {
  const events = [];
  const controller = new AbortController();
  let opened = false;
  const done = server.client.events({
    onOpen: () => (opened = true),
    onEvent: (event) => events.push(event),
    signal: controller.signal,
  });
  t.after(async () => {
    controller.abort();
    await done;
  });
  await until(() => opened, "the event stream");
  return {
    events,
    of: (type, sessionID) =>
      until(
        () =>
          events.find(
            (event) =>
              event.type === type &&
              (event.data.sessionID ?? event.data.form?.sessionID) === sessionID,
          ),
        type,
      ),
  };
}

async function session(server, body = {}) {
  const { data } = await server.client.post("/api/session", body);
  const at = `/api/session/${data.id}`;
  return {
    id: data.id,
    at,
    get: async (suffix = "") => (await server.client.get(at + suffix)).data,
    prompt: (text, extra) => server.client.post(`${at}/prompt`, { text, ...extra }),
    pending: (kind) =>
      until(async () => (await server.client.get(`${at}/${kind}`)).data[0], kind),
  };
}

test("the server wants its password and keeps a chosen session id", async (t) => {
  const opencode = await realOpenCode(t);
  if (!opencode) return;
  let server = await opencode.serve();

  const status = async (password) => {
    const headers = password
      ? { authorization: `Basic ${btoa(`opencode:${password}`)}` }
      : {};
    return (await fetch(`${server.url}/api/info`, { headers })).status;
  };
  assert.equal(await status(), 401);
  assert.equal(await status("wrong"), 401);
  assert.equal(await status(server.password), 200);
  const info = await server.client.get("/api/info");
  assert.match(info.data.version, /^2\./);

  const id = "ses_agentpierchosen000000000001";
  assert.equal((await session(server, { id, title: "chosen" })).id, id);
  // Sending the same id again returns the session unchanged.
  const again = await server.client.post("/api/session", { id, title: "other" });
  assert.equal(again.data.title, "chosen");

  await server.stop();
  server = await opencode.serve();
  assert.equal((await server.client.get(`/api/session/${id}`)).data.title, "chosen");
});

test("a prompt streams events; history, model switch and interrupt", async (t) => {
  const opencode = await realOpenCode(t);
  if (!opencode) return;
  const server = await opencode.serve();
  const stream = await follow(t, server);
  const chat = await session(server);

  const sent = await chat.prompt("hello");
  assert.equal(sent.status, 200);
  assert.equal(sent.data.payload.text, "hello");
  assert.equal(sent.data.delivery, "steer");
  await stream.of("session.execution.started", chat.id);
  const delta = await stream.of("session.text.delta", chat.id);
  assert.deepEqual(Object.keys(delta.data).sort(), [
    "assistantMessageID",
    "delta",
    "ordinal",
    "sessionID",
  ]);
  await stream.of("session.execution.succeeded", chat.id);
  assert.equal((await chat.get()).outcome, "succeeded");

  const history = await server.client.get(`${chat.at}/message`);
  const types = history.data.map((message) => message.type);
  // Newest first unless `order=asc` is asked.
  assert.equal(types[0], "idle");
  assert.ok(types.indexOf("assistant") < types.indexOf("user"));
  assert.ok(history.cursor, "messages are paged with a cursor");
  const oldest = await server.client.get(`${chat.at}/message?order=asc&limit=1`);
  assert.equal(oldest.data[0].id, history.data.at(-1).id);

  const switched = await server.client.post(`${chat.at}/model`, { model: OTHER_MODEL });
  assert.equal(switched.status, 204);
  await stream.of("session.model.selected", chat.id);
  await chat.prompt("again");
  await until(
    () => opencode.provider.requests.some((r) => r.model === OTHER_MODEL.id),
    "a request with the other model",
  );
  await until(async () => !(await activeIds(server)).includes(chat.id), "idle");
  // The model control lists a model's variants and switches to one.
  const folder = encodeURIComponent(opencode.work);
  const { data: models } = await server.client.get(
    `/api/model?location%5Bdirectory%5D=${folder}`,
  );
  const variants = models.find(({ id }) => id === OTHER_MODEL.id).variants;
  assert.ok(variants.some(({ id }) => id === VARIANT));
  await server.client.post(`${chat.at}/model`, {
    model: { ...OTHER_MODEL, variant: VARIANT },
  });
  assert.equal((await chat.get()).model.variant, VARIANT);

  await chat.prompt("SLOW interrupt me");
  await until(async () => (await activeIds(server)).includes(chat.id), "busy");
  const stopped = await server.client.post(`${chat.at}/interrupt`);
  assert.deepEqual([stopped.status, stopped.data], [200, { interrupted: true }]);
  await until(async () => (await chat.get()).outcome === "interrupted", "the outcome");
});

async function activeIds(server) {
  return Object.keys((await server.client.get("/api/session/active")).data);
}

test("a queued prompt waits in the inbox", async (t) => {
  const opencode = await realOpenCode(t);
  if (!opencode) return;
  const server = await opencode.serve();
  const chat = await session(server);

  await chat.prompt("SLOW first");
  await until(async () => (await activeIds(server)).includes(chat.id), "busy");
  await chat.prompt("second while busy", { delivery: "queue" });
  const queued = await until(
    async () =>
      (await chat.get("/inbox")).find((i) => i.payload.text === "second while busy"),
    "the inbox",
  );
  assert.equal(queued.delivery, "queue");
  // The history reads the messages alone: a prompt is one only once it was delivered.
  const delivered = async () =>
    (await chat.get("/message")).some((message) => message.text === "second while busy");
  assert.equal(await delivered(), false);
  assert.equal((await chat.get("/inbox")).length, 1, "still queued");
  await until(delivered, "the delivery");
  assert.deepEqual(await chat.get("/inbox"), []);
});

// AgentPier tells its own wakes from typed prompts by the id it gave them.
test("a prompt posted with an id enters the inbox under that id", async (t) => {
  const opencode = await realOpenCode(t);
  if (!opencode) return;
  const server = await opencode.serve();
  const stream = await follow(t, server);
  const chat = await session(server);
  const id = "msg_0000000000000000agentpierwake";
  await server.client.post(`${chat.at}/prompt`, { id, text: "hi" });
  const enqueued = await stream.of("session.inbox.enqueued", chat.id);
  assert.equal(enqueued.data.inboxID, id);
});

test("a prompt's id is taken once, also after a restart of the server", async (t) => {
  const opencode = await realOpenCode(t);
  if (!opencode) return;
  let server = await opencode.serve();
  const first = await session(server);
  const id = "msg_taken000000000000000000000";
  const prompts = async (client) =>
    (await client.get(`${first.at}/message?limit=50`)).data.filter(
      ({ type }) => type === "user",
    ).length;
  await first.prompt("only once", { id });
  await until(
    async () => (await first.get("/message?limit=1"))[0]?.type === "idle",
    "idle",
  );
  const asked = opencode.provider.requests.length;
  await first.prompt("only once", { id });
  await server.stop();
  server = await opencode.serve();
  await server.client.post(`${first.at}/prompt`, { text: "only once", id });
  // Long enough for a turn to ask the model.
  await new Promise((resolve) => setTimeout(resolve, 2000));
  assert.equal(await prompts(server.client), 1);
  assert.equal(opencode.provider.requests.length, asked);
});

// What tells two conversations of one name apart (requests/opencode-chat-prompt.js).
test("a title search finds every conversation of the account", async (t) => {
  const opencode = await realOpenCode(t);
  if (!opencode) return;
  const server = await opencode.serve();
  const title = "Größe 100% of same_name";
  const elsewhere = path.join(path.dirname(fs.realpathSync(opencode.work)), "elsewhere");
  fs.mkdirSync(elsewhere);
  const own = await session(server, { title });
  const others = [
    await session(server, { title, location: { directory: elsewhere } }),
    await session(server, { title, parentID: own.id }),
    await session(server, { title }),
  ];
  const archived = await fetch(`${server.url}/api/session/${others[2].id}`, {
    method: "PATCH",
    headers: {
      authorization: `Basic ${btoa(`opencode:${server.password}`)}`,
      "content-type": "application/json",
    },
    body: JSON.stringify({ archived: true }),
  });
  assert.ok(archived.ok);
  assert.ok((await others[2].get()).time.archived);
  await session(server, { title: "Another" });
  const query = new URLSearchParams({ search: title.slice(0, 36), limit: 200 });
  const { data } = await server.client.get(`/api/session?${query}`);
  assert.deepEqual(
    data.map(({ id }) => id).sort(),
    [own, ...others].map(({ id }) => id).sort(),
  );
});

test("permission and question requests are answered over the API", async (t) => {
  const opencode = await realOpenCode(t, {
    config: { permissions: [{ action: "*", resource: "*", effect: "ask" }] },
  });
  if (!opencode) return;
  const server = await opencode.serve();
  const stream = await follow(t, server);
  const chat = await session(server);
  const target = path.join(opencode.work, "allowed.txt");

  await chat.prompt('TOOL:shell {"command":"echo ok > allowed.txt","description":"w"}');
  const permission = await chat.pending("permission");
  assert.equal(permission.action, "shell");
  assert.deepEqual(permission.resources, ["echo ok > allowed.txt"]);
  assert.equal((await stream.of("permission.asked", chat.id)).data.id, permission.id);
  assert.equal(fs.existsSync(target), false);
  const allowed = await server.client.post(
    `${chat.at}/permission/${permission.id}/reply`,
    { decision: "once" },
  );
  assert.equal(allowed.status, 204);
  await stream.of("session.execution.succeeded", chat.id);
  assert.equal(fs.readFileSync(target, "utf8"), "ok\n");
  assert.equal((await stream.of("permission.replied", chat.id)).data.reply, "once");

  const questions = [
    {
      question: "Pick one",
      header: "Pick",
      options: [
        { label: "A", description: "a" },
        { label: "B", description: "b" },
      ],
    },
  ];
  await chat.prompt(`TOOL:question ${JSON.stringify({ questions })}`);
  // The question tool asks for permission first under an `ask` rule.
  const asked = await chat.pending("permission");
  await server.client.post(`${chat.at}/permission/${asked.id}/reply`, {
    decision: "once",
  });
  const form = await chat.pending("form");
  assert.equal(form.fields[0].key, "q0");
  assert.deepEqual(
    form.fields[0].options.map((option) => option.value),
    ["A", "B"],
  );
  assert.equal((await stream.of("form.created", chat.id)).data.form.id, form.id);
  const answered = await server.client.post(`${chat.at}/form/${form.id}/reply`, {
    answer: { q0: "A" },
  });
  assert.equal(answered.status, 204);
  await stream.of("form.replied", chat.id);
  await until(
    () => opencode.provider.requests.some((r) => r.text.includes('"Pick one"="A"')),
    "the answer at the model",
  );
});

test("no one-shot AgentPier runs leaves a background service behind", async (t) => {
  const opencode = await realOpenCode(t);
  if (!opencode) return;
  const one = async (args) => {
    const result = await run(opencode.bin, args, opencode.env);
    assert.equal(result.code, 0, `${args.join(" ")}: ${result.text}`);
    return result;
  };

  const signedIn = await one(oneShot.authStatus);
  assert.equal(parseAuthStatus(signedIn.stdout, "", 0), "unauthenticated");
  assert.deepEqual(JSON.parse((await one(oneShot.sessionList)).stdout), []);
  const turn = await one(oneShot.run(["--auto", "hello"]));
  assert.match(turn.text, /SPIKE-OK/);
  const source = path.join(opencode.home, "plugin-source");
  fs.mkdirSync(source);
  fs.writeFileSync(
    path.join(source, "package.json"),
    JSON.stringify({ name: "ap-probe-plugin", version: "1.0.0", main: "index.js" }),
  );
  fs.writeFileSync(path.join(source, "index.js"), "export default {};\n");
  const git = (...args) => execFileSync("git", ["-C", source, ...args]);
  git("init", "-q");
  git("add", ".");
  git("-c", "user.name=probe", "-c", "user.email=probe@localhost", "commit", "-qm", "x");
  await one(oneShot.pluginAdd(`git+file://${source}`));

  const files = fs.readdirSync(opencode.home, { recursive: true });
  assert.ok(files.some((file) => file.endsWith("opencode.db")));
  assert.deepEqual(
    files.filter((file) => path.basename(file) === "service.json"),
    [],
  );
});

test("two homes serve side by side", async (t) => {
  const first = await realOpenCode(t);
  if (!first) return;
  const second = await realOpenCode(t);
  const one = await first.serve();
  const two = await second.serve();
  assert.notEqual(one.url, two.url);

  const mine = await session(one, { title: "first" });
  const theirs = await session(two, { title: "second" });
  const ids = async (server) =>
    (await server.client.get("/api/session")).data.map((entry) => entry.id);
  assert.deepEqual(await ids(one), [mine.id]);
  assert.deepEqual(await ids(two), [theirs.id]);
  const crossed = await fetch(`${two.url}/api/info`, {
    headers: { authorization: `Basic ${btoa(`opencode:${one.password}`)}` },
  });
  assert.equal(crossed.status, 401);
});
