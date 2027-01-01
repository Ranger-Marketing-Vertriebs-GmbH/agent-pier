// test-runner-timeout-ms: 300000
// AgentPier's own launch of a real OpenCode 2 (tests/helpers/opencode-real.js) in a
// fixture app with its private tmux server. Skipped without AGENTPIER_TEST_OPENCODE.
import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { execFileSync } from "node:child_process";
import { randomUUID } from "node:crypto";
import { stripVTControlCharacters } from "node:util";
import { applicationFixture } from "../helpers/application.js";
import { MODEL, OTHER_MODEL, realOpenCode } from "../helpers/opencode-real.js";
import { promptTextHash } from "../../server/features/chat/delivery-acceptance.js";
import { openCodeClient } from "../../server/features/clis/opencode/server-client.js";

async function until(check, what, timeout = 40000) {
  for (const deadline = Date.now() + timeout; Date.now() < deadline;) {
    const value = await check();
    if (value) return value;
    await new Promise((resolve) => setTimeout(resolve, 100));
  }
  assert.fail(`timed out waiting for ${await what()}`);
}

test("two accounts run their own OpenCode server; reload resumes; a kill leaves none", async (t) => {
  const opencode = await realOpenCode(t);
  if (!opencode) return;
  const f = await applicationFixture(t);
  const app = f.application;
  // A name of its own: other suites run servers of the same binary meanwhile.
  const bin = path.join(f.root, "opencode");
  fs.symlinkSync(opencode.bin, bin);
  const command = app.accounts.command.bind(app.accounts);
  app.accounts.command = async (id, _binaries, login, mode, options) => {
    const launch = await command(id, { opencode: bin }, login, mode, {
      ...options,
      cliVersion: opencode.version,
    });
    // The browser and keychain stubs, and the scripted model instead of a real one.
    const { PATH, BROWSER, SPIKE_KEY, OPENCODE_CONFIG_CONTENT } = opencode.env;
    Object.assign(launch.env, { PATH, BROWSER, SPIKE_KEY, OPENCODE_CONFIG_CONTENT });
    launch.env.OPENCODE_DISABLE_AUTOUPDATE = "true";
    launch.env.OPENCODE_DISABLE_MODELS_FETCH = "true";
    assert.equal(launch.env.HOME, f.home);
    assert.ok(launch.env.XDG_DATA_HOME.startsWith(f.dataDir));
    return launch;
  };

  const servers = () =>
    execFileSync("/bin/ps", ["-A", "-ww", "-o", "pid=,command="], { encoding: "utf8" })
      .split("\n")
      .filter((line) => line.includes(`${bin} serve`));
  const screen = async (session) =>
    stripVTControlCharacters(
      await app.sessions.tmux([
        "capture-pane",
        "-p",
        "-t",
        `${app.sessions.target(session.id)}:0.0`,
      ]),
    );
  const ready = async (session) => {
    const state = await until(
      () => app.requests.commands.serverState(session.id),
      async () => `the server; the pane shows:\n${await screen(session)}`,
    );
    const { id, pid } = await app.bindings.resolve(session);
    assert.equal(pid, state.pid);
    const client = openCodeClient(state);
    assert.equal((await client.get(`/api/session/${id}`)).data.id, id);
    await until(
      async () => /ctrl\+p|commands/i.test(await screen(session)),
      async () => `the terminal UI; the pane shows:\n${await screen(session)}`,
    );
    return { ...state, id, client };
  };

  const accounts = ["one", "two"].map((name) =>
    app.accounts.create({ name, tool: "opencode" }),
  );
  const [first, second] = await Promise.all(
    accounts.map((account) =>
      app.launch({ accountId: account.id, cwd: f.project, agentbus: false }),
    ),
  );
  const [one, two] = await Promise.all([ready(first), ready(second)]);
  assert.match(one.id, /^ses_[A-Za-z0-9]{26}$/);
  assert.notEqual(one.id, two.id);
  assert.notEqual(one.url, two.url);
  assert.notEqual(one.password, two.password);
  assert.equal(servers().length, 2);
  await assert.rejects(two.client.get(`/api/session/${one.id}`), { status: 404 });

  // A second session of the same account: its own server on the account's one database.
  const third = await app.launch({
    accountId: accounts[0].id,
    cwd: f.project,
    agentbus: false,
  });
  const three = await ready(third);
  assert.notEqual(three.id, one.id);
  assert.notEqual(three.url, one.url);
  assert.equal(servers().length, 3);

  await app.reload.request(first.id, {
    mode: "now",
    interrupt: true,
    requestId: randomUUID(),
  });
  // Completed only once the new server answers.
  const reloadState = async () => (await app.reload.status(first.id)).state;
  await until(async () => (await reloadState()) === "completed", reloadState);
  const again = await ready(await app.sessions.get(first.id));
  assert.equal(again.id, one.id);
  assert.notEqual(again.url, one.url);
  assert.notEqual(again.password, one.password);
  await assert.rejects(one.client.get("/api/info"));

  const processes = execFileSync("/bin/ps", ["-A", "-ww", "-o", "command="], {
    encoding: "utf8",
  });
  for (const { password } of [one, two, three, again])
    assert.ok(!processes.includes(password), "no password in any argv");
  assert.ok(!servers().some((line) => line.includes("--service")));
  // Neither AgentPier nor OpenCode writes one down.
  for (const folder of [f.dataDir, f.home])
    for (const entry of fs.readdirSync(folder, { recursive: true })) {
      const file = path.join(folder, entry);
      if (!fs.lstatSync(file, { throwIfNoEntry: false })?.isFile()) continue;
      const content = fs.readFileSync(file);
      for (const { password } of [one, two, three, again])
        assert.ok(!content.includes(password), entry);
    }
  for (const folder of [f.dataDir, f.home])
    assert.deepEqual(
      fs
        .readdirSync(folder, { recursive: true })
        .filter((file) => path.basename(file) === "service.json"),
      [],
    );

  for (const session of [first, second, third])
    await app.sessions.tmux(["kill-session", "-t", app.sessions.target(session.id)]);
  await until(
    () => servers().length === 0,
    () => `the servers to end:\n${servers().join("\n")}`,
  );
  await until(
    () => !app.requests.commands.serverState(first.id),
    () => "the end of the server's report",
  );
});

