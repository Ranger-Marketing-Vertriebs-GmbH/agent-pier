import test from "node:test";
import assert from "node:assert/strict";
import { contractTimeout } from "../helpers/contract-timeout.js";
import { startFakeModel } from "../helpers/hermes-fake-model.js";
import {
  collectEvents,
  endsRun,
  hermesSandbox,
  hermesSkip,
  startHermes,
} from "../helpers/hermes-native.js";

// The suggested next message of the pinned Hermes, as AgentPier runs it
// (agent/prompt_suggestion.py, gateway/session_prompt_suggestion.py): a session made by
// the adapter qualifies, and the guess arrives after the turn it follows. Hermes makes
// none for a model on a local server, which the fake one is: its address is written as
// `127.1`, which reaches the same loopback port but is none of the spellings Hermes
// takes for local (agent/model_metadata.py is_local_endpoint).
const options = { skip: hermesSkip, timeout: contractTimeout(600000) };
const agentId = "hermes-suggests";
const guess = "Show me the next step";

test(
  "Hermes contract: a chat's second turn is followed by a suggested next message",
  options,
  async (t) => {
    const fake = await startFakeModel({
      promptTokens: 4000,
      cachedTokens: 3000,
      suggestion: guess,
    });
    t.after(() => fake.close());
    const model = { ...fake, baseUrl: fake.baseUrl.replace("127.0.0.1", "127.1") };
    assert.notEqual(model.baseUrl, fake.baseUrl);
    const { sessions, events } = await startHermes(t, hermesSandbox(t), {
      agentId,
      model,
    });
    const { key } = await sessions.create({
      agentId,
      label: "Chat",
      idempotencyKey: "c1",
    });
    const run = collectEvents(events);
    const turn = async (message, runId) => {
      await sessions.send({ key, turn: { message }, idempotencyKey: runId });
      const end = await run.until(endsRun(runId));
      assert.equal(end.kind, "finished", JSON.stringify(end.payload));
    };
    await turn("first", "run-1");
    await turn("second", "run-2");
    const seen = await run.until((e) => e.kind === "suggestion", 60000);
    assert.equal(seen.sessionKey, key);
    assert.deepEqual(seen.suggestion, { runId: "run-2", text: guess });
    // After the turn's end, and only for the second: one reply is too little history.
    const order = run.seen.map((e) => e.kind);
    assert.ok(order.lastIndexOf("finished") < order.indexOf("suggestion"));
    assert.equal(order.filter((kind) => kind === "suggestion").length, 1);
    // One more request, on the turn's own prefix, and nothing of it in the chat.
    const asked = fake.requests.filter(({ body }) =>
      JSON.stringify(body.messages?.at(-1) ?? "").includes("Predict the next message"),
    );
    assert.equal(asked.length, 1);
    const second = fake.requests.find(({ body }) =>
      JSON.stringify(body.messages?.at(-1) ?? "").includes("second"),
    );
    assert.deepEqual(asked[0].body.tools, second.body.tools);
    assert.deepEqual(asked[0].body.messages[0], second.body.messages[0]);
    const history = JSON.stringify(await sessions.history({ sessionKey: key }));
    assert.ok(!history.includes(guess));
    assert.ok(!history.includes("Predict the next message"));
  },
);
