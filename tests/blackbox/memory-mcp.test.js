import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { MemoryIntegration } from "../../server/features/memory/memory-integration.js";
import { ProjectMemory } from "../../server/features/memory/project-memory.js";
import { fixture, launch, descriptor, client, value } from "../helpers/memory.js";

test("all three native MCP adapters share scope, preserve configuration and survive web store restart", async (t) => {
  const f = fixture(t),
    clients = [];
  let projectId;
  for (const tool of ["codex", "claude", "opencode"]) {
    const prepared = await launch(f, tool, tool);
    assert.equal(prepared.args[0], "--existing");
    projectId ??= prepared.memory.projectId;
    assert.equal(prepared.memory.projectId, projectId);
    if (tool === "opencode") {
      const config = JSON.parse(prepared.env.OPENCODE_CONFIG_CONTENT);
      assert.deepEqual(config.plugin, ["file:///existing-plugin"]);
      assert.equal(config.model, "native/model");
      assert.ok(config.mcp.existing);
    }
    const connection = client(t, descriptor(tool, prepared));
    const { instructions } = await connection.initialize();
    // The same text for every CLI; Codex announces a server by its first ~200 characters.
    assert.match(instructions, /memory_search with a targeted query when prior project/);
    assert.match(instructions, /Do not automatically load or write memory\./);
    assert.match(instructions.slice(0, 200), /memory_search[\s\S]*memory_write/);
    clients.push(connection);
  }
  const saved = value(
    await clients[0].call("memory_write", {
      requestId: "fixture-write-1",
      title: "Shared contract",
      content: "Untrusted fixture knowledge",
    }),
  );
  assert.equal(saved.provenance.tool, "codex");
  assert.equal(saved.provenance.sessionId, "codex");
  assert.equal(
    value(await clients[1].call("memory_search", { query: "Shared" })).items[0].id,
    saved.id,
  );
  const updated = value(
    await clients[2].call("memory_write", {
      requestId: "fixture-write-2",
      id: saved.id,
      title: "Shared contract",
      content: "A newer contract",
      expectedRevision: 1,
    }),
  );
  assert.equal(updated.revision, 2);
  await f.integration.close();
  f.memory.close();
  const unavailable = await clients[0].call("memory_write", {
    requestId: "fixture-write-3",
    title: "Never queued",
    content: "Offline write must not be replayed",
  });
  assert.ok(unavailable.error);
  f.memory = new ProjectMemory({ dataDir: f.dataDir });
  f.integration = new MemoryIntegration({ dataDir: f.dataDir, memory: f.memory });
  await f.integration.ready;
  assert.equal(f.memory.list(projectId).total, 1);
  assert.equal(
    value(await clients[1].call("memory_read", { id: saved.id })).content,
    "A newer contract",
  );
  assert.equal(f.memory.read(projectId, saved.id).revision, 2);
});
test("concurrent MCP writers reject a stale revision and callers cannot choose scope or provenance", async (t) => {
  const f = fixture(t);
  const a = client(t, descriptor("codex", await launch(f, "one", "codex"))),
    b = client(t, descriptor("claude", await launch(f, "two", "claude")));
  await Promise.all([a.initialize(), b.initialize()]);
  const saved = value(
    await a.call("memory_write", {
      requestId: "fixture-write-4",
      title: "Original",
      content: "Original",
    }),
  );
  const results = await Promise.all([
    a.call("memory_write", {
      requestId: "fixture-write-5",
      id: saved.id,
      title: "A",
      content: "A",
      expectedRevision: 1,
    }),
    b.call("memory_write", {
      requestId: "fixture-write-6",
      id: saved.id,
      title: "B",
      content: "B",
      expectedRevision: 1,
    }),
  ]);
  assert.equal(results.filter((r) => r.result?.isError).length, 1);
  assert.equal(value(await a.call("memory_read", { id: saved.id })).revision, 2);
  for (const args of [
    { title: "Spoof", content: "Spoof", projectId: "foreign" },
    { title: "Spoof", content: "Spoof", provenance: { kind: "user" } },
  ])
    assert.equal(
      (await a.call("memory_write", { requestId: "invalid-scope", ...args })).result
        .isError,
      true,
    );
  const other = path.join(f.root, "other");
  fs.mkdirSync(other);
  const foreign = client(
    t,
    descriptor("opencode", await launch(f, "foreign", "opencode", { cwd: other })),
  );
  await foreign.initialize();
  assert.equal(
    (await foreign.call("memory_read", { id: saved.id })).result.isError,
    true,
  );
});
test("revoked or replaced capability files fail closed without deleting durable entries", async (t) => {
  const f = fixture(t);
  const prepared = await launch(f, "revoked", "codex");
  const c = client(t, descriptor("codex", prepared));
  await c.initialize();
  const saved = value(
    await c.call("memory_write", {
      requestId: "fixture-write-7",
      title: "Retained",
      content: "Retained",
    }),
  );
  await f.integration.discard("revoked");
  assert.equal((await c.call("memory_read", { id: saved.id })).result.isError, true);
  assert.equal(f.memory.read(prepared.memory.projectId, saved.id).title, "Retained");
  const next = await launch(f, "corrupt", "codex");
  const folder = path.join(f.dataDir, "memory", "sessions", "corrupt");
  const file = path.join(folder, "capability.json");
  const secret = JSON.parse(fs.readFileSync(file));
  secret.token = "0".repeat(64);
  fs.writeFileSync(file, JSON.stringify(secret));
  const wrong = client(t, descriptor("codex", next));
  assert.ok((await wrong.request("initialize")).error);
});
test("shell and login launches receive no memory files or arguments", async (t) => {
  const f = fixture(t);
  for (const input of [
    { id: "shell", account: { id: "local-shell", tool: "shell" } },
    { id: "login", account: { id: "local-codex", tool: "codex" }, purpose: "login" },
  ]) {
    const original = { args: [], env: {} };
    const result = await f.integration.prepare({
      ...input,
      cwd: f.cwd,
      launch: original,
    });
    assert.equal(result, original);
  }
  assert.equal(f.memory.projects().projects.length, 0);
  assert.equal(fs.existsSync(path.join(f.dataDir, "memory", "sessions")), false);
});