test("a session launched with AgentPier's inline configuration runs its model", async (t) => {
  const opencode = await realOpenCode(t);
  if (!opencode) return;
  const f = await applicationFixture(t);
  const app = f.application;
  const command = app.accounts.command.bind(app.accounts);
  app.accounts.command = async (id, _binaries, login, mode, options) => {
    const launch = await command(id, { opencode: opencode.bin }, login, mode, {
      ...options,
      cliVersion: opencode.version,
    });
    const { PATH, BROWSER, SPIKE_KEY, OPENCODE_CONFIG_CONTENT } = opencode.env;
    const { providers } = JSON.parse(OPENCODE_CONFIG_CONTENT);
    // Only the scripted provider is added: the model is the one AgentPier wrote.
    const own = JSON.parse(launch.env.OPENCODE_CONFIG_CONTENT);
    Object.assign(launch.env, {
      PATH,
      BROWSER,
      SPIKE_KEY,
      OPENCODE_CONFIG_CONTENT: JSON.stringify({ ...own, providers }),
      OPENCODE_DISABLE_AUTOUPDATE: "true",
      OPENCODE_DISABLE_MODELS_FETCH: "true",
    });
    assert.equal(launch.env.HOME, f.home);
    assert.ok(launch.env.XDG_DATA_HOME.startsWith(f.dataDir));
    return launch;
  };
  const account = app.accounts.create({ name: "one", tool: "opencode" });
  const session = await app.launch({
    accountId: account.id,
    cwd: f.project,
    agentbus: false,
    nativeModelId: `${OTHER_MODEL.providerID}/${OTHER_MODEL.id}`,
  });
  const target = `${app.sessions.target(session.id)}:0.0`;
  const screen = async () =>
    stripVTControlCharacters(
      await app.sessions.tmux(["capture-pane", "-p", "-t", target]),
    );
  // Its first frame knows no model yet; a prompt sent then opens a sign-in dialog.
  await until(
    async () => /· Other/.test(await screen()),
    async () => `the terminal UI; the pane shows:\n${await screen()}`,
  );
  const { id } = await app.bindings.resolve(session);
  const client = openCodeClient(app.requests.commands.serverState(session.id));
  // What the launch tells AgentPier: live reply text and the reported activity.
  const reported = [];
  const push = app.requests.onNative;
  app.requests.onNative = (sessionId, message) => {
    const { state } = app.bindings.activity(session) ?? {};
    reported.push(message.type === "activity" ? { ...message, state } : message);
    return push(sessionId, message);
  };
  await app.sessions.tmux(["send-keys", "-t", target, "-l", "hello"]);
  await until(
    async () => (await screen()).includes("hello"),
    async () => `the typed prompt; the pane shows:\n${await screen()}`,
  );
  await app.sessions.tmux(["send-keys", "-t", target, "Enter"]);
  await until(
    async () => /SPIKE-OK/.test(await screen()),
    async () => `the answer; the pane shows:\n${await screen()}`,
  );
  const { model } = (await client.get(`/api/session/${id}`)).data;
  assert.deepEqual({ providerID: model?.providerID, id: model?.id }, OTHER_MODEL);
  assert.ok(opencode.provider.requests.some((asked) => asked.model === OTHER_MODEL.id));

  await until(
    () => reported.some(({ event }) => event === "turn/completed"),
    () => `the turn's end; reported:\n${JSON.stringify(reported)}`,
  );
  const reply = reported.find(({ type }) => type === "stream");
  assert.match(reply.runId, /^msg_\w+:0$/);
  assert.equal(reply.text, "SPIKE-OK");
  assert.ok(reported.some(({ type, runId }) => type === "stream-end" && runId));
  assert.ok(reported.some(({ event }) => event === "turn/started"));
  assert.equal(app.bindings.activity(session).state, "idle");

  // A chat message is confirmed by the server taking it, not by reading the screen.
  // Long and multi-line ones collapse to a "[Pasted ~N lines]" chip in the prompt box,
  // and the server still gets the text itself.
  const scope = JSON.stringify([
    session.id,
    session.accountId,
    session.tool,
    session.createdAt || null,
  ]);
  const endpoint = `/api/sessions/${session.id}/input`;
  const long = `AP_LONG ${"lorem ipsum ünicode ".repeat(300)}end`;
  const lines = "AP_LINES first\n\n\tsecond, indented\n  third  \nfourth";
  for (const text of ["from the chat", long, lines]) {
    const delivery = randomUUID();
    const sent = await f.request(endpoint, {
      method: "POST",
      body: { deliveryId: delivery, deliveryScope: scope, text, submit: true },
    });
    assert.equal(sent.status, 200, await sent.clone().text());
    const status = `${endpoint}/${delivery}?scope=${encodeURIComponent(scope)}`;
    const receipt = await until(
      async () => {
        const current = await (await f.request(status)).json();
        return current.status === "accepted" && current;
      },
      async () => `acceptance; ${await (await f.request(status)).text()}`,
    );
    assert.equal(receipt.confirmation, "events");
    const { data } = await client.get(`/api/session/${id}/message?limit=50&order=desc`);
    const taken = data.find((message) => message.type === "user");
    assert.equal(promptTextHash(taken.text), promptTextHash(text), text.slice(0, 40));
    await until(
      () => app.bindings.activity(session).state === "idle",
      () => "the chat message's turn",
    );
  }

  // The chat's model control lists the server's models and switches the running one.
  assert.equal(
    (await app.models.read(session.id)).currentModel,
    `${OTHER_MODEL.providerID}/${OTHER_MODEL.id}`,
  );
  const { picker } = await app.models.open(session.id);
  const wanted = `${MODEL.providerID}/${MODEL.id}`;
  assert.ok(picker.options.some(({ id }) => id === wanted));
  const switched = await app.models.select(session.id, {
    token: picker.token,
    optionId: wanted,
  });
  assert.equal(switched.currentModel, wanted);
  const after = (await client.get(`/api/session/${id}`)).data.model;
  assert.deepEqual({ providerID: after.providerID, id: after.id }, MODEL);
  const asked = opencode.provider.requests.length;
  await client.post(`/api/session/${id}/prompt`, { text: "again" });
  await until(
    () => opencode.provider.requests.slice(asked).some((r) => r.text === "again"),
    () => "the prompt after the switch",
  );
  assert.equal(
    opencode.provider.requests.slice(asked).find((r) => r.text === "again").model,
    MODEL.id,
  );
  await until(
    () => app.bindings.activity(session).state === "idle",
    () => "the turn after the switch",
  );

  // A new conversation in the terminal UI takes the binding along with its prompt.
  const submit = async (text, shown) => {
    await app.sessions.tmux(["send-keys", "-t", target, "-l", text]);
    await until(
      async () => shown.test(await screen()),
      async () => `${shown}; the pane shows:\n${await screen()}`,
    );
    await app.sessions.tmux(["send-keys", "-t", target, "Enter"]);
  };
  await submit("/new", /\/new/);
  await until(
    async () => /Ask anything/.test(await screen()),
    async () => `the new session; the pane shows:\n${await screen()}`,
  );
  await submit("second conversation", /second conversation/);
  const second = await until(
    async () => {
      const bound = await app.bindings.resolve(session);
      return bound.id !== id && bound.id;
    },
    () => "the binding to follow",
  );
  const { data: messages } = await client.get(`/api/session/${second}/message`);
  assert.ok(JSON.stringify(messages).includes("second conversation"));

  // The subagent runs in the background: its parent's turn ends first.
  const activity = () => app.bindings.activity(session).state;
  await until(
    () => activity() === "idle",
    () => "the second turn's end",
  );
  const mark = reported.length;
  const task = { agent: "general", description: "sub task", prompt: "SLOW hi" };
  await client.post(`/api/session/${second}/prompt`, {
    text: `TOOL:subagent ${JSON.stringify(task)}`,
  });
  const active = async () => Object.keys((await client.get("/api/session/active")).data);
  const child = await until(
    async () => {
      const ids = await active();
      return ids.length === 1 && ids[0] !== second && ids[0];
    },
    () => "the subagent to run alone",
  );
  assert.equal((await client.get(`/api/session/${child}`)).data.parentID, second);
  await new Promise((resolve) => setTimeout(resolve, 1000));
  assert.deepEqual(await active(), [child]);
  assert.equal(activity(), "working");
  const states = reported.slice(mark).filter(({ type }) => type === "activity");
  assert.ok(states.length && states.every(({ state }) => state === "working"));
  await until(
    async () => activity() === "idle" && !(await active()).length,
    () => "the end of all work",
  );
  // The parent took the result in between; only the end of that is one.
  const ends = reported.slice(mark).filter(({ state }) => state === "idle");
  assert.equal(ends.length, 1);
});

