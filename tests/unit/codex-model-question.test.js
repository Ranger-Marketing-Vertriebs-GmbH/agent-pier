import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { once } from "node:events";
import express from "express";
import {
  answerModelQuestion,
  inQuestionWindow,
  modelQuestionScreen,
  refreshModelQuestion,
} from "../../server/features/requests/codex-model-question.js";
import { requireUnblockedScreen } from "../../server/application/request-input-guard.js";
import { sessionsRoutes } from "../../server/http/routes/sessions.js";
import { cliDriver } from "../../server/features/clis/drivers.js";
import {
  questionLuna,
  questionNarrow,
  questionTerra,
  questionTerraExisting,
} from "../fixtures/requests/codex-model-question.js";

const composer =
  "\x1b[1m›\x1b[0m \x1b[2mAsk Codex to do anything\x1b[0m\n\n  GPT-5.6 Terra default · ~/fixture\n";

test("the captured question is read with its selected row and Codex's own text", () => {
  const terra = modelQuestionScreen(questionTerra);
  assert.equal(terra.dialog, "modelChoice");
  assert.equal(terra.selected, "try");
  assert.match(terra.text, /^Meet GPT-6 Sol\n\nOur latest Sol is .*coding\.$/);
  assert.deepEqual(modelQuestionScreen(questionTerraExisting), {
    ...terra,
    selected: "existing",
  });
  assert.match(modelQuestionScreen(questionLuna).text, /^Meet GPT-6 Luna\n\n/);
  // Wrapping changes nothing about the text, so a resized terminal keeps its card.
  assert.equal(modelQuestionScreen(questionNarrow).selected, "try");
  assert.equal(modelQuestionScreen(questionNarrow).text, terra.text);
  // Output from before Codex started is not part of the question.
  assert.deepEqual(modelQuestionScreen("WARNING: something\n\n" + questionTerra), terra);
});

test("the question quoted above a prompt, or changed rows, are not the question", () => {
  assert.equal(modelQuestionScreen(questionTerra + "\n" + composer), null);
  assert.equal(
    modelQuestionScreen(questionTerra.replace("2. Use", "2. Never use")),
    null,
  );
  assert.equal(modelQuestionScreen(questionTerra.replace("› 1.", "  1.")), null);
  assert.equal(modelQuestionScreen(questionTerra.replace("  2.", "› 2.")), null);
  assert.equal(modelQuestionScreen(questionTerra.replace("confirm", "close")), null);
  for (const raw of ["", null, composer, "x".repeat(70000)])
    assert.equal(modelQuestionScreen(raw), null);
});

test("the open question holds typed input; other screens and CLIs do not", () => {
  const { blockingScreen, promptState } = cliDriver("codex").tui;
  assert.equal(blockingScreen(questionTerra).dialog, "modelChoice");
  assert.equal(blockingScreen(composer), null);
  assert.equal(
    promptState({ raw: questionTerra, pane: { height: 40, cursorY: 39 } }).state,
    "dialog",
  );
  const session = { tool: "codex", cwd: "/fixture" };
  assert.throws(() => requireUnblockedScreen(session, questionTerra), {
    code: "CHAT_REQUEST_PENDING",
  });
  requireUnblockedScreen(session, composer);
  requireUnblockedScreen({ tool: "shell" }, questionTerra);
  // Signing in means answering the CLI's own screens.
  requireUnblockedScreen({ ...session, purpose: "login" }, questionTerra);
});

/** A Codex session whose terminal follows the real question: arrows, then Enter. */
function fixture({ raw = questionTerra, react } = {}) {
  const session = {
    id: "one",
    tool: "codex",
    accountId: "account",
    cwd: "/fixture",
    status: "running",
    nativeRequests: { enabled: true },
  };
  const f = { raw, keys: [], events: [], session, identity: "launch" };
  const press = (key) => {
    if (key === "Down") f.raw = questionTerraExisting;
    else if (key === "Up") f.raw = questionTerra;
    else if (key === "Enter") {
      f.answer = modelQuestionScreen(f.raw).selected;
      f.raw = composer;
    }
  };
  f.broker = {
    entries: new Map(),
    file: () => f.launchFile ?? "/nonexistent/launch.json",
    launchIdentity: async () => f.identity,
    emit: (entry, type) => f.events.push([type, entry.id]),
    expired: (entry, cause) => f.events.push(["expired", entry.id, cause]),
    sessions: {
      get: async () => session,
      control: async (_id, operation, options) => {
        // The question can hold a reload, which waits for the answer.
        assert.equal(options.reloading, true);
        return operation({
          session,
          screen: async () => f.raw,
          keys: async (keys) => {
            f.keys.push(...keys);
            keys.forEach(react ?? press);
          },
        });
      },
    },
  };
  f.card = async () => {
    await refreshModelQuestion(f.broker, "one");
    return [...f.broker.entries.values()][0];
  };
  return f;
}

