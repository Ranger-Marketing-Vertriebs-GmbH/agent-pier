// test-runner-timeout-ms: 300000
// A real OpenCode 2 session as the chat reads it: over its server, and with
// `session export` once that is gone. Skipped without AGENTPIER_TEST_OPENCODE.
import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { ProviderHistory } from "../../server/features/chat/provider-history.js";
import { cliDriver } from "../../server/features/clis/drivers.js";
import { MODEL, OTHER_MODEL, realOpenCode } from "../helpers/opencode-real.js";

const NATIVE = "ses_history000000000000000000";

test("a real session reads the same over its server and from an export", async (t) => {
  const opencode = await realOpenCode(t);
  if (!opencode) return;
  const server = await opencode.serve();
  const { client } = server;
  const cwd = fs.realpathSync(opencode.work);
  let state = server;
  const history = new ProviderHistory({ home: cwd, serverState: () => state });
  history.environment = () => opencode.env;
  history.executable = () => opencode.bin;
  t.after(() => history.close());
  const session = { id: "local", tool: "opencode", accountId: "one", cwd };

  const at = `/api/session/${NATIVE}`;
  // Before the session exists, in both sources: the chat waits, a reload goes on.
  for (state of [server, null]) {
    await assert.rejects(history.readPage(session, NATIVE), { status: 404 });
    assert.deepEqual(await history.readReloadContext(session, NATIVE), {});
  }
  state = server;
  await client.post("/api/session", { id: NATIVE });
  const active = async () => Object.keys((await client.get("/api/session/active")).data);
  const until = async (check, what) => {
    for (const end = Date.now() + 60_000; Date.now() < end;) {
      const value = await check();
      if (value) return value;
      await new Promise((resolve) => setTimeout(resolve, 50));
    }
    assert.fail(`timed out waiting for ${what}`);
  };
  const ended = async (message) => {
    const { data } = await client.get(`${at}/message?limit=200&order=asc`);
    const from = data.findIndex(({ id }) => id === message);
    return from >= 0 && data.slice(from).some(({ type }) => type === "idle");
  };
  const ask = async (text) => {
    const { data } = await client.post(`${at}/prompt`, { text });
    await until(() => ended(data.id), `the turn of "${text}"`);
  };
  const read = async () => {
    const pages = [];
    for (let page, next = null; !page || next; next = page.next) {
      page = await history.readPage(session, NATIVE, next);
      pages.unshift(page);
    }
    return { newest: pages.at(-1), rows: pages.flatMap((page) => page.messages) };
  };

  await ask('TOOL:write {"path":"a.txt","content":"one\\n"}');
  await ask('TOOL:edit {"path":"a.txt","oldString":"one","newString":"two"}');
  await ask('TOOL:shell {"command":"echo shown"}');
  await client.post(`${at}/model`, { model: OTHER_MODEL });
  for (let i = 0; i < 25; i++) await ask(`hello ${i}`);
  await ask('TOOL:subagent {"agent":"general","description":"Look","prompt":"hi"}');
  await until(async () => !(await active()).length, "the subagent");

  const live = await read();
  assert.deepEqual(
    live.rows.filter((row) => row.text.startsWith("hello")).map((row) => row.text),
    Array.from({ length: 25 }, (_, i) => `hello ${i}`),
  );
  const tool = (name) => live.rows.find((row) => row.toolName === name);
  assert.equal(tool("write").fileChanges[0].operation, "create");
  assert.deepEqual(
    [tool("edit").fileChanges[0].added, tool("edit").fileChanges[0].removed],
    [1, 1],
  );
  assert.ok(tool("shell").text.includes("shown"));
  const seen = live.newest.observability;
  assert.equal(seen.context.modelId, `${OTHER_MODEL.providerID}/${OTHER_MODEL.id}`);
  assert.notEqual(OTHER_MODEL.id, MODEL.id);
  assert.ok(seen.totals.totalTokens > 0);
  const [agent] = seen.subagents;
  assert.deepEqual([agent.task, agent.status], ["Look", "completed"]);
  assert.ok(seen.subagentUsage.agents[agent.id].totalTokens > 0);
  const { readSubagent } = cliDriver("opencode").history;
  const child = await readSubagent(history, session, NATIVE, agent.id);
  assert.ok(child.messages.some((row) => row.role === "assistant"));

  // An undo in OpenCode: staged, taken back, staged and committed.
  const undone = live.rows.find((row) => row.text === "hello 20").id;
  const cursor = live.newest.next;
  const kept = live.rows.slice(
    0,
    live.rows.findIndex((row) => row.id === undone),
  );
  await client.post(`${at}/revert/stage`, { messageID: undone });
  await assert.rejects(history.readPage(session, NATIVE, cursor), { status: 409 });
  assert.deepEqual((await read()).rows, kept);
  await client.del(`${at}/revert`);
  assert.deepEqual((await read()).rows, live.rows);
  await client.post(`${at}/revert/stage`, { messageID: undone });
  await client.post(`${at}/revert/commit`, {});
  const committed = (await read()).rows;
  assert.deepEqual(committed, kept);

  await server.stop();
  // The server is gone, whether AgentPier knows that already or not.
  for (state of [server, null]) assert.deepEqual((await read()).rows, committed);
  const stopped = await readSubagent(history, session, NATIVE, agent.id);
  assert.deepEqual(stopped.messages, child.messages);
  assert.ok((await history.list(session)).some((entry) => entry.id === NATIVE));
  assert.ok(!fs.existsSync(path.join(cwd, "service.json")));
});