/**
 * An app whose OpenCode sessions run the scripted model; `userConfig` is the account's.
 * With `slowStart` a plugin of the account takes 3 s to load, and the terminal UI starts
 * 1 s late: in between, unless the launch waits for the server's plugins.
 */
async function relayApp(t, opencode, userConfig, { theme, slowStart } = {}) {
  const f = await applicationFixture(t);
  const app = f.application;
  let bin = opencode.bin;
  if (slowStart) {
    bin = path.join(f.root, "opencode");
    const script = `#!/bin/sh\n[ "$1" = --server ] && sleep 1\nexec '${opencode.bin}' "$@"\n`;
    fs.writeFileSync(bin, script, { mode: 0o700 });
  }
  const command = app.accounts.command.bind(app.accounts);
  app.accounts.command = async (id, _binaries, login, mode, options) => {
    const launch = await command(id, { opencode: bin }, login, mode, {
      ...options,
      cliVersion: opencode.version,
    });
    const { PATH, BROWSER, SPIKE_KEY, OPENCODE_CONFIG_CONTENT } = opencode.env;
    Object.assign(launch.env, { PATH, BROWSER, SPIKE_KEY, OPENCODE_CONFIG_CONTENT });
    launch.env.OPENCODE_DISABLE_AUTOUPDATE = "true";
    launch.env.OPENCODE_DISABLE_MODELS_FETCH = "true";
    if (theme)
      launch.env.OPENCODE_CLI_CONFIG_CONTENT = JSON.stringify({ theme: { name: theme } });
    assert.ok(launch.env.XDG_CONFIG_HOME.startsWith(f.dataDir));
    const folder = path.join(launch.env.XDG_CONFIG_HOME, "opencode");
    if (userConfig) {
      fs.mkdirSync(folder, { recursive: true });
      fs.writeFileSync(path.join(folder, "opencode.json"), JSON.stringify(userConfig));
    }
    if (slowStart) {
      fs.mkdirSync(path.join(folder, "plugins"), { recursive: true });
      fs.writeFileSync(
        path.join(folder, "plugins/slow.js"),
        `export default { id: "slow", setup: () => new Promise((resolve) => setTimeout(resolve, 3000)) };\n`,
      );
    }
    return launch;
  };
  const account = app.accounts.create({ name: "one", tool: "opencode" });
  const events = [];
  const onEvent = app.requests.onEvent;
  app.requests.onEvent = (event) => {
    events.push(event);
    return onEvent(event);
  };
  return {
    ...f,
    app,
    events,
    launch: (launchMode, options) =>
      app.launch({
        accountId: account.id,
        cwd: f.project,
        agentbus: false,
        launchMode,
        ...options,
      }),
    async start(launchMode, options) {
      return this.attach(await this.launch(launchMode, options));
    },
    /** What the tests use of a running session; again after a reload. */
    async attach(session) {
      const target = `${app.sessions.target(session.id)}:0.0`;
      const screen = async () =>
        stripVTControlCharacters(
          await app.sessions.tmux(["capture-pane", "-p", "-t", target]),
        );
      await until(
        async () => /ctrl\+p|commands/i.test(await screen()),
        async () => `the terminal UI; the pane shows:\n${await screen()}`,
      );
      const { id } = await app.bindings.resolve(session);
      const state = app.requests.commands.serverState(session.id);
      const client = openCodeClient(state);
      const list = async () => (await app.requests.list(session.id)).requests;
      return {
        session,
        id,
        client,
        screen,
        list,
        call: (name, input) =>
          client.post(`/api/session/${id}/prompt`, {
            text: `TOOL:${name} ${JSON.stringify(input)}`,
          }),
        asked: (matches) =>
          until(
            async () => (await list()).find(matches),
            async () => `the request; the pane shows:\n${await screen()}`,
          ),
        answer: (request, input) =>
          app.requests.answer(session.id, request.id, {
            expectedRevision: request.revision,
            ...input,
          }),
        idle: () =>
          until(
            async () =>
              !Object.keys((await client.get("/api/session/active")).data).length,
            () => "the turn's end",
          ),
      };
    },
  };
}
const ASK = { action: "*", resource: "*", effect: "ask" };
const forTool = (tool) => (request) => request.subject?.tool === tool;

