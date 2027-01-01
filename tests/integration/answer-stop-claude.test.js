import test from "node:test";
import assert from "node:assert/strict";
import { installedClis } from "../helpers/cli-contract.js";
import { realClaude, until } from "../helpers/claude-real.js";
import { assertAskedOnce, chatOf } from "../helpers/answer-stop.js";

// Stops answers of the installed Claude Code, signed out against a local mock API, in
// AgentPier's own launch: the chat's Stop presses Esc, and Claude's transcript and the
// bridge mod say what became of it.
const enabled = process.env.AGENTPIER_CLI_HOOK_CONTRACT === "1";
const skip = !enabled
  ? "set AGENTPIER_CLI_HOOK_CONTRACT=1 to run the installed Claude Code against a mock API"
  : !installedClis().claude && "claude is not installed";
const options = { skip, timeout: 120000 };

/** The user texts of the newest turn request; one without tools only asks for a title. */
const asked = (api) =>
  (api.requests.findLast((request) => request.tools?.length)?.messages ?? [])
    .filter((message) => message.role === "user")
    .flatMap(({ content }) =>
      typeof content === "string"
        ? [content]
        : content.filter((part) => part.type === "text").map((part) => part.text),
    );

test(
  "stopping Claude Code's answer keeps its text and the session",
  options,
  async (t) => {
    const real = await realClaude(t);
    const chat = chatOf(real);
    await chat.send("HOLD one");
    await chat.shows("Hello from");
    const turn = await chat.turn();
    assert.ok(!(await chat.rows(() => true)).some((row) => row.startsWith("stopped")));
    // Two clicks are one stop.
    assert.deepEqual(await Promise.all([chat.stop(turn), chat.stop(turn)]), [
      { stopped: true },
      { stopped: true },
    ]);
    await chat.idle();
    const stopped = ["user: HOLD one", "assistant: Hello from", "stopped by owner"];
    assert.deepEqual(await chat.rows((rows) => rows.length >= 3), stopped);
    // The turn is over: nothing is stopped again, and the next message is answered.
    assert.deepEqual(await chat.stop(turn), { stopped: false });
    await chat.accepted(await chat.send("second"));
    assert.deepEqual(await chat.rows((rows) => rows.length >= 5), [
      ...stopped,
      "user: second",
      "assistant: Hello from the mock.",
    ]);
  },
);

test(
  "messages behind Claude Code's answer follow the stop once each",
  options,
  async (t) => {
    const real = await realClaude(t);
    const chat = chatOf(real);
    await chat.send("HOLD one");
    await chat.shows("Hello from");
    const turn = await chat.turn();
    const first = await chat.send("correction alpha");
    // Claude Code's reports name no text: two prompts entered together confirm neither.
    await chat.accepted(first);
    const second = await chat.send("correction beta");
    await chat.type("my draft");
    await chat.shows("my draft");
    assert.deepEqual(await chat.stop(turn), { stopped: true });
    await chat.accepted(second);
    await chat.idle();
    const answer = "assistant: Hello from the mock.";
    const rows = await chat.rows(
      (all) =>
        all.includes("user: correction beta") && all.at(-1).startsWith("assistant"),
    );
    // Claude Code answers both together or, on a slow computer, one after the other.
    const apart = rows[4] === answer;
    assert.deepEqual(rows, [
      "user: HOLD one",
      "assistant: Hello from",
      "stopped by owner",
      "user: correction alpha",
      ...(apart ? [answer] : []),
      "user: correction beta",
      answer,
    ]);
    assertAskedOnce(asked(real.api), ["correction alpha", "correction beta"]);
    assert.match(await real.screen(), /my draft/);
  },
);

test("a message sent while Claude Code writes cuts nothing short", options, async (t) => {
  const real = await realClaude(t);
  const chat = chatOf(real);
  await chat.send("HOLD one");
  await chat.shows("Hello from");
  const second = await chat.send("correction alpha");
  // Claude Code holds the message until the answer is complete.
  await new Promise((resolve) => setTimeout(resolve, 1500));
  real.api.release();
  await chat.accepted(second);
  await chat.idle();
  assert.deepEqual(await chat.rows((rows) => rows.length >= 4), [
    "user: HOLD one",
    "assistant: Hello from\n\nthe mock.",
    "user: correction alpha",
    "assistant: Hello from the mock.",
  ]);
});

test("an answer without a word yet is stopped and says so", options, async (t) => {
  const real = await realClaude(t);
  const chat = chatOf(real);
  await chat.send("MUTE early");
  await until(() => real.api.requests.length > 0, real.shown);
  assert.deepEqual(await chat.stop(await chat.turn()), { stopped: true });
  await chat.idle();
  const stopped = ["user: MUTE early", "stopped by owner"];
  assert.deepEqual(await chat.rows((rows) => rows.length >= 2), stopped);
  // Claude Code took the prompt back into its box; the next message replaces it there.
  await chat.accepted(await chat.send("instead"));
  const rows = await chat.rows((all) => all.at(-1).startsWith("assistant"));
  assert.deepEqual(rows.slice(-2), ["user: instead", "assistant: Hello from the mock."]);
});

// Claude Code draws its own permission dialog beside the card, a moment after it.
const dialog = /Do you want to proceed\?/;
for (const [name, prompt, shown] of [
  ["a permission card", "ASKRUN it"],
  ["a permission card with its dialog", "ASKRUN it", dialog],
  ["a question card", "ASKUSER it"],
])
  test(`stopping closes ${name} of Claude Code unanswered`, options, async (t) => {
    const real = await realClaude(t, { mock: { command: "touch ran-anyway" } });
    const chat = chatOf(real);
    const { app, session } = real;
    const cards = async () => (await app.requests.list(session.id)).requests;
    await chat.send(prompt);
    await until(async () => (await cards()).length === 1, real.shown);
    if (shown) await until(async () => shown.test(await real.screen()), real.shown);
    const waiting = await chat.send("correction alpha");
    assert.deepEqual(await chat.stop(await chat.turn()), { stopped: true });
    await until(async () => (await cards()).length === 0, real.shown);
    await chat.accepted(waiting);
    await chat.idle();
    const rows = await chat.rows((all) => all.at(-1).startsWith("assistant"));
    assert.deepEqual(rows.slice(-3), [
      "stopped by owner",
      "user: correction alpha",
      "assistant: Hello from the mock.",
    ]);
    assertAskedOnce(asked(real.api), ["correction alpha"]);
  });
