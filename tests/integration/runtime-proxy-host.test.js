import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { EventEmitter } from "node:events";
import {
  applyAgentsAfterProxyMove,
  hostRuntimeProxy,
} from "../../server/application/runtime-proxy-wiring.js";
import { attachAgentHosts } from "../../server/features/assistants/runtimes/runtime-for.js";
import { RuntimeProxy } from "../../server/features/model-logins/runtime-proxy.js";
import { createAssistantFeature } from "../../server/application/assistants.js";
import { ProviderConnections } from "../../server/features/providers/provider-connections.js";

// AgentPier's runtime proxy as a host service (runtime-proxy-wiring.js): it listens
// with or without the agent feature, serves `/mcp/<id>` for the CLIs' vaulted header
// servers, and keeps its address when agents are switched off.

function tempDir(t, prefix) {
  const root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), prefix)));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  return root;
}

const headerServer = {
  id: "srv-headers",
  name: "docs",
  url: "http://127.0.0.1:9/mcp",
  transport: "http",
  auth: "headers",
};
const oauthServer = {
  id: "srv-oauth",
  name: "wiki",
  url: "http://127.0.0.1:9/mcp",
  transport: "http",
  auth: "oauth",
};

// Host services without agents: the central store bound to Claude Code and a vault
// stub that has the header server's values (its forwarder is not reachable here).
function hostServices() {
  return {
    mcpServers: {
      definitions: () => [headerServer, oauthServer],
      targetsOf: () => ({ clis: ["claude"], agents: [] }),
    },
    mcpHeaderVault: { vaulted: () => true, target: async () => "no-vault" },
    assistants: null,
    assistantMcpOAuth: null,
  };
}

async function startHost(t, services) {
  const dataDir = tempDir(t, "runtime-proxy-host-");
  const proxy = hostRuntimeProxy({ dataDir }, () => services);
  t.after(() => proxy.close());
  const url = await proxy.start();
  const call = (serverId, scope, init = {}) =>
    fetch(`${url}/mcp/${serverId}`, {
      method: "POST",
      headers: {
        authorization: `Bearer ${proxy.credential(scope)}`,
        "content-type": "application/json",
      },
      body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "ping" }),
      ...init,
    });
  return { proxy, url, call };
}

test("the mcp route answers with the agent feature off", async (t) => {
  const { call } = await startHost(t, hostServices());
  const id = headerServer.id;
  const res = await call(id, ["mcp", id, "cli:claude"]);
  assert.notEqual(res.status, 404);
  // The vault stub has no forwarder: the route reached the vault, past every check.
  assert.equal(res.status, 502);
  // A CLI the server is not bound to, an unknown CLI and an agent are refused.
  assert.equal((await call(id, ["mcp", id, "cli:codex"])).status, 403);
  assert.equal((await call(id, ["mcp", id, "cli:nonesuch"])).status, 403);
  assert.equal((await call(id, ["mcp", id, "agent-one"])).status, 403);
  assert.equal((await call(id, ["mcp", id, "openclaw"])).status, 403);
});

test("a server without vaulted headers is not served to a CLI", async (t) => {
  const services = hostServices();
  services.mcpHeaderVault = { vaulted: () => false, target: async () => null };
  const { call } = await startHost(t, services);
  const id = headerServer.id;
  assert.equal((await call(id, ["mcp", id, "cli:claude"])).status, 404);
  // No vault at all: the same.
  services.mcpHeaderVault = undefined;
  assert.equal((await call(id, ["mcp", id, "cli:claude"])).status, 404);
});

test("a cli consumer never reaches an OAuth server", async (t) => {
  const services = hostServices();
  const tokens = [];
  services.assistantMcpOAuth = {
    agentpier: {
      held: () => true,
      token: async () => {
        tokens.push("asked");
        return "plain-words-for-alpha";
      },
    },
  };
  const { call } = await startHost(t, services);
  const id = oauthServer.id;
  const res = await call(id, ["mcp", id, "cli:claude"]);
  assert.equal(res.status, 403);
  assert.deepEqual(tokens, []);
});

