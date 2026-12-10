import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { applicationFixture } from "../helpers/application.js";
import { issue, connect } from "../helpers/session-mcp.js";
import { grantDirectory } from "../../server/features/mcp/session-capability.js";

test("revoked session tools can be granted again and return with the next reload", async (t) => {
  const f = await applicationFixture(t);
  const issued = await issue(f);
  const id = issued.session.id;
  const client = await connect(t, f, issued);
  await f.application.sessionMcp.revoke(id);
  await assert.rejects(client.listTools());
  const revoked = path.join(grantDirectory(f.dataDir, id), "revoked.json");
  assert.equal(fs.existsSync(revoked), true);

  const restored = await f.application.sessionMcp.restore(id);
  assert.equal(fs.existsSync(revoked), false);
  // No live credential yet: the CLI's bridge only picks one up when it restarts.
  assert.equal(restored.agentpierTools.enabled, false);
  assert.equal(restored.agentpierTools.regranted, true);
  assert.deepEqual(
    restored.agentpierTools.selection,
    issued.launch.agentpierTools.selection,
  );
  await assert.rejects(client.listTools());
  // A reload prepares the session's selection again with a fresh credential.
  const launch = await f.application.sessionMcp.prepare({
    id,
    account: f.application.accounts.get("local-codex"),
    cwd: f.project,
    launch: { args: [], env: {} },
    selection: restored.agentpierTools.selection,
    replace: true,
  });
  assert.equal(launch.agentpierTools.enabled, true);
  assert.notEqual(
    launch.agentpierTools.generation,
    issued.launch.agentpierTools.generation,
  );
  const restoredEvents = f.application.audit.list({ action: "mcp.restored" }).events;
  assert.equal(restoredEvents.length, 1);
  assert.equal(restoredEvents[0].resourceId, id);
});

test("a session without tools or one still granted cannot be granted again", async (t) => {
  const f = await applicationFixture(t);
  const issued = await issue(f);
  await assert.rejects(f.application.sessionMcp.restore(issued.session.id), {
    status: 409,
  });
  const plain = await f.application.sessions.create({
    id: "plain-session",
    name: "Without tools",
    tool: "codex",
    accountId: "local-codex",
    cwd: f.project,
    command: process.execPath,
    args: ["-e", "setInterval(() => {}, 1000)"],
  });
  await assert.rejects(f.application.sessionMcp.restore(plain.id), { status: 409 });
});

test("the owner can grant tools again to a session revoked before the update; the session record decides", async (t) => {
  const f = await applicationFixture(t);
  const issued = await issue(f);
  const id = issued.session.id;
  await f.application.sessionMcp.revoke(id);
  // Revoked by a release that kept the marker in the session's own folder.
  fs.rmSync(grantDirectory(f.dataDir, id), { recursive: true, force: true });
  const restored = await f.application.sessionMcp.restore(id);
  assert.equal(restored.agentpierTools.regranted, true);
  assert.equal(restored.agentpierTools.enabled, false);
  // Granted again already: not twice.
  await assert.rejects(f.application.sessionMcp.restore(id), { status: 409 });
  // Never revoked: a marker alone grants nothing either.
  const other = await issue(f);
  fs.mkdirSync(grantDirectory(f.dataDir, other.session.id), { recursive: true });
  fs.writeFileSync(
    path.join(grantDirectory(f.dataDir, other.session.id), "revoked.json"),
    "{}",
  );
  await assert.rejects(f.application.sessionMcp.restore(other.session.id), {
    status: 409,
  });
});

test("a session revoked again after Grant again can be granted again; without a revoke it cannot", async (t) => {
  const f = await applicationFixture(t);
  const issued = await issue(f);
  const id = issued.session.id;
  await f.application.sessionMcp.revoke(id);
  await f.application.sessionMcp.restore(id);
  // Without a revoke in between: still waiting for the reload, not twice.
  await assert.rejects(f.application.sessionMcp.restore(id), { status: 409 });
  const revoked = await f.application.sessionMcp.revoke(id);
  assert.equal(revoked.agentpierTools.enabled, false);
  assert.equal(revoked.agentpierTools.regranted, undefined);
  const restored = await f.application.sessionMcp.restore(id);
  assert.equal(restored.agentpierTools.regranted, true);
});
