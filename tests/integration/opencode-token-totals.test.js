import test from "node:test";
import assert from "node:assert/strict";
import { finalizeObservability } from "../../server/features/chat/chat-observability.js";
import {
  NATIVE,
  openCodeHistory,
  recordedMessages,
  recordedSession,
  user,
} from "../helpers/opencode-history-fixture.js";

const usage = (cost, input, output, reasoning, read, write) => ({
  cost,
  tokens: { input, output, reasoning, cache: { read, write } },
});
const child = (id, values, parentID = NATIVE) => ({ id, parentID, ...values });

test("totals and cost come from the session and its subagents' sessions", async (t) => {
  const f = await openCodeHistory(t);
  f.add({
    ...usage(0.75, 1000, 200, 50, 4000, 100),
    time: { created: 1, updated: 1759312800000 },
  });
  f.add(child("ses_childa", usage(0.25, 100, 20, 5, 400, 10)));
  f.add(child("ses_childb", usage(0.05, 10, 2, 0, 40, 1)));
  f.add(child("ses_other", usage(9, 9, 9, 9, 9, 9), "ses_unrelated"));
  // No id OpenCode gives out (SESSION_ID): not read, as the events ignore it.
  f.add(child("ses_a-b", usage(9, 9, 9, 9, 9, 9)));
  const page = await f.history.readPage(f.session, NATIVE);
  const { totals } = page.observability;
  assert.deepEqual(
    [totals.totalTokens, totals.reasoningTokens, totals.source, totals.observedAt],
    [5350, 50, "opencode-session", "2025-10-01T10:00:00.000Z"],
  );
  assert.deepEqual(totals.cost, { usd: 0.75, scope: "session" });
  const final = finalizeObservability(page.observability, {
    status: "running",
    tool: "opencode",
  });
  assert.equal(final.totals.totalTokens, 5350);
  assert.deepEqual(
    [final.totals.subagents.count, final.totals.subagents.totalTokens],
    [2, 535 + 53],
  );
  assert.ok(Math.abs(final.totals.subagents.costUsd - 0.3) < 1e-9);
});

test("the recorded session's totals are the sums OpenCode reports, in both sources", async (t) => {
  const f = await openCodeHistory(t);
  const { info, children } = recordedSession();
  const at = { location: { directory: f.cwd } };
  f.add({ ...info, ...at }, recordedMessages());
  for (const entry of children) f.add({ ...entry, ...at });
  const read = async () => (await f.history.readPage(f.session, NATIVE)).observability;
  const live = await read();
  assert.deepEqual(
    [live.totals.inputTokens, live.totals.outputTokens, live.totals.totalTokens],
    [316, 89, 475],
  );
  // A model without a price costs 0 after real use, which is no known cost.
  assert.equal(live.totals.cost, null);
  const agent = finalizeObservability(live, { status: "running", tool: "opencode" });
  assert.deepEqual(
    agent.subagents.map((entry) => [entry.task, entry.usage.totalTokens]).sort(),
    [
      ["stopped task", 0],
      ["sub task", 15],
    ],
  );
  f.export();
  const stopped = await read();
  assert.deepEqual(stopped.totals, live.totals);
  // An export names no subagent sessions: their usage is unknown, not zero.
  assert.equal(stopped.subagentUsage, null);
});

test("only the first page has totals", async (t) => {
  const f = await openCodeHistory(t);
  f.add(
    usage(0.1, 1, 1, 0, 0, 0),
    Array.from({ length: 60 }, (_, i) => user(`m${i}`)),
  );
  const first = await f.history.readPage(f.session, NATIVE);
  assert.equal(first.observability.totals.totalTokens, 2);
  const older = await f.history.readPage(f.session, NATIVE, first.next);
  assert.equal(older.observability.totals, undefined);
  assert.equal(older.observability.subagentUsage, undefined);
});

test("unusable counts leave totals unknown and a subagent without them unavailable", async (t) => {
  const f = await openCodeHistory(t);
  f.add({ cost: null, tokens: null }, [user("ask")]);
  f.add(child("ses_childa", usage(0.25, 100, 20, 5, 400, 10)));
  f.add(child("ses_childb", { cost: null, tokens: "many" }));
  const page = await f.history.readPage(f.session, NATIVE);
  assert.equal(page.messages.length, 1);
  assert.equal(page.observability.totals, null);
  assert.deepEqual(Object.keys(page.observability.subagentUsage.agents), ["ses_childa"]);
  assert.equal(page.observability.subagentUsage.unavailable, 1);
});
