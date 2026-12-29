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
import { OTHER_MODEL, realOpenCode } from "../helpers/opencode-real.js";
import {
  serverState,
  sessionServerFile,
} from "../../server/features/clis/opencode/server-state.js";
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
  const command = app.accounts.command.bind(app.accounts);
  app.accounts.command = async (id, _binaries, login, mode, options) => {
    const launch = await command(id, { opencode: opencode.bin }, login, mode, {
      ...options,
      cliVersion: "2.7.0",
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
  // Reading the history of an OpenCode 2 session is not this suite's subject.
  app.history.readReloadContext = async () => ({});

  const servers = () =>
    execFileSync("/bin/ps", ["-A", "-ww", "-o", "pid=,command="], { encoding: "utf8" })
      .split("\n")
      .filter((line) => line.includes(`${opencode.bin} serve`));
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
      () => serverState(sessionServerFile(f.dataDir, session.id)),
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
  assert.equal(serverState(sessionServerFile(f.dataDir, first.id)), null);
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
      cliVersion: "2.7.0",
    });
    const { PATH, BROWSER, SPIKE_KEY, OPENCODE_CONFIG_CONTENT } = opencode.env;
    const { provider } = JSON.parse(OPENCODE_CONFIG_CONTENT);
    // Only the scripted provider is added: the model is the one AgentPier wrote.
    const own = JSON.parse(launch.env.OPENCODE_CONFIG_CONTENT);
    Object.assign(launch.env, {
      PATH,
      BROWSER,
      SPIKE_KEY,
      OPENCODE_CONFIG_CONTENT: JSON.stringify({ ...own, provider }),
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
  await until(
    async () => /ctrl\+p|commands/i.test(await screen()),
    async () => `the terminal UI; the pane shows:\n${await screen()}`,
  );
  const { id } = await app.bindings.resolve(session);
  const client = openCodeClient(serverState(sessionServerFile(f.dataDir, session.id)));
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
