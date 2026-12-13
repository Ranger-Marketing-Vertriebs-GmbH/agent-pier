import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { pathToFileURL } from "node:url";
import { SessionToolsDoor } from "../../server/features/session-tools-door/session-tools-door.js";
import { busFixture } from "../helpers/agentbus-broker.js";
import { fixture as memoryFixture, launch as memoryLaunch } from "../helpers/memory.js";
import { connectDoor, doorEntry } from "../helpers/session-mcp.js";

const tools = ["codex", "claude", "opencode"];
// The variable each CLI reads one more CA file from (clis/<id>/session-config.js).
const trustVariables = {
  claude: "NODE_EXTRA_CA_CERTS",
  codex: "CODEX_CA_CERTIFICATE",
  opencode: "NODE_EXTRA_CA_CERTS",
};
// A company proxy's CA, set for the server and passed to its sessions.
const corporate = "/corp/proxy-ca.pem";

/**
 * A launch admitted to the door: its CLI trusts the door's certificate through its
 * own variable, and a sandbox may read that file and reach the port.
 */
function assertAdmitted(launch, tool, door) {
  assert.equal(launch.env[trustVariables[tool]], door.certFile);
  // Marked as the door's, so an AgentPier started in the session takes it for no CA.
  assert.equal(launch.env.AGENTPIER_SESSION_TOOLS_CA, door.certFile);
  assert.deepEqual(launch.openPorts, [door.port]);
  assert.ok(
    launch.sandboxGrants.some(
      (grant) => grant.access === "read" && grant.path === door.certFile,
    ),
  );
}

async function openDoor(t, dataDir, sockets) {
  const door = new SessionToolsDoor({ dataDir, sockets, log: { warn: () => {} } });
  t.after(() => door.close());
  await door.start();
  return door;
}

/** The bearer must reach no argument a process list shows. */
function assertNotInArgs(launch, bearer) {
  const secret = bearer.split(".").at(-1);
  assert.equal(JSON.stringify(launch.args).includes(secret), false);
}

test("memory: each CLI reaches its memory through the door; a revoked session is refused", async (t) => {
  const f = memoryFixture(t);
  const door = await openDoor(t, f.dataDir, {
    agentbus: () => null,
    memory: () => f.integration.broker.socketPath,
    session: () => null,
  });
  f.integration.door = door;
  for (const tool of tools) {
    const prepared = await memoryLaunch(f, tool, tool);
    assertAdmitted(prepared, tool, door);
    const target = await doorEntry(tool, prepared, "agentpier_memory");
    assert.equal(target.url, door.url("memory"));
    const capability = JSON.parse(
      fs.readFileSync(path.join(f.memory.root, "sessions", tool, "capability.json")),
    );
    // The bearer memory-mcp.js sends.
    assert.equal(target.bearer, `${tool}.${capability.token}`);
    assertNotInArgs(prepared, target.bearer);
    if (tool === "codex")
      assert.equal(target.entry.bearer_token_env_var, "AGENTPIER_MEMORY_TOKEN");
    // A refused bearer must never start OpenCode's OAuth discovery.
    if (tool === "opencode") assert.equal(target.entry.oauth, false);
    const client = await connectDoor(t, target);
    const listed = await client.listTools();
    assert.ok(listed.tools.some((item) => item.name === "memory_search"));
    const found = await client.callTool({
      name: "memory_search",
      arguments: { query: "anything" },
    });
    assert.equal(found.isError, undefined);
    f.integration.discard(tool);
    await assert.rejects(client.listTools());
  }
});

test("memory: without the door the stdio relay stays", async (t) => {
  const f = memoryFixture(t);
  const prepared = await memoryLaunch(f, "relay", "claude");
  assert.equal(prepared.openPorts, undefined);
  const plugin = prepared.args[prepared.args.lastIndexOf("--plugin-dir") + 1];
  const entry = JSON.parse(fs.readFileSync(path.join(plugin, ".mcp.json"), "utf8"))
    .mcpServers.agentpier_memory;
  assert.equal(entry.command, process.execPath);
  assert.match(entry.args[0], /memory-mcp\.js$/);
});

