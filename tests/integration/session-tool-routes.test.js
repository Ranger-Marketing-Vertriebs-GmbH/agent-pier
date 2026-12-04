import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { applicationFixture } from "../helpers/application.js";

const timeout = 30000;

// A coding CLI stand-in that stays alive (also as Codex's app-server backend).
function idleCli(f) {
  const executable = path.join(f.root, "idle-cli.cjs");
  fs.writeFileSync(executable, `#!${process.execPath}\nsetInterval(() => {}, 1000);\n`, {
    mode: 0o700,
  });
  f.application.accounts.command = () => ({ command: executable, args: [], env: {} });
}

/** An app with REA "installed": its managed row, bound to no CLI. */
async function fixture(t) {
  const f = await applicationFixture(t);
  idleCli(f);
  const row = f.application.mcpServers.create(
    {
      name: "rea",
      transport: "stdio",
      command: process.execPath,
      args: ["-e", "setInterval(() => {}, 1000)"],
      env: { REA_KEY: "value" },
    },
    { managed: { tool: "rea" } },
  );
  return Object.assign(f, { row });
}

async function launch(f, extra = {}) {
  const response = await f.request("/api/sessions", {
    method: "POST",
    body: { accountId: "local-codex", cwd: f.project, agentbus: false, ...extra },
  });
  const text = await response.text();
  return { status: response.status, body: text ? JSON.parse(text) : null };
}

const put = (f, session, body) =>
  f.request(`/api/sessions/${session.id}/tool-access`, { method: "PUT", body });
const specFolder = (f, session) => f.application.sessionTools.folder(session.id);

test("a session gets REA only when its launch grants it", { timeout }, async (t) => {
  const f = await fixture(t);
  const plain = await launch(f);
  assert.equal(plain.status, 201, JSON.stringify(plain.body));
  assert.equal(plain.body.toolAccess, undefined);
  assert.equal(fs.existsSync(specFolder(f, plain.body)), false);
  const granted = await launch(f, { toolAccess: ["rea"] });
  assert.equal(granted.status, 201, JSON.stringify(granted.body));
  assert.deepEqual(granted.body.toolAccess, ["rea"]);
  const spec = path.join(specFolder(f, granted.body), "rea.json");
  assert.equal(JSON.parse(fs.readFileSync(spec, "utf8")).env.REA_KEY, "value");
  // No CLI profile holds REA: the binding is gone for good.
  assert.deepEqual(f.application.mcpServers.targetsOf(f.row.id).clis, []);
  // Anything but REA or Craft Anything is refused before a session starts.
  assert.equal((await launch(f, { toolAccess: ["github"] })).status, 400);
  const stopped = await f.request(`/api/sessions/${granted.body.id}/stop`, {
    method: "POST",
  });
  assert.equal(stopped.status, 200, await stopped.text());
  const removed = await f.request(`/api/sessions/${granted.body.id}`, {
    method: "DELETE",
  });
  assert.ok(removed.ok, String(removed.status));
  assert.equal(fs.existsSync(specFolder(f, granted.body)), false);
});

test("PUT tool-access changes the grant for the next reload", { timeout }, async (t) => {
  const f = await fixture(t);
  const { body: session } = await launch(f);
  const saved = await put(f, session, { tools: ["craft-anything", "rea"] });
  assert.equal(saved.status, 200, await saved.clone().text());
  assert.deepEqual(await saved.json(), { tools: ["rea", "craft-anything"] });
  // Audited as a grant change of the session, never which tools.
  const [row] = f.application.audit.list({ action: "session.updated" }).events;
  assert.equal(row.sessionId, session.id);
  assert.equal(row.details.kind, "tool-grants");
  assert.equal(/rea|craft/i.test(JSON.stringify(row.details)), false);
  const state = await (await f.request("/api/state")).json();
  assert.deepEqual(state.sessions.find((item) => item.id === session.id).toolAccess, [
    "rea",
    "craft-anything",
  ]);
  for (const body of [{ tools: ["github"] }, { tools: [], extra: 1 }, { tools: "rea" }])
    assert.equal((await put(f, session, body)).status, 400, JSON.stringify(body));
  assert.equal((await put(f, { id: "gone" }, { tools: [] })).status, 404);
  const cleared = await put(f, session, { tools: [] });
  assert.deepEqual(await cleared.json(), { tools: [] });
  const after = await (await f.request("/api/state")).json();
  assert.equal(
    after.sessions.find((item) => item.id === session.id).toolAccess,
    undefined,
  );
});
