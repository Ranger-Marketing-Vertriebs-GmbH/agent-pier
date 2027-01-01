import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs/promises";
import path from "node:path";
import { randomUUID } from "node:crypto";
import { applicationFixture } from "../helpers/application.js";
import {
  issue,
  connect,
  connectDoor,
  doorEntry,
  selection,
} from "../helpers/session-mcp.js";
import { capabilityDirectory } from "../../server/features/mcp/session-capability.js";

for (const tool of ["codex", "claude", "opencode"]) {
  test(`${tool}: native MCP config reaches the session tools through the door without OAuth`, async (t) => {
    const f = await applicationFixture(t);
    const issued = await issue(f, { tool });
    const { port, certFile } = f.application.sessionToolsDoor;
    const { entry, url, bearer, caFile } = await doorEntry(tool, issued.launch);
    assert.equal(url, `https://127.0.0.1:${port}/session/mcp`);
    // The bearer the stdio bridge sends: the credential file's token.
    assert.equal(bearer, issued.token);
    // The CLI trusts the door's certificate; a sandbox may read it and reach the port.
    assert.equal(caFile, certFile);
    assert.deepEqual(issued.launch.openPorts, [port]);
    assert.ok(
      issued.launch.sandboxGrants.some(
        (grant) => grant.access === "read" && grant.path === certFile,
      ),
    );
    const client = await connectDoor(t, { url, bearer, caFile });
    const listed = await client.listTools();
    assert.ok(listed.tools.some((item) => item.name === "projects_list"));
    assert.ok(!listed.tools.some((item) => item.name === "run_start"));
    const projects = await client.callTool({ name: "projects_list", arguments: {} });
    assert.equal(projects.isError, undefined);
    assert.equal(projects.structuredContent.items.length, 1);
    const denied = await client.callTool({ name: "run_start", arguments: {} });
    assert.equal(denied.isError, true);
    assert.equal(f.application.mcpAccess.listGrants().grants.length, 0);
    // The session record never holds the credential, and no CLI gets it in argv.
    const shortToken = issued.token.split(".").at(-1);
    assert.equal(JSON.stringify(issued.session).includes(shortToken), false);
    assert.equal(JSON.stringify(issued.launch.args).includes(shortToken), false);
    // agent_ask holds a call for up to about two minutes: every CLI waits 150 s.
    if (tool === "codex") {
      assert.equal(entry.tool_timeout_sec, 150);
      assert.equal(entry.bearer_token_env_var, "AGENTPIER_SESSION_TOKEN");
      const { AGENTPIER_SESSION_TOKEN: _token, ...env } = issued.launch.env;
      assert.equal(JSON.stringify(env).includes(shortToken), false);
    }
    if (tool === "claude") {
      assert.equal(entry.type, "http");
      assert.equal(entry.timeout, 150000);
      // Only the private plugin file holds it.
      assert.equal(JSON.stringify(issued.launch).includes(shortToken), false);
    }
    if (tool === "opencode") {
      assert.equal(entry.type, "remote");
      assert.equal(entry.oauth, false);
      assert.deepEqual(entry.timeout, { execution: 150000 });
      const { OPENCODE_CONFIG_CONTENT: _config, ...env } = issued.launch.env;
      assert.equal(JSON.stringify(env).includes(shortToken), false);
    }
    // Running sessions hold the URL: the restarted server listens at the same port.
    await f.restart();
    assert.equal(f.application.sessionToolsDoor.port, port);
    assert.equal(
      (await client.callTool({ name: "projects_list", arguments: {} })).isError,
      undefined,
    );
    assert.equal(
      (await f.request(`/api/sessions/${issued.session.id}/mcp`, { method: "DELETE" }))
        .status,
      200,
    );
    await assert.rejects(client.listTools());
    assert.equal(
      (await f.application.sessions.get(issued.session.id)).agentpierTools.enabled,
      false,
    );
    assert.equal(
      JSON.stringify(await (await f.request("/api/audit")).json()).includes(shortToken),
      false,
    );
  });
}

test("a launch whose CLI already trusts another CA file keeps the stdio bridge", async (t) => {
  const f = await applicationFixture(t);
  for (const [tool, variable] of [
    ["codex", "CODEX_CA_CERTIFICATE"],
    ["claude", "NODE_EXTRA_CA_CERTS"],
  ]) {
    const issued = await issue(f, { tool, env: { [variable]: "/corp/proxy-ca.pem" } });
    assert.equal(issued.launch.env[variable], "/corp/proxy-ca.pem");
    assert.equal(issued.launch.openPorts, undefined);
    const { entry } = await doorEntry(tool, issued.launch);
    assert.equal(entry.url, undefined);
    assert.match(JSON.stringify(entry), /session-stdio\.js/);
  }
});