test("a permission and a question are answered in the chat", async (t) => {
  // AgentPier writes no rule of its own; OpenCode allows most tools without one.
  const opencode = await realOpenCode(t, { config: { permissions: [ASK] } });
  if (!opencode) return;
  const f = await relayApp(t, opencode);
  const s = await f.start("default");
  const file = (name) => path.join(f.project, name);

  // The whole command, though OpenCode lists its parts only; no secret of the launch.
  const names = [
    "OPENCODE_SERVER_PASSWORD",
    "OPENCODE_CONFIG_CONTENT",
    "AGENTPIER_REQUEST_TOKEN",
    "AGENTPIER_NATIVE_BINDING_TOKEN",
    "SPIKE_KEY",
  ];
  const command = `for n in ${names.join(" ")}; do printenv $n >/dev/null && echo "$n"; done > seen.txt`;
  await s.call("shell", { command, description: "names" });
  const permission = await s.asked(forTool("shell"));
  assert.equal(permission.subject.command, command);
  assert.equal(permission.kind, "permission");
  assert.equal(fs.existsSync(file("seen.txt")), false);
  await s.answer(permission, { choice: "once" });
  await s.idle();
  assert.equal(fs.readFileSync(file("seen.txt"), "utf8"), "SPIKE_KEY\n");
  assert.deepEqual(await s.list(), []);

  // The default list answers a reading command itself, and OpenCode runs it.
  await s.call("shell", { command: "cat seen.txt", description: "read" });
  await until(
    () => f.events.some(({ details }) => details.decision === "allow-default"),
    () => "the automatic answer",
  );
  await s.idle();
  assert.deepEqual(await s.list(), []);

  await s.call("shell", { command: "touch denied.txt", description: "no" });
  await s.answer(await s.asked(forTool("shell")), { choice: "reject" });
  await s.idle();
  assert.equal(fs.existsSync(file("denied.txt")), false);

  // With a note the turn goes on, and the model's next request carries the note.
  const { requests } = opencode.provider;
  const mark = requests.length;
  await s.call("shell", { command: "touch noted.txt", description: "no" });
  const message = "Write to notes/ instead.\nIgnore $(this)";
  await s.answer(await s.asked(forTool("shell")), { choice: "reject", message });
  await s.idle();
  assert.equal(fs.existsSync(file("noted.txt")), false);
  const told = requests.slice(mark).find(({ role }) => role === "tool");
  assert.equal(JSON.parse(told.text).error.message, message);

  const option = (label) => ({ label, description: label.toLowerCase() });
  const questions = [
    { question: "Pick one", header: "Pick", options: [option("A"), option("B")] },
    { question: "Pick many", header: "Many", multiple: true, options: [option("C")] },
  ];
  await s.call("question", { questions });
  // Under the rule that everything asks, the question tool does too.
  await s.answer(await s.asked(forTool("question")), { choice: "once" });
  const question = await s.asked(({ kind }) => kind === "question");
  assert.deepEqual(
    question.questions.map(({ prompt, multiple }) => [prompt, multiple]),
    [
      ["Pick one", false],
      ["Pick many", true],
    ],
  );
  await s.answer(question, { answers: { q0: ["B"], q1: ["C", "my own"] } });
  await s.idle();
  const { text } = opencode.provider.requests.at(-1);
  assert.match(text, /"Pick one"="B", "Pick many"="C, my own"/);

  // Interrupted while it asks: OpenCode ends the request without an event for it.
  await s.call("shell", { command: "touch late.txt", description: "late" });
  await s.asked(forTool("shell"));
  await s.client.post(`/api/session/${s.id}/interrupt`);
  await until(
    async () => !(await s.list()).length,
    () => "the request's end",
  );

  // A subagent's request reaches the chat of its session.
  const prompt = `TOOL:shell ${JSON.stringify({ command: "touch sub.txt", description: "s" })}`;
  await s.call("subagent", { agent: "general", description: "sub", prompt });
  await s.answer(await s.asked(forTool("subagent")), { choice: "once" });
  await s.answer(await s.asked(forTool("shell")), { choice: "once" });
  await until(
    () => fs.existsSync(file("sub.txt")),
    () => "the subagent's file",
  );
  await s.idle();
});