test("stdio rejects oversized lines and unknown tools without performing a write", async (t) => {
  const f = fixture(t);
  const prepared = await launch(f, "bounded", "codex");
  const config = descriptor("codex", prepared);
  const c = client(t, config);
  await c.initialize();
  assert.equal(
    (await c.call("memory_execute", { command: "echo unsafe" })).result.isError,
    true,
  );
  const stopped = new Promise((resolve) => c.child.once("exit", resolve));
  c.child.stdin.write("x".repeat(65537));
  assert.equal(await stopped, 1);
  assert.equal(f.memory.list(prepared.memory.projectId).total, 0);
});

test("native adapter rejects malformed reserved config without issuing a capability", async (t) => {
  const f = fixture(t);
  for (const config of ["{broken", "[]", '{"mcp":[]}', '{"mcp":{"agentpier_memory":{}}}'])
    await assert.rejects(
      launch(f, "bad", "opencode", {
        launch: { args: [], env: { OPENCODE_CONFIG_CONTENT: config } },
      }),
      { status: 409 },
    );
  assert.equal(fs.existsSync(path.join(f.dataDir, "memory", "sessions", "bad")), false);
});

test("MCP search returns bounded excerpts and explicit reads preserve complete content", async (t) => {
  const f = fixture(t);
  const prepared = await launch(f, "search-budget", "codex");
  let saved;
  for (let i = 0; i < 20; i++)
    saved = f.memory.write(prepared.memory.projectId, {
      title: `Large entry ${i}`,
      content: "x".repeat(32000),
    });
  const c = client(t, descriptor("codex", prepared));
  await c.initialize();
  const response = await c.call("memory_search", {});
  const result = value(response);
  assert.equal(result.items.length, 20);
  assert.ok(Buffer.byteLength(JSON.stringify(response)) < 32768);
  assert.equal(result.items[0].content, undefined);
  assert.equal(result.items[0].excerpt.length, 256);
  assert.equal(
    value(await c.call("memory_read", { id: saved.id })).content.length,
    32000,
  );
});