test("without the door a session keeps the stdio bridge, which survives a restart", async (t) => {
  const f = await applicationFixture(t);
  f.application.sessionMcp.door = null;
  const issued = await issue(f, { tool: "claude" });
  assert.equal(JSON.stringify(issued.launch).includes(issued.token), false);
  assert.equal(issued.launch.openPorts, undefined);
  const plugin = issued.launch.args[issued.launch.args.indexOf("--plugin-dir") + 1];
  const config = JSON.parse(await fs.readFile(path.join(plugin, ".mcp.json"), "utf8"));
  assert.equal(config.mcpServers.agentpier_session.command, process.execPath);
  assert.equal(config.mcpServers.agentpier_session.timeout, 150000);
  const client = await connect(t, f, issued);
  assert.ok(
    (await client.listTools()).tools.some((item) => item.name === "projects_list"),
  );
  await f.restart();
  assert.equal(
    (await client.callTool({ name: "projects_list", arguments: {} })).isError,
    undefined,
  );
});

test("a credential the server holds waits for the session's lock before its check", async (t) => {
  const f = await applicationFixture(t);
  const issued = await issue(f);
  const sessions = f.application.sessions;
  const running = await sessions.get(issued.session.id);
  // A reload in progress: the session stopped, the new generation not yet recorded.
  await sessions.save({ ...running, status: "stopped", agentpierTools: undefined });
  let release;
  const held = new Promise((resolve) => (release = resolve));
  const reload = sessions.serial(async () => {
    await held;
    await sessions.save(running);
  });
  let settled = false;
  const verified = f.application.sessionMcp.verify(issued.token).finally(() => {
    settled = true;
  });
  await new Promise((resolve) => setTimeout(resolve, 100));
  assert.equal(settled, false);
  release();
  await reload;
  assert.equal((await verified).sessionId, issued.session.id);
  // A credential the server does not hold is refused at once, without waiting.
  await assert.rejects(
    f.application.sessionMcp.verify(`${issued.session.id}.x.${"ab".repeat(32)}`),
    { status: 403 },
  );
});

test("process exit, session identity mismatch and generation rotation reject old capabilities", async (t) => {
  const f = await applicationFixture(t);
  const issued = await issue(f);
  const id = issued.session.id;
  const session = await f.application.sessions.get(id);
  await f.application.sessions.save({ ...session, accountId: "local-claude" });
  assert.throws(() => f.application.sessionMcp.check(issued.token), { status: 403 });
  await f.application.sessions.save(session);
  const renewed = await f.application.sessionMcp.prepare({
    id,
    account: f.application.accounts.get("local-codex"),
    cwd: f.project,
    launch: { args: [], env: {} },
    selection: selection(),
  });
  assert.throws(() => f.application.sessionMcp.check(issued.token), { status: 403 });
  await f.application.sessions.save({
    ...session,
    agentpierTools: renewed.agentpierTools,
  });
  const file = path.join(
    capabilityDirectory(f.dataDir, id),
    `${renewed.agentpierTools.generation}.json`,
  );
  const fresh = JSON.parse(await fs.readFile(file, "utf8")).token;
  assert.equal(f.application.sessionMcp.check(fresh).extra.grant.id, `session-${id}`);
  await f.application.sessions.tmux([
    "kill-session",
    "-t",
    f.application.sessions.target(id),
  ]);
  await assert.rejects(f.application.sessionMcp.verify(fresh), { status: 403 });
  assert.throws(() => f.application.sessionMcp.check(fresh), { status: 403 });
});

test("launch rejects invalid grants, shell/login/pipeline access and cleans up a failed native start", async (t) => {
  const f = await applicationFixture(t);
  const a = f.application;
  for (const choices of [
    { ...selection(), scopes: ["owner:all"] },
    { ...selection(), accountIds: ["missing"] },
    "true",
  ])
    assert.throws(() => a.sessionMcp.validate(choices), { status: 400 });
  for (const input of [
    { purpose: "login" },
    { pipeline: { headless: true } },
    { account: a.accounts.get("local-shell") },
  ])
    await assert.rejects(
      a.sessionMcp.prepare({
        id: "forbidden",
        account: a.accounts.get("local-codex"),
        cwd: f.project,
        launch: { args: [], env: {} },
        selection: selection(),
        ...input,
      }),
      { status: 400 },
    );
  assert.equal(
    (
      await a.sessionMcp.prepare({
        account: { tool: "codex" },
        pipeline: { headless: true },
        launch: { args: [] },
      })
    ).agentpierTools,
    undefined,
  );
  a.sessions.create = async () => {
    throw Object.assign(Error("Synthetic native start failure"), { status: 400 });
  };
  const original = a.accounts.command.bind(a.accounts);
  a.accounts.command = (id, ...args) =>
    id === "local-codex"
      ? { command: "/missing-cli", args: [], env: {} }
      : original(id, ...args);
  const response = await f.request("/api/sessions", {
    method: "POST",
    body: {
      accountId: "local-codex",
      cwd: f.project,
      agentbus: false,
      agentpierTools: selection(),
    },
  });
  assert.equal(response.status, 400);
  assert.deepEqual(await fs.readdir(path.join(f.dataDir, "session-mcp")), []);
});