// OpenCode reads the configured providers after the account's plugins. Until then its
// server lists its own models only, and the terminal UI would take the first of them.
test("a session whose OpenCode starts slowly shows and keeps its own model", async (t) => {
  const opencode = await realOpenCode(t);
  if (!opencode) return;
  const f = await relayApp(t, opencode, undefined, { slowStart: true });
  const session = await f.launch("default");
  // The chat's model control asks the server as soon as it is there, which also has
  // OpenCode load the folder's plugins.
  const control = await until(
    async () => (await f.app.models.read(session.id)).currentModel,
    () => "the model control",
  );
  const s = await f.attach(session);
  // Its first frame knows no model at all.
  const shown = (agent) =>
    until(
      async () =>
        new RegExp(`┃ +${agent} · (?!No provider)(\\S.*?) *$`, "m").exec(
          await s.screen(),
        )?.[1],
      async () => `a model of ${agent}; the pane shows:\n${await s.screen()}`,
    );
  // The first model each names, not the one it ends up with.
  assert.match(await shown("Build"), /^Spike /);
  assert.equal(control, `${MODEL.providerID}/${MODEL.id}`);
  const target = `${f.app.sessions.target(session.id)}:0.0`;
  await f.app.sessions.tmux(["send-keys", "-t", target, "BTab"]);
  assert.match(await shown("Plan"), /^Spike /);
});

// The theme draws no edge below its prompt box, so AgentPier cannot read a draft there.
test("a chat message under an unreadable theme goes to the open conversation at once", async (t) => {
  const opencode = await realOpenCode(t);
  if (!opencode) return;
  const f = await relayApp(t, opencode, undefined, { theme: "lucent-orng" });
  const s = await f.start("default");
  const { session } = s;
  const target = `${f.app.sessions.target(session.id)}:0.0`;
  const type = (...keys) => f.app.sessions.tmux(["send-keys", "-t", target, ...keys]);
  const shows = (text) =>
    until(
      async () => (await s.screen()).includes(text),
      async () => `"${text}"; the pane shows:\n${await s.screen()}`,
    );
  const deliveryScope = JSON.stringify([
    session.id,
    session.accountId,
    session.tool,
    session.createdAt || null,
  ]);
  const endpoint = `/api/sessions/${session.id}/input`;
  const send = async (text) => {
    const started = Date.now();
    const body = { deliveryId: randomUUID(), deliveryScope, text, submit: true };
    const sent = await f.request(endpoint, { method: "POST", body });
    assert.equal(sent.status, 200, await sent.clone().text());
    assert.ok(Date.now() - started < 10000, "no wait");
    return sent.json();
  };
  const users = async (id = s.id) =>
    (await s.client.get(`/api/session/${id}/message?limit=50&order=asc`)).data.filter(
      ({ type }) => type === "user",
    );

  // The terminal's title must name the conversation, and no other one.
  const retitle = async (id, title) => {
    const { url, password } = f.app.requests.commands.serverState(session.id);
    const answer = await fetch(`${url}/api/session/${id}`, {
      method: "PATCH",
      headers: {
        authorization: `Basic ${btoa(`opencode:${password}`)}`,
        "content-type": "application/json",
      },
      body: JSON.stringify({ title }),
    });
    assert.ok(answer.ok);
  };
  const titled = (title) =>
    until(
      async () =>
        (await f.app.sessions.tmux([
          "display-message",
          "-p",
          "-t",
          target,
          "#{pane_title}",
        ])) === `OC | ${title}\n`,
      () => `the title "${title}"`,
    );
  await retitle(s.id, "Größe der ersten Unterhaltung");
  await titled("Größe der ersten Unterhaltung");

  // A draft in the terminal stays, and the agent picked there is the one that runs.
  await type("-l", "typed draft");
  await shows("typed draft");
  // Before its models are loaded OpenCode gives the next agent a model of its own.
  await shows("Build · Spike");
  await type("BTab");
  await shows("Plan · Spike");
  const text = "from the chat\n\n\tindented";
  const first = await send(text);
  assert.deepEqual([first.status, first.notices], ["accepted", undefined]);
  await shows("from the chat");
  await s.idle();
  assert.deepEqual(
    (await users()).map((message) => message.text),
    [text],
  );
  assert.equal((await s.client.get(`/api/session/${s.id}`)).data.agent, "plan");
  await shows("typed draft");

  // While a turn runs it is taken in order; an image arrives as one.
  assert.equal((await send("SLOW work")).status, "accepted");
  const image = path.join(f.project, "a pixel.png");
  fs.writeFileSync(
    image,
    Buffer.from(
      "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==",
      "base64",
    ),
  );
  assert.equal((await send(`${image}\nlook`)).status, "accepted");
  await until(
    async () => (await users()).length === 3,
    async () => JSON.stringify(await users()),
  );
  await s.idle();
  const [, slow, looked] = await users();
  assert.deepEqual([slow.text, looked.text], ["SLOW work", "[Image 1] look"]);
  assert.equal(looked.files[0].mime, "image/png");

  // The server does not hear of a switch to a conversation that was open before: the
  // message goes where the terminal types, and the first one keeps its agent.
  await type("C-u");
  await until(
    async () => !(await s.screen()).includes("typed draft"),
    () => "the draft to go",
  );
  const open = async (title) => {
    await send("/sessions");
    await shows("all projects");
    await type("-l", title);
    // The one entry left is the chosen one.
    await until(
      async () => (await s.screen()).includes(`┃   ${title}`),
      async () => `"${title}" in the list; the pane shows:\n${await s.screen()}`,
    );
    await type("Enter");
    await titled(title);
  };
  const { data: other } = await s.client.post("/api/session", {
    title: "Zweite",
    location: {
      directory: (await s.client.get(`/api/session/${s.id}`)).data.location.directory,
    },
  });
  await open("Zweite");
  await open("Größe der ersten Unterhaltung");
  // Turned off in OpenCode's settings, the title would stay as it is at a switch.
  await type("C-p");
  await shows("Search");
  await type("-l", "window title");
  await shows("┃   Window title");
  await type("Enter");
  await shows("Whether the window title shows the current session");
  await type("Enter");
  const settings = path.join(
    f.app.accounts.environment(session.accountId).XDG_CONFIG_HOME,
    "opencode",
    "cli.json",
  );
  await until(
    () => fs.existsSync(settings) && /"title": false/.test(fs.readFileSync(settings)),
    async () => `the setting; the pane shows:\n${await s.screen()}`,
  );
  await type("Escape");
  await until(
    async () => !(await s.screen()).includes("Search settings"),
    () => "the settings to close",
  );
  await open("Zweite");
  await type("BTab");
  await shows("Build · Spike");
  const before = (await s.client.get(`/api/session/${s.id}`)).data;
  assert.equal(before.agent, "plan");
  const moved = await send("for the second");
  assert.deepEqual(moved.notices, ["CHAT_PROMPT_UNREADABLE"]);
  await until(
    async () => (await users(other.id)).length === 1,
    async () => `the message there; the pane shows:\n${await s.screen()}`,
  );
  assert.equal((await users()).length, 3);
  assert.equal((await s.client.get(`/api/session/${s.id}`)).data.agent, "plan");

  // Commands are the terminal's, and so is what follows on its start screen.
  await type("C-u");
  await until(
    async () => !(await s.screen()).includes("typed draft"),
    () => "the draft to go",
  );
  await send("/new");
  await shows("+ New session");
  const third = await send("a new topic");
  assert.deepEqual(third.notices, ["CHAT_PROMPT_UNREADABLE"]);
  // Until OpenCode opens it, the session is still bound to the second conversation.
  const created = await until(
    async () => {
      const { id } = await f.app.bindings.resolve(session);
      return ![s.id, other.id].includes(id) && id;
    },
    async () => `the new conversation; the pane shows:\n${await s.screen()}`,
  );
  assert.deepEqual(
    (await users(created)).map((message) => message.text),
    ["a new topic"],
  );
  assert.equal((await users()).length, 3);
});