test("the question becomes one card and expires once it left the terminal", async () => {
  const f = fixture();
  const card = await f.card();
  f.raw = questionTerraExisting;
  assert.equal(await f.card(), card);
  assert.equal(f.broker.entries.size, 1);
  assert.equal(card.presentation, "codexStartupPrompt");
  assert.equal(card.local, true);
  assert.equal(card.subject.dialog, "modelChoice");
  assert.match(card.subject.description, /^Meet GPT-6 Sol/);
  assert.deepEqual(
    card.options.map((option) => option.id),
    ["try", "existing"],
  );
  f.raw = composer;
  assert.equal(await f.card(), undefined);
  assert.deepEqual(f.events, [
    ["request.created", card.id],
    ["expired", card.id, "startup"],
  ]);
  assert.deepEqual(f.keys, []);
});

test("another CLI and a session without the request channel get no card", async () => {
  const claude = fixture();
  claude.session.tool = "claude";
  assert.equal(await claude.card(), undefined);
  const plain = fixture();
  plain.session.nativeRequests = undefined;
  assert.equal(await plain.card(), undefined);
});

test("each choice selects its own row before Enter", async () => {
  for (const [raw, choice, keys] of [
    [questionTerra, "try", ["Enter"]],
    [questionTerra, "existing", ["Down", "Enter"]],
    [questionTerraExisting, "existing", ["Enter"]],
    [questionTerraExisting, "try", ["Up", "Enter"]],
  ]) {
    const f = fixture({ raw });
    await answerModelQuestion(f.broker, await f.card(), choice);
    assert.deepEqual(f.keys, keys);
    assert.equal(f.answer, choice);
  }
});

test("no Enter while the screen does not show the owner's choice", async () => {
  const f = fixture({ react: () => {} });
  await assert.rejects(answerModelQuestion(f.broker, await f.card(), "existing"), {
    status: 409,
  });
  assert.deepEqual(f.keys, ["Down"]);
});

test("an unknown choice, a replaced launch or another question get no key", async () => {
  const f = fixture();
  const card = await f.card();
  await assert.rejects(answerModelQuestion(f.broker, card, "no"), { status: 400 });
  f.identity = "replacement";
  await assert.rejects(answerModelQuestion(f.broker, card, "try"), { status: 409 });
  f.identity = "launch";
  f.raw = questionLuna;
  await assert.rejects(answerModelQuestion(f.broker, card, "try"), { status: 409 });
  f.raw = composer;
  await assert.rejects(answerModelQuestion(f.broker, card, "try"), { status: 409 });
  assert.deepEqual(f.keys, []);
});

test("the screen is sampled for a while after a launch and while the card is open", async (t) => {
  const folder = await fs.mkdtemp(path.join(os.tmpdir(), "agentpier-model-question-"));
  t.after(() => fs.rm(folder, { recursive: true, force: true }));
  const f = fixture();
  assert.equal(await inQuestionWindow(f.broker, f.session), false);
  f.launchFile = path.join(folder, "launch.json");
  await fs.writeFile(f.launchFile, "{}");
  const launched = (await fs.stat(f.launchFile)).mtimeMs;
  const at = (now) => inQuestionWindow(f.broker, f.session, { now });
  assert.equal(await at(launched + 59_000), true);
  assert.equal(await at(launched + 61_000), false);
  await f.card();
  assert.equal(await at(launched + 61_000), true);
  f.session.tool = "claude";
  assert.equal(await at(launched), false);
});

test("input typed without a delivery is refused while the question is open", async (t) => {
  // The broker knows no card yet: the screen itself has to refuse the text.
  let raw = questionTerra;
  const typed = [];
  const session = { id: "one", tool: "codex", cwd: "/fixture" };
  const app = express().use(express.json());
  app.use(
    sessionsRoutes({
      requests: { list: async () => ({ requests: [] }), hasPending: () => false },
      models: { guardInput: () => {} },
      sessions: {
        input: async (_id, text, _submit, beforeInput) => {
          await beforeInput(session, raw);
          typed.push(text);
        },
      },
    }),
  );
  app.use((error, _req, res, _next) =>
    res.status(error.status ?? 500).json({ code: error.code }),
  );
  const server = app.listen(0, "127.0.0.1");
  t.after(() => server.close());
  await once(server, "listening");
  const send = (text) =>
    fetch(`http://127.0.0.1:${server.address().port}/sessions/one/input`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ text, submit: true }),
    });
  const refused = await send("1");
  assert.equal(refused.status, 409);
  assert.equal((await refused.json()).code, "CHAT_REQUEST_PENDING");
  assert.deepEqual(typed, []);
  raw = composer;
  assert.equal((await send("hello")).status, 200);
  assert.deepEqual(typed, ["hello"]);
});