test("switching agents off leaves the proxy listening", async (t) => {
  const root = tempDir(t, "runtime-proxy-feature-");
  const dataDir = path.join(root, "data");
  fs.mkdirSync(dataDir, { mode: 0o700 });
  const services = {
    config: { dataDir },
    providerConnections: new ProviderConnections({ dataDir }),
  };
  services.runtimeProxy = hostRuntimeProxy(services.config, () => services);
  const url = await services.runtimeProxy.start();
  const feature = createAssistantFeature(services);
  t.after(async () => {
    await feature.close();
    await services.runtimeProxy.close();
  });
  await feature.connect();
  feature.start();
  await feature.enable();
  // The agents use the host's proxy: same address, same key.
  assert.equal(services.assistantRuntimeProxy, services.runtimeProxy);
  const proxy = services.runtimeProxy;
  const chatgpt = () =>
    fetch(`${url}/chatgpt/codex/responses`, {
      method: "POST",
      headers: {
        authorization: `Bearer ${proxy.credential(["chatgpt", "agent-one", "profile"])}`,
      },
      body: "{}",
    });
  assert.notEqual((await chatgpt()).status, 404);
  await feature.disable();
  assert.equal(proxy.url, url);
  assert.ok(proxy.server?.listening);
  const gone = await chatgpt();
  assert.equal(gone.status, 404);
  assert.equal((await gone.json()).error.message, "Unknown route.");
  // The MCP route stays: an unknown server, not an unknown route.
  const mcp = await fetch(`${url}/mcp/srv-none`, {
    method: "POST",
    headers: {
      authorization: `Bearer ${proxy.credential(["mcp", "srv-none", "cli:claude"])}`,
    },
    body: "{}",
  });
  assert.equal(mcp.status, 404);
  assert.equal((await mcp.json()).error.message, "Unknown MCP server.");
});

test("a graph that cannot be built leaves no ChatGPT route behind", async (t) => {
  const root = tempDir(t, "runtime-proxy-failed-");
  const dataDir = path.join(root, "data");
  fs.mkdirSync(dataDir, { mode: 0o700 });
  const services = {
    config: { dataDir },
    providerConnections: new ProviderConnections({ dataDir }),
    // Connecting the agents' secrets throws: after mcpOAuthServices added the route.
    secrets: {
      onChange: () => {
        throw new Error("connect fails");
      },
    },
  };
  services.runtimeProxy = hostRuntimeProxy(services.config, () => services);
  const url = await services.runtimeProxy.start();
  const added = [];
  const route = services.runtimeProxy.route.bind(services.runtimeProxy);
  services.runtimeProxy.route = (name, handler) => {
    if (handler) added.push(name);
    return route(name, handler);
  };
  const errors = [];
  const error = console.error;
  console.error = (line) => errors.push(line);
  t.after(() => (console.error = error));
  const feature = createAssistantFeature(services);
  t.after(async () => {
    await feature.close();
    await services.runtimeProxy.close();
  });
  await feature.enable();
  console.error = error;
  assert.equal(services.assistants, null);
  assert.ok(feature.error);
  assert.deepEqual(added, ["chatgpt"]);
  const proxy = services.runtimeProxy;
  const res = await fetch(`${url}/chatgpt/codex/responses`, {
    method: "POST",
    headers: {
      authorization: `Bearer ${proxy.credential(["chatgpt", "agent-one", "profile"])}`,
    },
    body: "{}",
  });
  assert.equal(res.status, 404);
  assert.equal((await res.json()).error.message, "Unknown route.");
  assert.ok(proxy.server?.listening);
});

// Agents with a Hermes agent (a host of its own) and an OpenClaw agent; `applied`
// records the applies.
function agentServices() {
  const applied = [];
  const runtime = { status: () => ({ availability: "ready" }) };
  attachAgentHosts(runtime, "hermes", { available: () => true });
  return {
    applied,
    assistants: {
      runtime,
      store: {
        listAssistants: () => [
          { id: "h1", runtime: "hermes" },
          { id: "o1", runtime: "openclaw" },
        ],
      },
      config: { apply: async (id) => applied.push(id) },
      admit: async (operation) => operation(),
    },
  };
}

test("a proxy that moved to another port has the Hermes agents apply again", async (t) => {
  const dataDir = tempDir(t, "runtime-proxy-moved-");
  const quiet = { dataDir, warn: () => {} };
  const first = new RuntimeProxy(quiet);
  t.after(() => first.close());
  await first.start();
  // Kept its saved port: nothing to apply.
  const agents = agentServices();
  await applyAgentsAfterProxyMove({ runtimeProxy: first, ...agents });
  assert.deepEqual(agents.applied, []);
  // The saved port is taken by the first proxy: the second moves.
  const second = new RuntimeProxy(quiet);
  t.after(() => second.close());
  await applyAgentsAfterProxyMove({ runtimeProxy: second, ...agents });
  assert.equal(second.moved, true);
  await new Promise((resolve) => setImmediate(resolve));
  assert.deepEqual(agents.applied, ["h1"]);
  // With the agent feature off: once it is switched on.
  const third = new RuntimeProxy(quiet);
  t.after(() => third.close());
  const later = agentServices();
  const events = new EventEmitter();
  const services = {
    runtimeProxy: third,
    assistants: null,
    assistantFeature: { events },
  };
  await applyAgentsAfterProxyMove(services);
  assert.equal(third.moved, true);
  assert.deepEqual(later.applied, []);
  services.assistants = later.assistants;
  events.emit("started");
  await new Promise((resolve) => setImmediate(resolve));
  assert.deepEqual(later.applied, ["h1"]);
});
