import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { DatabaseSync } from "node:sqlite";
import { routineFixture } from "../helpers/native-routines-fixture.js";

// A job created on OpenClaw 2026.11.13 or before records the account it runs on (an
// AgentPier-held ChatGPT login). The Gateway's start and an agent's model change move
// one that records another login to its agent's (openclaw-routine-accounts.js), every
// agent's jobs, AgentPier's routines or not; a job without a record is left alone.
const profileId = "openai:owner@example.invalid";
// OpenClaw's cron store with `ids` recorded on a login that is gone.
function recorded(t, f, ids) {
  const state = fs.mkdtempSync(path.join(os.tmpdir(), "openclaw-cron-"));
  t.after(() => fs.rmSync(state, { recursive: true, force: true }));
  f.assistants.runtime.paths = { ...f.assistants.runtime.paths, state };
  fs.mkdirSync(path.join(state, "state"));
  const db = new DatabaseSync(path.join(state, "state", "openclaw.sqlite"));
  db.exec("CREATE TABLE cron_jobs (job_id TEXT, job_json TEXT)");
  const inferenceBinding = { provider: "openai", profileId: "openai:gone" };
  for (const id of ids)
    db.prepare("INSERT INTO cron_jobs VALUES (?, ?)").run(
      id,
      JSON.stringify({ inferenceBinding }),
    );
  db.close();
}

function withAgentModel(f, model) {
  const call = f.assistants.runtime.client.call;
  f.assistants.runtime.client.call = async (method, input) => {
    if (method === "config.get") {
      const runtimeAgentId = f.store.getAssistant(f.id).runtimeAgentId;
      return { config: { agents: { entries: { [runtimeAgentId]: { model } } } } };
    }
    return call(method, input);
  };
}
const updates = (f) =>
  f.calls.filter((c) => c.method === "cron.update").map((c) => c.input.patch.payload);

test("the Gateway's start moves recorded jobs to the agent's ChatGPT account", async (t) => {
  const f = routineFixture(t);
  withAgentModel(f, `openai/gpt-6-astra@${profileId}`);
  await f.routines.create(f.id, f.input);
  const agent = f.store.getAssistant(f.id);
  // Without a recorded account nothing is written.
  f.calls.length = 0;
  await f.routines.reconcile();
  assert.deepEqual(
    updates(f).filter((p) => p.model !== undefined),
    [],
  );
  recorded(t, f, ["job-0", "own-job"]);
  // A job the agent scheduled itself, outside AgentPier's routines.
  f.jobs.set("own-job", {
    id: "own-job",
    agentId: agent.runtimeAgentId,
    sessionTarget: "isolated",
    payload: { kind: "agentTurn", message: "Check the news." },
    state: {},
  });
  f.calls.length = 0;
  await f.routines.reconcile();
  const adopted = f.calls
    .filter((c) => c.method === "cron.update" && c.input.patch.payload?.model)
    .map((c) => c.input.id);
  assert.deepEqual(adopted.sort(), ["job-0", "own-job"]);
  // Each adopts the account, then follows the agent's model again.
  assert.deepEqual(
    updates(f).filter((p) => p.model !== undefined),
    [
      { kind: "agentTurn", model: `openai/gpt-6-astra@${profileId}` },
      { kind: "agentTurn", model: null },
      { kind: "agentTurn", model: `openai/gpt-6-astra@${profileId}` },
      { kind: "agentTurn", model: null },
    ],
  );
});

test("an agent on a configured key records nothing; a refused account is reported", async (t) => {
  const f = routineFixture(t);
  withAgentModel(f, { primary: "fixture/fixture-model" });
  await f.routines.create(f.id, f.input);
  recorded(t, f, ["job-0"]);
  f.calls.length = 0;
  await f.routines.adoptAccounts(f.store.getAssistant(f.id));
  assert.deepEqual(updates(f), []);

  withAgentModel(f, `openai/gpt-6-astra@${profileId}`);
  const call = f.assistants.runtime.client.call;
  f.assistants.runtime.client.call = async (method, input) => {
    if (method === "cron.update" && input.patch.payload?.model)
      throw new Error("The selected automation account is unavailable.");
    return call(method, input);
  };
  const warnings = [];
  const warn = console.warn;
  console.warn = (line) => warnings.push(line);
  t.after(() => (console.warn = warn));
  await f.routines.adoptAccounts(f.store.getAssistant(f.id));
  assert.equal(warnings.length, 1);
  assert.match(warnings[0], /job-0 .* has no usable model account: The selected/);
});
