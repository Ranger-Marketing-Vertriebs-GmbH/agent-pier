import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { until } from "../helpers/claude-real.js";
import { realCodex } from "../helpers/codex-real.js";
import { assertAskedOnce, chatOf } from "../helpers/answer-stop.js";

// Stops answers of a real Codex, signed out against a local mock provider, in AgentPier's
// own launch.
const bin = process.env.AGENTPIER_TEST_CODEX_BIN;
const skip = !bin && "set AGENTPIER_TEST_CODEX_BIN to run a real Codex";
const options = { skip, timeout: 180000 };
const asked = (api) => api.requests.at(-1)?.users ?? [];

test("stopping Codex's answer keeps its text and the session", options, async (t) => {
  const real = await realCodex(t, { bin });
  const chat = chatOf(real);
  await chat.send("HOLD one");
  await chat.shows("First words of the answer.");
  const turn = await chat.turn();
  assert.ok(!(await chat.rows(() => true)).some((row) => row.startsWith("stopped")));
  assert.deepEqual(await Promise.all([chat.stop(turn), chat.stop(turn)]), [
    { stopped: true },
    { stopped: true },
  ]);
  await chat.idle();
  // Codex's history drops the unfinished message: AgentPier's mark has it.
  const stopped = [
    "user: HOLD one",
    "assistant: First words of the answer.",
    "stopped by owner",
  ];
  assert.deepEqual(await chat.rows((rows) => rows.length >= 3), stopped);
  assert.deepEqual(await chat.stop(turn), { stopped: false });
  await chat.accepted(await chat.send("second"));
  assert.deepEqual(await chat.rows((rows) => rows.length >= 5), [
    ...stopped,
    "user: second",
    "assistant: Answer to: second",
  ]);
});

test("messages behind Codex's answer follow the stop once each", options, async (t) => {
  const real = await realCodex(t, { bin, provider: { command: "sleep 30" } });
  const chat = chatOf(real);
  await chat.send("ASKRUN it");
  await chat.shows("sleep 30");
  const turn = await chat.turn();
  // Longer than the screen: Codex gives both back run together with the draft.
  const long = [
    "correction alpha",
    ...Array.from({ length: 200 }, (_, i) => `line ${i}`),
  ];
  const first = await chat.send(long.join("\n"));
  const second = await chat.send("correction beta");
  await chat.type("my draft");
  await chat.shows("my draft");
  assert.deepEqual(await chat.stop(turn), { stopped: true });
  await chat.accepted(first, second);
  await chat.idle();
  assertAskedOnce(asked(real.api), [long.join("\n"), "correction beta"]);
  const rows = await chat.rows((all) => all.at(-1).startsWith("assistant"));
  assert.ok(rows.indexOf("stopped by owner") > 0, JSON.stringify(rows));
  assert.ok(rows.indexOf("stopped by owner") < rows.indexOf("user: correction beta"));
  assert.ok(!rows.some((row) => row.includes("my draft")));
});

test("an answer without a word yet is stopped and says so", options, async (t) => {
  const real = await realCodex(t, { bin });
  const chat = chatOf(real);
  await chat.send("MUTE early");
  await until(() => real.api.requests.length > 0, real.shown);
  assert.deepEqual(await chat.stop(await chat.turn()), { stopped: true });
  await chat.idle();
  assert.deepEqual(await chat.rows((rows) => rows.length >= 2), [
    "user: MUTE early",
    "stopped by owner",
  ]);
});

test("stopping closes an approval card of Codex unanswered", options, async (t) => {
  const provider = { command: "touch ran-anyway", escalate: true };
  const real = await realCodex(t, { bin, provider });
  const chat = chatOf(real);
  const { app, session } = real;
  const cards = async () => (await app.requests.list(session.id)).requests;
  await chat.send("ASKRUN it");
  await until(async () => (await cards()).length === 1, real.shown);
  const waiting = await chat.send("correction alpha");
  assert.deepEqual(await chat.stop(await chat.turn()), { stopped: true });
  await until(async () => (await cards()).length === 0, real.shown);
  await chat.accepted(waiting);
  await chat.idle();
  assertAskedOnce(asked(real.api), ["correction alpha"]);
  assert.equal(fs.existsSync(path.join(real.project, "ran-anyway")), false);
});

test("text Codex gave up for a new message stays in its place", options, async (t) => {
  const real = await realCodex(t, { bin });
  const chat = chatOf(real);
  const { app, session, api, fixture, keys } = real;
  const writing = (text) =>
    until(
      async () => api.requests.at(-1)?.last === text && Boolean(await chat.turn()),
      real.shown,
    ).then(() =>
      until(
        () =>
          Object.values(app.chatStreams.replies.runs(session.id)).some((run) => run.text),
        real.shown,
      ),
    );
  await chat.send("HOLD one");
  await writing("HOLD one");
  await chat.accepted(await chat.send("HOLD two"));
  await writing("HOLD two");
  // The same from the terminal.
  await chat.type("HOLD three");
  await chat.shows("HOLD three");
  // Right after the text Codex takes the key for a line break of a paste.
  await new Promise((resolve) => setTimeout(resolve, 500));
  await keys("Enter");
  await writing("HOLD three");
  const words = "assistant: First words of the answer.";
  const rows = ["user: HOLD one", words, "user: HOLD two", words, "user: HOLD three"];
  assert.deepEqual(await chat.rows((all) => all.length >= 5), rows);
  // An Esc there loses the text too; its note names nobody.
  await keys("Escape");
  await chat.idle();
  rows.push(words, "stopped by ?");
  assert.deepEqual(await chat.rows((all) => all.length >= 7), rows);
  await chat.accepted(await chat.send("last"));
  rows.push("user: last", "assistant: Answer to: last");
  assert.deepEqual(await chat.rows((all) => all.length >= 9), rows);

  const before = (await app.sessions.get(session.id)).startedAt;
  await app.reload.request(session.id, {
    requestId: crypto.randomUUID(),
    mode: "now",
    interrupt: true,
  });
  await until(
    async () => (await app.reload.status(session.id)).state === "completed",
    async () =>
      `the reload since ${before}; ${JSON.stringify(await app.reload.status(session.id))}`,
    60000,
  );
  assert.deepEqual(await chat.rows((all) => all.length >= 9), rows);
  await fixture.restart();
  const restarted = fixture.application;
  restarted.bindings.processOptions.executable = bin;
  const again = chatOf({ ...real, app: restarted });
  assert.deepEqual(await again.rows((all) => all.length >= 9), rows);
});