test("AgentBus: each CLI reaches the bus through the door; revocation is refused", async (t) => {
  const f = await busFixture(t);
  const door = await openDoor(t, f.dataDir, {
    agentbus: () => f.bus.broker.transport.socketPath,
    memory: () => null,
    session: () => null,
  });
  f.bus.door = door;
  for (const tool of tools) {
    const { launch, id } = await f.prepare(`bus-${tool}`, tool);
    assertAdmitted(launch, tool, door);
    const capability = JSON.parse(
      fs.readFileSync(launch.env.AGENTPIER_AGENTBUS_CAPABILITY_FILE, "utf8"),
    );
    const bearer = `${capability.sessionId}.${capability.token}`;
    let target;
    if (tool === "opencode") {
      // The plugin's config hook builds the entry from the URL and capability file.
      assert.equal(launch.env.AGENTPIER_AGENTBUS_URL, door.url("agentbus"));
      const plugin = await import(
        pathToFileURL(path.resolve("server/features/agentbus/agentbus-opencode.js")).href
      );
      const hooks = await plugin.default({ client: {} }, launch.env);
      const config = {};
      await hooks.config(config);
      await hooks.dispose();
      const entry = config.mcp.agentpier_agentbus;
      assert.equal(entry.type, "remote");
      assert.equal(entry.oauth, false);
      target = {
        url: entry.url,
        bearer: entry.headers.Authorization.slice(7),
        caFile: launch.env.NODE_EXTRA_CA_CERTS,
      };
    } else {
      target = await doorEntry(tool, launch, "agentpier_agentbus");
      if (tool === "codex")
        assert.equal(target.entry.bearer_token_env_var, "AGENTPIER_AGENTBUS_TOKEN");
    }
    assert.equal(target.url, door.url("agentbus"));
    // The bearer agentbus-mcp.js sends.
    assert.equal(target.bearer, bearer);
    assertNotInArgs(launch, bearer);
    // The hooks still read the capability file over the socket.
    assert.ok(launch.env.AGENTPIER_AGENTBUS_SOCKET);
    const client = await connectDoor(t, target);
    const listed = await client.listTools();
    assert.deepEqual(listed.tools.map((item) => item.name).sort(), [
      "inbox_read",
      "peer_send",
      "peers_list",
    ]);
    f.bus.revoke(id);
    await assert.rejects(client.listTools());
  }
});

test("AgentBus: without the door the stdio relay and its plugin entry stay", async (t) => {
  const f = await busFixture(t);
  const { launch } = await f.prepare("bus-relay", "opencode");
  assert.equal(launch.openPorts, undefined);
  assert.equal(launch.env.AGENTPIER_AGENTBUS_URL, undefined);
  const plugin = await import(
    pathToFileURL(path.resolve("server/features/agentbus/agentbus-opencode.js")).href
  );
  const hooks = await plugin.default({ client: {} }, launch.env);
  const config = {};
  await hooks.config(config);
  await hooks.dispose();
  assert.equal(config.mcp.agentpier_agentbus.type, "local");
  assert.match(config.mcp.agentpier_agentbus.command[1], /agentbus-mcp\.js$/);
});

test("memory: a launch whose CLI already trusts another CA file keeps the stdio relay", async (t) => {
  const f = memoryFixture(t);
  const door = await openDoor(t, f.dataDir, {
    agentbus: () => null,
    memory: () => f.integration.broker.socketPath,
    session: () => null,
  });
  f.integration.door = door;
  for (const tool of tools) {
    const variable = trustVariables[tool];
    const prepared = await f.integration.prepare({
      id: `corp-${tool}`,
      account: { id: `profile-${tool}`, tool },
      cwd: f.cwd,
      launch: {
        command: "inert",
        args: [],
        env: { HOME: f.root, [variable]: corporate },
      },
    });
    // Not replaced: the proxy's CA stays, and the door is not used.
    assert.equal(prepared.env[variable], corporate);
    assert.equal(prepared.openPorts, undefined);
    assert.ok(!prepared.sandboxGrants.some((grant) => grant.path === door.certFile));
    const entry = (await doorEntry(tool, prepared, "agentpier_memory")).entry;
    assert.equal(entry.url, undefined);
    assert.match(JSON.stringify(entry), /memory-mcp\.js/);
  }
  // Codex also keeps the relay for a bundle named by SSL_CERT_FILE alone: whether it
  // keeps that bundle once CODEX_CA_CERTIFICATE is set is unproven.
  const bundled = await f.integration.prepare({
    id: "corp-bundle",
    account: { id: "profile-codex", tool: "codex" },
    cwd: f.cwd,
    launch: {
      command: "inert",
      args: [],
      env: { HOME: f.root, SSL_CERT_FILE: corporate },
    },
  });
  assert.equal(bundled.env.CODEX_CA_CERTIFICATE, undefined);
  assert.equal(bundled.openPorts, undefined);
  assert.match(
    JSON.stringify((await doorEntry("codex", bundled, "agentpier_memory")).entry),
    /memory-mcp\.js/,
  );
  // The other CLI's variable does not matter: Codex reads only its own.
  const codex = await f.integration.prepare({
    id: "corp-other",
    account: { id: "profile-codex", tool: "codex" },
    cwd: f.cwd,
    launch: {
      command: "inert",
      args: [],
      env: { HOME: f.root, NODE_EXTRA_CA_CERTS: corporate },
    },
  });
  assert.equal(codex.env.CODEX_CA_CERTIFICATE, door.certFile);
  assert.equal(codex.env.NODE_EXTRA_CA_CERTS, corporate);
});

test("AgentBus: a launch whose CLI already trusts another CA file keeps the stdio relay", async (t) => {
  const f = await busFixture(t);
  const door = await openDoor(t, f.dataDir, {
    agentbus: () => f.bus.broker.transport.socketPath,
    memory: () => null,
    session: () => null,
  });
  f.bus.door = door;
  for (const tool of tools) {
    const variable = trustVariables[tool];
    const { launch } = await f.prepare(`corp-${tool}`, tool, undefined, {
      [variable]: corporate,
    });
    assert.equal(launch.env[variable], corporate);
    assert.equal(launch.env.AGENTPIER_AGENTBUS_URL, undefined);
    assert.equal(launch.openPorts, undefined);
    assert.ok(!launch.sandboxGrants.some((grant) => grant.path === door.certFile));
  }
});