test("session lifecycle persists only safe grant metadata and stop revokes access", async (t) => {
  const f = await applicationFixture(t);
  // A program of its own: Node itself would take the launch's `-c` for its own option
  // and exit, and access ends with the session.
  const cli = path.join(f.dataDir, "waiting-cli");
  await fs.writeFile(cli, `#!${process.execPath}\nsetInterval(() => {}, 1000);\n`, {
    mode: 0o700,
  });
  f.application.accounts.command = () => ({ command: cli, args: [], env: {} });
  const response = await f.request("/api/sessions", {
    method: "POST",
    body: {
      accountId: "local-codex",
      cwd: f.project,
      agentbus: false,
      agentpierTools: selection(),
    },
  });
  assert.equal(response.status, 201, await response.clone().text());
  const session = await response.json();
  assert.equal(session.agentpierTools.enabled, true);
  assert.equal(JSON.stringify(session).includes('"token"'), false);
  const client = await connect(t, f, {
    file: path.join(
      capabilityDirectory(f.dataDir, session.id),
      `${session.agentpierTools.generation}.json`,
    ),
  });
  assert.ok((await client.listTools()).tools.length);
  assert.equal(
    (await f.request(`/api/sessions/${session.id}/stop`, { method: "POST" })).status,
    200,
  );
  await assert.rejects(client.listTools());
});

test("session capabilities never authenticate the public HTTP MCP endpoint", async (t) => {
  const f = await applicationFixture(t);
  const issued = await issue(f);
  const response = await fetch(f.url + "/mcp", {
    method: "POST",
    headers: {
      "content-type": "application/json",
      authorization: `Bearer ${issued.token}`,
    },
    body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "initialize", params: {} }),
  });
  assert.equal(response.status, 401);
});

test("mods:author is granted only when selected, and never to agent, Autopilot, pipeline or login starts", async (t) => {
  const f = await applicationFixture(t);
  const a = f.application;
  const account = a.accounts.get("local-codex");
  const prepare = (extra) =>
    a.sessionMcp.prepare({
      id: randomUUID(),
      account,
      cwd: f.project,
      launch: { args: [], env: {} },
      ...extra,
    });
  const scopes = (launch) => launch.agentpierTools.selection.scopes;
  // "All" leaves it out; a named selection keeps it.
  assert.ok(!scopes(await prepare({ selection: true })).includes("mods:author"));
  assert.ok(scopes(await prepare({ selection: true })).includes("runs:publish"));
  assert.ok(
    scopes(
      await prepare({ selection: selection(["catalog:read", "mods:author"]) }),
    ).includes("mods:author"),
  );
  const issued = await issue(f, { choices: selection(["mods:author"]) });
  assert.ok(a.sessionMcp.check(issued.token).extra.grant.scopes.includes("mods:author"));
  // Refused outright where an owner does not start the session.
  const named = selection(["mods:author"]);
  for (const extra of [
    { startedBy: { kind: "agent", assistantId: "x", name: "X" } },
    { autopilot: true },
  ])
    await assert.rejects(prepare({ selection: named, ...extra }), { status: 403 });
  for (const extra of [{ pipeline: { headless: true } }, { purpose: "login" }])
    await assert.rejects(prepare({ selection: named, ...extra }), { status: 400 });
  // A session an Autopilot order or a ticket sequence holds, also on a reload.
  const held = randomUUID();
  const sessionOrder = a.autopilot.sessionOrder;
  a.autopilot.sessionOrder = (id) => (id === held ? { id: "order" } : sessionOrder(id));
  await assert.rejects(prepare({ id: held, selection: named, replace: true }), {
    status: 403,
  });
  a.autopilot.sessionOrder = sessionOrder;
  const { items } = a.ticketSequenceStore.append("p-seq", f.project, [
    {
      source: "github",
      key: "o/r#1",
      title: "T",
      url: "",
      kind: "session",
      options: { session: { tool: "codex" }, allowMerge: false },
    },
  ]);
  a.ticketSequenceStore.patch("p-seq", items[0].id, {
    state: "running",
    sessionId: held,
  });
  await assert.rejects(prepare({ id: held, selection: named }), { status: 403 });
  // "All" for an agent's start still works and still lacks the scope.
  const agent = await prepare({
    selection: true,
    startedBy: { kind: "agent", assistantId: "x", name: "X" },
  });
  assert.ok(!scopes(agent).includes("mods:author"));
});

test("all resources plus mods:author is the one way to add the scope to all tools", async (t) => {
  const f = await applicationFixture(t);
  const s = f.application.sessionMcp;
  const chosen = s.validate({ allResources: true, scopes: ["mods:author"] });
  assert.equal(chosen.allResources, true);
  assert.ok(chosen.scopes.includes("mods:author"));
  assert.ok(chosen.scopes.includes("runs:publish"));
  // A stored selection validates to the same scopes on reload.
  assert.deepEqual(s.validate(chosen).scopes, chosen.scopes);
  assert.ok(!s.validate({ allResources: true }).scopes.includes("mods:author"));
});
