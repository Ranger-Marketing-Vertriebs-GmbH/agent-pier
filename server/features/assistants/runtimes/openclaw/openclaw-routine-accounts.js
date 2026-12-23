import fs from "node:fs";
import path from "node:path";
import { DatabaseSync } from "node:sqlite";
import { atLeast } from "../../../tools/cli-version-compare.js";

// The inference account a routine runs on (docs/assistant-runtime-updates.md,
// "Routine inference accounts"). An agent-turn job may carry a recorded account
// (`inferenceBinding`), which its runs then use instead of its agent's.
//
// OpenClaw 2026.11.13, the rollback target, requires one for a job that runs on a
// stored account (an AgentPier-held ChatGPT login is one: `openai/<model>@<profileId>`):
// without it each run refuses with "Automation has no recorded inference account". It
// records the account when a job is created and on a `cron.update` that selects
// `model@profile`.
//
// OpenClaw 2026.12.18 records none for a new job and selects the account of a job
// without one like a chat turn does, so such a job follows its agent. A job migrated
// from 2026.11.13 keeps its recorded account, and a model change removes it.
//
// Adoption here: a job whose recorded account is not its agent's (on the rollback
// target also a job without one) selects the agent's account with `model@profile`
// and gets its own model choice back in a second update, so the job still follows the
// agent's model. A job that names `model@profile` itself keeps its choice.
// Idempotent: jobs on their agent's account are left alone.

/** The first OpenClaw version that runs a job without a recorded account. */
export const unrecordedAccountsRuntime = "2026.12.18";
/** Whether OpenClaw `version` refuses a stored-account job without a recorded account. */
export const accountRequired = (version) =>
  typeof version === "string" && !atLeast(version, unrecordedAccountsRuntime);

const busyMs = 5000;
const text = (value) => (typeof value === "string" && value ? value : null);

/** `{ provider, model, profileId }` of a model reference or `{ primary }`; or null. */
export function modelAccount(ref) {
  const value = text(typeof ref === "string" ? ref : ref?.primary);
  if (!value) return null;
  // A profile id may itself hold "@" (an e-mail); a model never does.
  const at = value.indexOf("@");
  const model = at < 0 ? value : value.slice(0, at);
  const slash = model.indexOf("/");
  if (slash <= 0) return null;
  return {
    provider: model.slice(0, slash),
    model,
    profileId: at < 0 ? null : text(value.slice(at + 1)),
  };
}

/**
 * The recorded account of every job in OpenClaw's cron store (`state/openclaw.sqlite`,
 * opened read-only), job id → `{ provider, profileId }`; null when the store or its
 * layout is not there, which counts every job as unbound.
 */
export function readAccountBindings(stateDir) {
  const file = path.join(stateDir || "", "state", "openclaw.sqlite");
  if (!stateDir || !fs.existsSync(file)) return null;
  let db;
  try {
    db = new DatabaseSync(file, { readOnly: true });
    db.exec(`PRAGMA busy_timeout = ${busyMs}`);
    const rows = db
      .prepare(
        "SELECT job_id AS id, json_extract(job_json, '$.inferenceBinding.provider') AS provider, json_extract(job_json, '$.inferenceBinding.profileId') AS profileId FROM cron_jobs",
      )
      .all();
    return new Map(
      rows
        .filter((row) => text(row.profileId))
        .map((row) => [row.id, { provider: row.provider, profileId: row.profileId }]),
    );
  } catch {
    return null;
  } finally {
    db?.close();
  }
}

/**
 * The jobs (routines, routine-definition.js) that adopt an account: `{ id, agentId,
 * adopt, restore }`, `adopt` the `model@profile` to select, `restore` the job's own
 * model afterwards (null: the agent's; undefined: no second update). `agents` maps an
 * agent id to its model reference, `bindings` is readAccountBindings's answer.
 * `required`: the runtime refuses a job without a recorded account (accountRequired),
 * so a job without one adopts too; otherwise only a job that records another one.
 */
export function accountAdoptions({ jobs, agents, bindings, required = false }) {
  const adoptions = [];
  for (const job of jobs) {
    // An agent turn in its own or a chat's session; a main-session event runs none.
    if (!job?.prompt || job.target?.kind === "main" || !agents.has(job.agentId)) continue;
    const own = modelAccount(job.prompt.model);
    const agent = modelAccount(agents.get(job.agentId));
    let adopt, restore;
    if (own?.profileId) {
      adopt = job.prompt.model;
      restore = undefined;
    } else {
      // The job's provider must be the account's: another one runs on its key.
      if (!agent?.profileId || (own && own.provider !== agent.provider)) continue;
      adopt = `${own?.model ?? agent.model}@${agent.profileId}`;
      restore = own?.model ?? null;
    }
    const wanted = modelAccount(adopt).profileId;
    const recorded = bindings?.get(job.id)?.profileId;
    if (required ? bindings && recorded === wanted : !recorded || recorded === wanted)
      continue;
    adoptions.push({ id: job.id, agentId: job.agentId, adopt, restore });
  }
  return adoptions;
}

const modelPatch = (id, model) => ({
  id,
  patch: { payload: { kind: "agentTurn", model } },
});
const entryModels = (config) => {
  const entries = config?.agents?.entries;
  const list = Array.isArray(entries)
    ? entries.map((entry) => [entry?.id, entry?.model])
    : Object.entries(entries || {}).map(([id, entry]) => [id, entry?.model]);
  return new Map(list.filter(([id, model]) => text(id) && model));
};

/**
 * Adopts the accounts of every job (of `agentId` alone when given) through the Gateway
 * (`call`); `list` answers the routines (openclaw-routines.js). Resolves `{ adopted,
 * failed }`: job ids, and `{ id, agentId, message }` for a job OpenClaw refused (no
 * usable account: logged out, expired, another provider), whose runs keep failing
 * with the account reason (routine-failures.js) until its account is usable.
 * `version` is the running OpenClaw's (accountRequired).
 */
export async function adoptRoutineAccounts({ call, list, stateDir, agentId, version }) {
  const { config } = (await call("config.get", {})) || {};
  const agents = entryModels(config);
  const jobs = (await list({ agentId })).filter(
    (j) => !agentId || j?.agentId === agentId,
  );
  const adoptions = accountAdoptions({
    jobs,
    agents,
    bindings: readAccountBindings(stateDir),
    required: accountRequired(version),
  });
  const adopted = [];
  const failed = [];
  for (const { id, agentId: owner, adopt, restore } of adoptions)
    try {
      await call("cron.update", modelPatch(id, adopt));
      if (restore !== undefined) await call("cron.update", modelPatch(id, restore));
      adopted.push(id);
    } catch (error) {
      failed.push({ id, agentId: owner, message: String(error?.message || error) });
    }
  return { adopted, failed };
}