test("the user's own rules decide in the default mode", async (t) => {
  const opencode = await realOpenCode(t);
  if (!opencode) return;
  const f = await relayApp(t, opencode, {
    permissions: [
      { action: "shell", resource: "rm *", effect: "deny" },
      { action: "shell", resource: "touch *", effect: "ask" },
    ],
  });
  const s = await f.start("default");
  const file = (name) => path.join(f.project, name);
  const run = (command) => s.call("shell", { command, description: "c" });
  const results = () =>
    opencode.provider.requests.filter(({ role }) => role === "tool").map((r) => r.text);
  const result = (count) =>
    until(
      () => results().length === count && results().at(-1),
      async () => `result ${count}; the pane shows:\n${await s.screen()}`,
    );

  // Allowed by OpenCode itself, and run in AgentPier's shell: its configuration is on.
  await run("printenv OPENCODE_SERVER_PASSWORD >/dev/null || echo hidden > kept.txt");
  await result(1);
  await s.idle();
  assert.equal(fs.readFileSync(file("kept.txt"), "utf8"), "hidden\n");

  await run("rm kept.txt");
  const refused = await result(2);
  assert.match(refused, /denied|permission|prevents|rule/i);
  await s.idle();
  assert.ok(fs.existsSync(file("kept.txt")));
  assert.deepEqual(f.events, []);

  // A question needs no approval first.
  const options = [{ label: "A", description: "a" }];
  const questions = [{ question: "Pick one", header: "Pick", options }];
  await s.call("question", { questions });
  const question = await s.asked(() => true);
  assert.equal(question.kind, "question");
  await s.answer(question, { answers: { q0: ["A"] } });
  await result(3);
  await s.idle();

  await run("touch asked.txt");
  await s.answer(await s.asked(forTool("shell")), { choice: "once" });
  await result(4);
  assert.ok(fs.existsSync(file("asked.txt")));
});

