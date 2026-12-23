import test from "node:test";
import { contractTimeout } from "../helpers/contract-timeout.js";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { DatabaseSync } from "node:sqlite";
import { setTimeout as delay } from "node:timers/promises";
import { GuardedRuntimeSupervisor as RuntimeSupervisor } from "../helpers/process-guard.js";
import { runtimeManifest } from "../../server/features/assistants/runtimes/openclaw/runtime-manifest.js";
import { runtimeFor } from "../../server/features/assistants/runtimes/runtime-for.js";
import { readAccountBindings } from "../../server/features/assistants/runtimes/openclaw/openclaw-routine-accounts.js";
import { runFailure } from "../../server/features/assistants/routine-failures.js";
import { fakeAccess } from "../helpers/fake-chatgpt.js";

// Which account an agent-turn job on a stored account (an AgentPier-held ChatGPT
// login) runs on. OpenClaw 2026.11.13 refused every run of such a job without a
// recorded inference account; 2026.12.18 records none and selects the agent's like a
// chat turn, while a job migrated from 2026.11.13 keeps the account it recorded
// (openclaw-routine-accounts.js). The fixture contracts run on a configured provider
// key, which needs none, so they never see it. Synthetic tokens only, and nothing
// leaves the host: the proxy variables point at a closed local port, so a run that
// passes the account selection ends at the model request instead.
const installed = process.env.AGENTPIER_ASSISTANT_PROVIDER_RUNTIME;
const profileId = "openai:routine-account@example.invalid";
const model = "openai/gpt-5.6-terra";

function closedProxy(t) {
  const proxies = ["HTTPS_PROXY", "HTTP_PROXY", "https_proxy", "http_proxy"];
  const names = [...proxies, "NO_PROXY", "no_proxy"];
  const saved = Object.fromEntries(names.map((n) => [n, process.env[n]]));
  for (const name of names) delete process.env[name];
  for (const name of proxies) process.env[name] = "http://127.0.0.1:9";
  t.after(() => {
    for (const [name, value] of Object.entries(saved))
      if (value === undefined) delete process.env[name];
      else process.env[name] = value;
  });
}

// Records an account on a job in OpenClaw's cron store while its Gateway is stopped,
// as a job created on 2026.11.13 carries it after the update.
function record(stateDir, id, binding) {
  const db = new DatabaseSync(path.join(stateDir, "state", "openclaw.sqlite"));
  try {
    db.prepare(
      "UPDATE cron_jobs SET job_json = json_set(job_json, '$.inferenceBinding', json(?)) WHERE job_id = ?",
    ).run(JSON.stringify(binding), id);
  } finally {
    db.close();
  }
}

test(
  "routines run on an AgentPier-held ChatGPT account: new ones unrecorded, another recorded one adopted",
  { skip: !installed, timeout: contractTimeout(400000) },
  async (t) => {
    const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), "assistant-routine-account-"));
    const app = path.join(installed, "app/node_modules/openclaw");
    const runtime = new RuntimeSupervisor({
      dataDir,
      install: async () => ({
        version: runtimeManifest.version,
        nodePath: path.join(installed, "node/bin/node"),
        entryPath: path.join(app, "openclaw.mjs"),
      }),
    });
    closedProxy(t);
    t.after(async () => {
      try {
        await runtime.stop();
      } finally {
        fs.rmSync(dataDir, { recursive: true, force: true });
      }
    });
    await runtime.start();
    const { models, agents, routines } = runtimeFor(null, runtime);
    const identity = { accountId: "acct", email: "routine-account@example.invalid" };
    const login = (expires = Date.now() + 3 * 3600_000) =>
      models.writeAccess({
        profileId,
        credential: {
          access: fakeAccess({ ...identity, expires }),
          expires,
          ...identity,
        },
      });
    const bindings = () => readAccountBindings(runtime.paths.state);
    // The cause of a forced run's failure ("ok" for none), once it finished.
    const ran = async (id) => {
      const since = Date.now() - 1;
      await routines.run({ id, force: true });
      // A model request that cannot connect is retried eight times, about 85 s.
      for (let i = 0; i < 400; i++) {
        const { entries } = await routines.runs({ id, limit: 5 });
        const entry = entries.find((e) => e.runAtMs > since && e.status);
        if (entry) return runFailure(entry) ?? { reason: "ok" };
        await delay(500);
      }
      assert.fail(`no run of ${id}`);
    };
    const routine = (name) => ({
      name,
      agentId,
      enabled: false,
      schedule: { kind: "cron", expression: "0 9 * * *" },
      target: { kind: "own" },
      prompt: { text: `ROUTINE_ACCOUNT_CONTRACT ${name}`, tools: [] },
      delivery: { kind: "none" },
    });

    // An agent on an AgentPier-held ChatGPT login (AssistantConfig.apply).
    await login();
    const workspace = path.join(dataDir, "workspace");
    fs.mkdirSync(workspace);
    const { agentId } = await agents.create({
      name: "ap-account",
      workspace,
      model: `${model}@${profileId}`,
    });
    await agents.waitListed({ agentId });
    // OpenClaw 2026.12.18 records no account for a new job and runs it on its
    // agent's, as a chat turn does: nothing to adopt, and no account refusal.
    const fresh = await routines.add({ routine: routine("fresh") });
    assert.equal(bindings().has(fresh.id), false, "readable store, nothing recorded");
    assert.deepEqual(await routines.adoptAccounts(), { adopted: [], failed: [] });
    const first = await ran(fresh.id);
    t.diagnostic(`unrecorded run=${JSON.stringify(first)}`);
    assert.notEqual(first.reason, "account");
    assert.doesNotMatch(first.message ?? "", /inference account/);

    // A job from 2026.11.13 whose agent has moved to another login since: it still
    // records the earlier account. The repair after the Gateway is ready drops it, so
    // the job follows its agent again; its prompt and tools stay.
    const old = await routines.add({ routine: routine("old") });
    await runtime.stop();
    record(runtime.paths.state, old.id, {
      provider: "openai",
      profileId: "openai:earlier-account@example.invalid",
    });
    await runtime.start();
    const kept = bindings().get(old.id)?.profileId;
    t.diagnostic(`recorded after the start=${kept}`);
    assert.equal(kept, "openai:earlier-account@example.invalid");
    const repair = await routines.adoptAccounts();
    assert.deepEqual(repair, { adopted: [old.id], failed: [] });
    assert.notEqual(
      bindings().get(old.id)?.profileId,
      "openai:earlier-account@example.invalid",
    );
    const [adopted] = (await routines.list({ agentId })).filter((r) => r.id === old.id);
    assert.equal(adopted.prompt.model, undefined);
    assert.equal(adopted.prompt.text, "ROUTINE_ACCOUNT_CONTRACT old");
    assert.deepEqual(adopted.prompt.tools, []);
    // Idempotent: nothing left to adopt.
    assert.deepEqual(await routines.adoptAccounts(), { adopted: [], failed: [] });

    // A renewed token (AgentPier's vault) keeps the account usable.
    await login(Date.now() + 4 * 3600_000);
    const renewed = await ran(old.id);
    t.diagnostic(`adopted run=${JSON.stringify(renewed)}`);
    assert.notEqual(renewed.reason, "account");
  },
);
