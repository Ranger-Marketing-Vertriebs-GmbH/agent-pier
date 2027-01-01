import test from "node:test";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { askingCodex, until } from "../helpers/codex-question-real.js";
import {
  openQuestions,
  readReplies,
  writeReplies,
} from "../../server/features/clis/codex/question-reply.js";

// What Codex does with questions it asks without waiting, in AgentPier's own launch and
// signed out against a local model (codex-question-real.js).
const bin = process.env.AGENTPIER_TEST_CODEX_BIN;
const skip = !bin && "set AGENTPIER_TEST_CODEX_BIN to run a real Codex";
const options = { skip, timeout: 180000 };
const questions = [
  { title: "Which $colour?", options: ["Red", "Blue @ night"] },
  { title: "Why?" },
];
const cards = async (codex) => openQuestions(await codex.rows());
const asked = (codex) =>
  until(async () => {
    const open = await cards(codex);
    return open.length && open;
  }, codex.shown);
// The history follows the delivery by a moment.
const settled = (codex) =>
  until(async () => (await cards(codex)).length === 0, codex.shown);
const replyTo = (card, answers) =>
  writeReplies(
    card.questions.map(({ id, title }, index) => ({
      id,
      question: title,
      answer: answers[index],
    })),
  );
const envelopes = (codex) => codex.model.users.filter((text) => readReplies(text));

test("an answer reaches a working Codex once, as Codex's own", options, async (t) => {
  const codex = await askingCodex(t, { bin, questions });
  await codex.send("ASKHOLD please");
  const [card] = await asked(codex);
  assert.deepEqual(
    card.questions.map(({ title, options: labels }) => [title, labels]),
    [
      ["Which $colour?", ["Red", "Blue @ night"]],
      ["Why?", []],
    ],
  );
  // Codex goes on working: nothing may say that it waits for the user.
  assert.equal(await codex.state(), "working");
  assert.deepEqual((await codex.api("GET", "/requests")).requests, []);
  const reply = replyTo(card, ["Blue @ night", "It is\ndark"]);
  await codex.send(reply, card.deliveryId);
  // A second browser answers the same card, alike or otherwise.
  await codex.send(reply, card.deliveryId);
  await assert.rejects(
    codex.send(replyTo(card, ["Red", "No"]), card.deliveryId),
    /chatDelivery\.conflict/,
  );
  codex.model.release();
  await until(async () => (await codex.state()) === "idle", codex.shown);
  assert.deepEqual(envelopes(codex), [reply]);
  await settled(codex);
  // Codex itself reads it as the answers to its questions.
  assert.match(await codex.screen(), /Re: Which \$colour\?\s+Blue @ night\s/);
});

test("an answer in the terminal settles its question alone", options, async (t) => {
  const codex = await askingCodex(t, { bin, questions });
  await codex.send("ASKHOLD please");
  const [card] = await asked(codex);
  await codex.keys("S-Left");
  await until(async () => /1\. Red/.test(await codex.screen()), codex.shown);
  await codex.keys("Enter");
  await until(() => envelopes(codex).length === 1, codex.shown);
  const [first, second] = card.questions;
  assert.deepEqual(envelopes(codex), [
    writeReplies([{ id: first.id, question: first.title, answer: "Red" }]),
  ]);
  const open = async () => (await cards(codex)).flatMap((entry) => entry.questions);
  await until(async () => (await open()).length === 1, codex.shown);
  assert.deepEqual(await open(), [second]);
  // Any other message of the user drops the rest, as in the terminal.
  await codex.send("never mind");
  await settled(codex);
});

test(
  "an open question survives a restart and a reload, an answered one stays",
  options,
  async (t) => {
    const codex = await askingCodex(t, { bin, questions: questions.slice(0, 1) });
    await codex.send("ASK please");
    const [card] = await asked(codex);
    await until(async () => (await codex.state()) === "idle", codex.shown);
    const reload = async () => {
      await codex.api("POST", "/reload", { requestId: randomUUID(), mode: "now" });
      await until(async () => {
        const { state, error } = await codex.api("GET", "/reload");
        assert.notEqual(state, "failed", error);
        return state === "completed";
      }, codex.shown);
      await until(codex.ready, codex.shown);
    };
    await codex.restart();
    assert.deepEqual(await cards(codex), [card]);
    await reload();
    assert.deepEqual(await asked(codex), [card]);
    await codex.send(replyTo(card, ["Red"]), card.deliveryId);
    await settled(codex);
    await codex.restart();
    await reload();
    assert.ok((await codex.rows()).some(({ questions: kept }) => kept));
    assert.deepEqual(await cards(codex), []);
  },
);
