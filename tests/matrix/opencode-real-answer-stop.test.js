import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { applicationFixture } from "../helpers/application.js";
import { assertAskedOnce, chatOf } from "../helpers/answer-stop.js";
import { until } from "../helpers/claude-real.js";
import { realOpenCode } from "../helpers/opencode-real.js";

// Stops answers of a real OpenCode 2, signed out with the scripted model, in AgentPier's
// own launch. Its server has a command for it, and keeps the interrupted reply.
async function session(t) {
  const oc = await realOpenCode(t);
  if (!oc) return null;
  const f = await applicationFixture(t);
  const app = f.application;
  // The executable keeps its name: AgentPier recognizes the CLI by it.
  const opencode = path.join(f.root, "opencode");
  fs.symlinkSync(oc.bin, opencode);
  const command = app.accounts.command.bind(app.accounts);
  app.accounts.command = async (id, _binaries, login, mode, options) => {
    const made = await command(id, { opencode }, login, mode, {
      ...options,
      cliVersion: oc.version,
    });
    const { PATH, BROWSER, SPIKE_KEY, OPENCODE_CONFIG_CONTENT } = oc.env;
    Object.assign(made.env, {
      PATH,
      BROWSER,
      SPIKE_KEY,
      OPENCODE_CONFIG_CONTENT,
      OPENCODE_DISABLE_AUTOUPDATE: "true",
      OPENCODE_DISABLE_MODELS_FETCH: "true",
    });
    return made;
  };
  const account = app.accounts.create({ name: "Real", tool: "opencode" });
  const launched = await app.launch({
    accountId: account.id,
    cwd: f.project,
    agentbus: false,
  });
  const target = `${app.sessions.target(launched.id)}:0.0`;
  const screen = () => app.sessions.tmux(["capture-pane", "-p", "-t", target]);
  const shown = async () => `the screen; it shows:\n${await screen()}`;
  await until(() => app.nativeCommands.serverState(launched.id), shown, 60000);
  await until(async () => /commands/.test(await screen()), shown, 60000);
  const real = { ...f, app, session: launched, screen, shown, provider: oc.provider };
  return { ...real, chat: chatOf(real) };
}
const asked = (provider) =>
  (provider.requests.findLast((request) => request.tools.length)?.messages ?? [])
    .filter((message) => message.role === "user")
    .map((message) => message.text);
const options = { timeout: 180000 };

test("stopping OpenCode's answer keeps its text and the session", options, async (t) => {
  const real = await session(t);
  if (!real) return;
  const { chat } = real;
  await chat.send("STREAM one");
  await chat.shows("part2");
  const turn = await chat.turn();
  assert.ok(!(await chat.rows(() => true)).some((row) => row.startsWith("stopped")));
  assert.deepEqual(await Promise.all([chat.stop(turn), chat.stop(turn)]), [
    { stopped: true },
    { stopped: true },
  ]);
  await chat.idle();
  const rows = await chat.rows((all) => all.at(-1) === "stopped by owner");
  assert.equal(rows[0], "user: STREAM one");
  assert.match(rows[1], /^assistant: part1 part2/);
  assert.ok(!rows[1].includes("part12"), rows[1]);
  assert.deepEqual(await chat.stop(turn), { stopped: false });
  await chat.accepted(await chat.send("second"));
  const after = await chat.rows((all) => all.length >= 5);
  assert.deepEqual(after, [...rows, "user: second", "assistant: SPIKE-OK"]);
});

test(
  "messages behind OpenCode's answer follow the stop once each",
  options,
  async (t) => {
    const real = await session(t);
    if (!real) return;
    const { chat, provider } = real;
    await chat.send('TOOL:shell {"command":"sleep 30","description":"wait"}');
    await until(
      () => provider.requests.some((request) => request.tools.length),
      real.shown,
    );
    const turn = await chat.turn();
    const first = await chat.send("correction alpha\nsecond line");
    const second = await chat.send("correction beta");
    assert.deepEqual(await chat.stop(turn), { stopped: true });
    await chat.accepted(first, second);
    await chat.idle();
    const rows = await chat.rows((all) => all.at(-1).startsWith("assistant"));
    assert.deepEqual(rows.slice(-4), [
      "stopped by owner",
      "user: correction alpha\nsecond line",
      "user: correction beta",
      "assistant: SPIKE-OK",
    ]);
    assertAskedOnce(asked(provider), [
      "correction alpha\nsecond line",
      "correction beta",
    ]);
  },
);

test("stopping closes an open question of OpenCode unanswered", options, async (t) => {
  const real = await session(t);
  if (!real) return;
  const { app, chat, provider } = real;
  const cards = async () => (await app.requests.list(real.session.id)).requests;
  const question = {
    questions: [
      {
        question: "Which color?",
        header: "Color",
        options: [
          { label: "Red", description: "Warm" },
          { label: "Blue", description: "Cold" },
        ],
      },
    ],
  };
  await chat.send(`TOOL:question ${JSON.stringify(question)}`);
  await until(async () => (await cards()).length === 1, real.shown);
  const waiting = await chat.send("correction alpha");
  assert.deepEqual(await chat.stop(await chat.turn()), { stopped: true });
  await until(async () => (await cards()).length === 0, real.shown);
  await chat.accepted(waiting);
  await chat.idle();
  assertAskedOnce(asked(provider), ["correction alpha"]);
});

test("a message sent while OpenCode writes cuts nothing short", options, async (t) => {
  const real = await session(t);
  if (!real) return;
  const { chat } = real;
  await chat.send("STREAM one");
  await chat.shows("part2");
  await chat.accepted(await chat.send("second"));
  await chat.idle();
  const rows = await chat.rows((all) => all.at(-1) === "assistant: SPIKE-OK");
  assert.equal(rows.length, 4);
  assert.match(rows[1], /^assistant: part1 part2.* part12/);
  assert.equal(rows[2], "user: second");
});