test("a connection's key reaches the model and not the agent's shell", async (t) => {
  const opencode = await realOpenCode(t);
  if (!opencode) return;
  const f = await applicationFixture(t);
  const app = f.application;
  const command = app.accounts.command.bind(app.accounts);
  let launched;
  app.accounts.command = async (id, _binaries, login, mode, options) => {
    launched = await command(id, { opencode: opencode.bin }, login, mode, {
      ...options,
      cliVersion: opencode.version,
    });
    const { PATH, BROWSER } = opencode.env;
    Object.assign(launched.env, { PATH, BROWSER, OTHER_KEY: "other" });
    launched.env.OPENCODE_DISABLE_AUTOUPDATE = "true";
    launched.env.OPENCODE_DISABLE_MODELS_FETCH = "true";
    return launched;
  };
  const source = app.accounts.create({ name: "one", tool: "opencode" });
  const connection = app.providerConnections.create({
    name: "Scripted",
    providerId: "endpoint",
    endpoint: {
      preset: "custom",
      openaiBaseUrl: opencode.provider.url,
      anthropicBaseUrl: null,
      protocols: { messages: false, responses: false, chatCompletions: true },
      authHeader: null,
      models: [
        {
          modelId: "spike-model",
          label: "Spike",
          contextTokens: 100000,
          outputTokens: 4000,
          source: "manual",
          contextEdited: false,
        },
      ],
    },
    apiKey: "connection-key",
  });
  const session = await app.launch({
    accountId: source.id,
    providerConnectionId: connection.id,
    providerModelId: "spike-model",
    cwd: f.project,
    agentbus: false,
  });
  const variable = launched.keyVariable;
  assert.equal(launched.env[variable], "connection-key");
  const state = await until(
    () => app.requests.commands.serverState(session.id),
    () => "the server",
  );
  const { id } = await app.bindings.resolve(session);
  const script = `for n in ${variable} OTHER_KEY; do printenv $n; done > keys.txt`;
  await openCodeClient(state).post(`/api/session/${id}/prompt`, {
    text: `TOOL:shell ${JSON.stringify({ command: script, description: "k" })}`,
  });
  const { requests } = opencode.provider;
  await until(
    () => requests.some(({ role }) => role === "tool"),
    () => `the command's result; the model was asked ${requests.length} times`,
  );
  assert.ok(requests.every((r) => r.authorization === "Bearer connection-key"));
  // The provider and the model are those AgentPier wrote in OpenCode 2's format.
  assert.ok(requests.every((r) => r.model === "spike-model"));
  assert.equal(fs.readFileSync(path.join(f.project, "keys.txt"), "utf8"), "other\n");
});

test("in Auto mode no request reaches the chat", async (t) => {
  const opencode = await realOpenCode(t, { config: { permissions: [ASK] } });
  if (!opencode) return;
  const f = await relayApp(t, opencode);
  const s = await f.start("auto");
  const results = () =>
    opencode.provider.requests.filter(({ role }) => role === "tool").map((r) => r.text);
  await s.call("shell", { command: "echo ok > auto.txt", description: "w" });
  await until(
    () => results().length === 1,
    () => "the command",
  );
  await s.idle();
  assert.equal(fs.readFileSync(path.join(f.project, "auto.txt"), "utf8"), "ok\n");
  await s.call("read", { path: "/etc/hosts" });
  await until(
    () => results().length === 2,
    () => "the file",
  );
  await s.idle();
  assert.match(results()[1], /localhost/);
  // The server asked for both; the terminal UI approved them at once.
  await new Promise((resolve) => setTimeout(resolve, 700));
  assert.deepEqual(f.events, []);
});

test("OpenCode sessions list, write to and wake each other over AgentBus", async (t) => {
  // Everything asks: AgentPier answers for the AgentBus tools that only read.
  const opencode = await realOpenCode(t, { config: { permissions: [ASK] } });
  if (!opencode) return;
  const f = await relayApp(t, opencode);
  const a = await f.start("default", { agentbus: true, agentpierTools: true });
  const b = await f.start("default", { agentbus: true, agentpierTools: true });
  const { requests } = opencode.provider;
  const result = async (session, tool, input = {}) => {
    const mark = requests.length;
    await session.call(`agentpier_agentbus_${tool}`, input);
    if (tool === "peer_send")
      await session.answer(await session.asked(forTool(`agentpier_agentbus_${tool}`)), {
        choice: "once",
      });
    const answered = await until(
      () => requests.slice(mark).find(({ role }) => role === "tool"),
      async () => `the result of ${tool}; the pane shows:\n${await session.screen()}`,
    );
    await session.idle();
    return answered;
  };

  const listed = await result(a, "peers_list");
  assert.match(listed.text, /^1 peer\(s\) reachable:/);
  const [, key] = listed.text.match(/\(key ([^)]+)\)/);
  assert.ok(key.endsWith(`--${b.id}`));
  // Every tool by its own name, and what the servers say about themselves.
  for (const name of [
    "agentpier_agentbus_inbox_read",
    "agentpier_memory_memory_search",
    "agentpier_ssh_ssh_list_hosts",
    "agentpier_session_projects_list",
  ])
    assert.ok(listed.tools.includes(name), name);
  const [{ text: system }] = listed.messages;
  assert.match(system, /AgentBus connects this session/);
  assert.match(system, /Shared project memory/);
  assert.match(system, /agentpier_ssh_ssh_list_keys/);

  const mark = requests.length;
  const sent = await result(a, "peer_send", { to: key, text: "Hello from the first" });
  assert.match(sent.text, /^Sent to /);
  // The idle session starts a turn of its own about the message.
  const woken = await until(
    () => requests.slice(mark).find(({ text }) => /^agentbus: 1 new message/.test(text)),
    async () => `the wake; the pane shows:\n${await b.screen()}`,
  );
  assert.equal(woken.role, "user");
  await b.idle();
  const { data: messages } = await b.client.get(`/api/session/${b.id}/message`);
  assert.ok(messages.some(({ type, text }) => type === "user" && text === woken.text));
  const read = await result(b, "inbox_read");
  assert.match(read.text, /Hello from the first/);
  assert.equal(
    f.events.filter(({ details }) => details.decision === "allow-default").length,
    2,
  );

  // A subagent is not the conversation its peers know.
  const before = requests.length;
  await a.call("subagent", {
    agent: "general",
    description: "sub task",
    prompt: "TOOL:agentpier_agentbus_inbox_read {}",
  });
  await a.answer(await a.asked(forTool("subagent")), { choice: "once" });
  const refused = await until(
    () => requests.slice(before).find(({ text }) => text.includes("NOT_REGISTERED")),
    async () => `the refusal; the pane shows:\n${await a.screen()}`,
  );
  assert.match(refused.text, /not to a subagent/);
  await a.idle();

  // A message during a turn waits for its end and then has a turn of its own.
  await b.client.post(`/api/session/${b.id}/prompt`, { text: "SLOW work" });
  await until(
    () => requests.some(({ text }) => text === "SLOW work"),
    () => "the running turn",
  );
  const running = requests.length;
  await result(a, "peer_send", { to: key, text: "While you work" });
  const queued = await until(
    () =>
      requests.slice(running).find(({ text }) => /^agentbus: 1 new message/.test(text)),
    async () => `the queued wake; the pane shows:\n${await b.screen()}`,
  );
  const answers = queued.messages.map(({ role, text }) => [role, text]);
  assert.deepEqual(answers.at(-2), ["assistant", "SPIKE-OK"], "the turn was not cut off");
  assert.deepEqual(answers.at(-3), ["user", "SLOW work"]);
  await b.idle();
});

