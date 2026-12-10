import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { randomBytes } from "node:crypto";
import { applicationFixture } from "../helpers/application.js";
import { issue } from "../helpers/session-mcp.js";
import {
  activeSessionGrant,
  capabilityDirectory,
} from "../../server/features/mcp/session-capability.js";
import { MCP_SCOPES } from "../../server/features/mcp/oauth-provider.js";

// The folder a sandboxed session is granted `allow` on; whatever lies there, the
// session may have written.
const granted = (f, id) => capabilityDirectory(f.dataDir, id);
const writeAsSession = (file, value) => {
  fs.mkdirSync(path.dirname(file), { recursive: true, mode: 0o700 });
  fs.writeFileSync(file, JSON.stringify(value), { mode: 0o600 });
};
const everything = (id) => ({
  id: "forged",
  clientId: `session-${id}`,
  sessionId: id,
  scopes: [...MCP_SCOPES],
  projectIds: [],
  accountIds: [],
  connectionIds: [],
  ownedRunsOnly: false,
  allResources: true,
});

test("a session cannot raise its own AgentPier-tools grant by rewriting files in its folder", async (t) => {
  const f = await applicationFixture(t);
  const issued = await issue(f);
  const id = issued.session.id;
  const { generation } = issued.launch.agentpierTools;
  const [, , secret] = issued.token.split(".");
  const before = f.application.sessionMcp.check(issued.token).extra.grant;
  assert.deepEqual(before.scopes, ["catalog:read", "runs:read"]);

  // A forged record with the session's own credential and every scope.
  writeAsSession(path.join(granted(f, id), "active.json"), {
    generation,
    token: secret,
    accountId: "local-codex",
    tool: "codex",
    grant: everything(id),
  });
  const after = f.application.sessionMcp.check(issued.token).extra.grant;
  assert.deepEqual(after.scopes, ["catalog:read", "runs:read"]);
  assert.equal(after.allResources, undefined);
  assert.equal(after.ownedRunsOnly, true);
  assert.equal(after.id, `session-${id}`);
  assert.deepEqual(activeSessionGrant(f.dataDir, id).scopes, [
    "catalog:read",
    "runs:read",
  ]);

  // A forged record with a credential the session chose itself.
  const chosen = randomBytes(32).toString("hex");
  writeAsSession(path.join(granted(f, id), "active.json"), {
    generation,
    token: chosen,
    accountId: "local-codex",
    tool: "codex",
    grant: everything(id),
  });
  writeAsSession(path.join(granted(f, id), `${generation}.json`), {
    token: `${id}.${generation}.${chosen}`,
  });
  assert.throws(() => f.application.sessionMcp.check(`${id}.${generation}.${chosen}`), {
    status: 403,
  });
  assert.equal(
    f.application.sessionMcp.check(issued.token).extra.grant.allResources,
    undefined,
  );
});

test("a session that deletes everything in its folder does not undo a revocation", async (t) => {
  const f = await applicationFixture(t);
  const issued = await issue(f);
  const id = issued.session.id;
  await f.application.sessionMcp.revoke(id);
  fs.rmSync(granted(f, id), { recursive: true, force: true });
  await assert.rejects(
    f.application.sessionMcp.prepare({
      id,
      account: f.application.accounts.get("local-codex"),
      cwd: f.project,
      launch: { args: [], env: {} },
      selection: issued.session.agentpierTools.selection,
    }),
    { status: 403 },
  );
});

test("a record left in the session's folder by an older release is not trusted; a reload grants again", async (t) => {
  const f = await applicationFixture(t);
  const issued = await issue(f);
  const id = issued.session.id;
  const { generation } = issued.launch.agentpierTools;
  const [, , secret] = issued.token.split(".");
  // The layout before this change: the server's record beside the credential.
  fs.rmSync(path.join(f.dataDir, "session-mcp-grants"), { recursive: true, force: true });
  writeAsSession(path.join(granted(f, id), "active.json"), {
    generation,
    token: secret,
    accountId: "local-codex",
    tool: "codex",
    grant: everything(id),
  });
  assert.throws(() => f.application.sessionMcp.check(issued.token), { status: 403 });
  assert.equal(activeSessionGrant(f.dataDir, id), null);

  const launch = await f.application.sessionMcp.prepare({
    id,
    account: f.application.accounts.get("local-codex"),
    cwd: f.project,
    launch: { args: [], env: {} },
    selection: issued.session.agentpierTools.selection,
    replace: true,
  });
  await f.application.sessions.save({
    ...(await f.application.sessions.metadata(id)),
    agentpierTools: launch.agentpierTools,
  });
  const file = path.join(granted(f, id), `${launch.agentpierTools.generation}.json`);
  const { token } = JSON.parse(fs.readFileSync(file, "utf8"));
  const grant = f.application.sessionMcp.check(token).extra.grant;
  assert.deepEqual(grant.scopes, ["catalog:read", "runs:read"]);
  assert.equal(fs.existsSync(path.join(granted(f, id), "active.json")), false);
});

test("the session's plugin folder follows no link planted in its own folder", async (t) => {
  const { sessionMcpLaunch } =
    await import("../../server/features/mcp/session-launch.js");
  const root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "session-mcp-ln-")));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const folder = path.join(root, "session-mcp", "planted");
  const outside = path.join(root, "owner");
  fs.mkdirSync(folder, { recursive: true, mode: 0o700 });
  fs.mkdirSync(outside);
  fs.chmodSync(outside, 0o755);
  fs.symlinkSync(outside, path.join(folder, "plugin"));
  assert.throws(() =>
    sessionMcpLaunch(
      { args: [], env: {} },
      "claude",
      folder,
      path.join(folder, "credential.json"),
      path.join(root, "mcp.sock"),
    ),
  );
  assert.deepEqual(fs.readdirSync(outside), []);
  assert.equal(fs.statSync(outside).mode & 0o777, 0o755);
});

test("a session's secret under another session's id is refused", async (t) => {
  const f = await applicationFixture(t);
  const a = await issue(f);
  const b = await issue(f);
  const [, , secretA] = a.token.split(".");
  const [idB, generationB] = b.token.split(".");
  assert.throws(
    () => f.application.sessionMcp.check(`${idB}.${generationB}.${secretA}`),
    {
      status: 403,
    },
  );
  assert.equal(f.application.sessionMcp.check(b.token).sessionId, idB);
});

test("the plugin's manifest folder follows no link planted in the plugin folder", async (t) => {
  const { sessionMcpLaunch } =
    await import("../../server/features/mcp/session-launch.js");
  const root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "session-mcp-ln-")));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const folder = path.join(root, "session-mcp", "planted");
  const outside = path.join(root, "owner");
  fs.mkdirSync(path.join(folder, "plugin"), { recursive: true, mode: 0o700 });
  fs.mkdirSync(outside);
  fs.chmodSync(outside, 0o755);
  fs.symlinkSync(outside, path.join(folder, "plugin", ".claude-plugin"));
  assert.throws(() =>
    sessionMcpLaunch(
      { args: [], env: {} },
      "claude",
      folder,
      path.join(folder, "credential.json"),
      path.join(root, "mcp.sock"),
    ),
  );
  assert.deepEqual(fs.readdirSync(outside), []);
  assert.equal(fs.statSync(outside).mode & 0o777, 0o755);
});