test("an OpenCode session that starts with an unread message hears of it once", async (t) => {
  const opencode = await realOpenCode(t);
  if (!opencode) return;
  const f = await relayApp(t, opencode);
  const { app } = f;
  const a = await f.start("default", { agentbus: true });
  let b = await f.start("default", { agentbus: true });
  const { requests } = opencode.provider;
  const { broker } = app.agentbus;
  const { commands } = app.requests;
  const sent = [];
  const send = commands.send.bind(commands);
  // The wake is lost, as when the session's connection breaks.
  let lost = true;
  commands.send = async (id, command, options) => {
    if (command.name !== "session.prompt") return send(id, command, options);
    const result = lost ? { ok: false } : await send(id, command, options);
    sent.push({ id, params: command.params, ok: result.ok });
    return result;
  };
  const key = `opencode-${b.session.id}--${b.id}`;
  await a.call("agentpier_agentbus_peer_send", { to: key, text: "While away" });
  await until(
    () => sent.length === 1,
    () => `the lost wake; the model saw ${requests.at(-1)?.text}`,
  );
  await a.idle();
  lost = false;

  await app.reload.request(b.session.id, {
    mode: "now",
    interrupt: true,
    requestId: randomUUID(),
  });
  // With the reason, not only the state, when it fails.
  const reload = () => app.reload.status(b.session.id);
  await until(
    async () => (await reload()).state === "completed",
    async () => `the reload: ${JSON.stringify(await reload())}`,
  );
  await until(
    () => sent.length === 2,
    () => "the notice of the new server",
  );
  b = await f.attach(await app.sessions.get(b.session.id));
  // It had no model of its own, so the reload gave it none.
  assert.equal(b.session.nativeModelId ?? null, null);
  const hint = sent[1];
  assert.equal(hint.ok, true, "OpenCode takes the prompt");
  assert.equal(hint.params.resume, false);
  assert.notEqual(hint.params.id, sent[0].params.id);
  const notices = async () =>
    (await b.client.get(`/api/session/${b.id}/message`)).data.filter(
      ({ type, text }) => type === "user" && text === hint.params.text,
    ).length;
  const waiting = async () =>
    (await b.client.get(`/api/session/${b.id}/inbox`)).data.length;
  // A reconnect sends it again; it waits once, and starts no turn.
  await broker.openCode.serverUp(b.session.id);
  assert.equal(sent.at(-1).ok, true);
  await new Promise((resolve) => setTimeout(resolve, 1000));
  assert.equal(await waiting(), 1);
  assert.equal(await notices(), 0);
  assert.deepEqual((await b.client.get("/api/session/active")).data, {});

  // The wake of that message comes while the notice waits: the session runs a turn.
  const peer = { agentpierSessionId: b.session.id, nativeSessionId: b.id };
  const wake = { sessionID: b.id, id: sent[0].params.id, text: sent[0].params.text };
  let mark = requests.length;
  const turn = (text) =>
    until(
      () =>
        requests
          .slice(mark)
          .find(({ messages }) => messages.some((message) => message.text === text)),
      async () => `a turn about "${text}"; the pane shows:\n${await b.screen()}`,
    );
  assert.equal(await broker.openCode.send(peer, wake), true);
  await turn(wake.text);
  await turn(hint.params.text);
  await b.idle();
  assert.equal(await waiting(), 0);
  assert.equal(await notices(), 1);

  // Its turn read nothing; a later message of the batch wakes the session again.
  mark = requests.length;
  const count = sent.length;
  await a.call("agentpier_agentbus_peer_send", { to: key, text: "And another" });
  await until(
    () => sent.length > count,
    () => "the second wake",
  );
  await turn(sent.at(-1).params.text);
  await a.idle();
  await b.idle();

  // Notice and wake sent again after they were delivered: nothing is said twice.
  const asked = requests.length;
  await broker.openCode.serverUp(b.session.id);
  assert.equal(await broker.openCode.send(peer, wake), true);
  await new Promise((resolve) => setTimeout(resolve, 1500));
  await b.idle();
  assert.equal(requests.length, asked, "no turn for a notice OpenCode already had");
  assert.equal(await waiting(), 0);
  const { data: messages } = await b.client.get(`/api/session/${b.id}/message`);
  // The notice, the wake and the later wake.
  assert.equal(
    messages.filter(({ type, text }) => type === "user" && /agentbus/i.test(text)).length,
    3,
  );
});
