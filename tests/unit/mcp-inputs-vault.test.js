import test, { after } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import {
  proxiedServers,
  readMcpInputs,
} from "../../server/features/mcp-servers/mcp-inputs.js";
import { McpHeaderRows } from "../../server/features/mcp-servers/mcp-header-markers.js";
import { McpServerStore } from "../../server/features/mcp-servers/mcp-server-store.js";
import { RuntimeProxy } from "../../server/features/model-logins/runtime-proxy.js";
import { desiredAgent } from "../../server/features/assistants/agent-desired-state.js";
import { mcpSections } from "../../server/features/assistants/runtimes/openclaw/openclaw-config/mcp-servers.js";
import { mcpEntries } from "../../server/features/assistants/runtimes/hermes/hermes-config/mcp.js";
import { McpChanges } from "../../server/features/assistants/mcp-changes.js";

// Header servers whose values are in the key vault (mcp-header-vault.js) compile for
// the agent runtimes through AgentPier's MCP proxy (mcp-inputs.js proxiedServers):
// the proxy URL and a proxy credential, never a header value, a marker, or the real
// URL without headers.

const dirs = [];
after(() => dirs.forEach((dir) => fs.rmSync(dir, { recursive: true, force: true })));
const tempDir = (prefix) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), prefix));
  dirs.push(dir);
  return dir;
};

const firstValue = "plain-words-for-alpha";
const ref = "0b7c1f4e-1111-4a2b-8c3d-000000000001";
const id = "srv-docs";
const runtime = new RuntimeProxy({
  dataDir: tempDir("mcp-inputs-proxy-"),
  warn: () => {},
});
const proxyOf = (url, vaulted = (serverId) => serverId === id) => ({
  url,
  credentialFor: (serverId) => runtime.credential(["mcp", serverId, "openclaw"]),
  held: () => false,
  vaulted,
});
const proxy = proxyOf("http://127.0.0.1:41000");
const srv = {
  id,
  name: "docs",
  transport: "http",
  url: "https://mcp.example.test/mcp",
  auth: "headers",
};
const bindings = { a1: [id] };
const profiles = [{ id: "a1", name: "A1", runtimeAgentId: "ap-a1", revision: 1 }];
const agent = desiredAgent(profiles[0], { mcp: [id] });

test("a vaulted server compiles to the proxy", () => {
  const inputs = proxiedServers(
    { servers: [srv], secrets: { [id]: { headers: {}, env: {} } }, bindings },
    proxy,
  );
  assert.equal(inputs.servers[0].url, `${proxy.url}/mcp/${id}`);
  assert.equal(inputs.servers[0].auth, "headers");
  assert.equal(inputs.servers[0].transport, "http");
  assert.deepEqual(inputs.secrets[id].headers, {
    Authorization: `Bearer ${proxy.credentialFor(id)}`,
  });
  assert.deepEqual(inputs.secrets[id].env, {});
  // Both runtimes compile the proxy entry.
  const sections = mcpSections({ profiles, ...inputs });
  assert.deepEqual(sections.servers.docs, {
    url: `${proxy.url}/mcp/${id}`,
    transport: "streamable-http",
    headers: { Authorization: `Bearer ${proxy.credentialFor(id)}` },
  });
  assert.deepEqual(sections.skipped, []);
  const hermes = mcpEntries(agent, inputs, { workspace: "/work/ap-a1" });
  assert.deepEqual(Object.keys(hermes.servers), ["docs"]);
  // Hermes reads the URL and the header from its .env.
  assert.deepEqual(Object.values(hermes.env).sort(), [
    `Bearer ${proxy.credentialFor(id)}`,
    `${proxy.url}/mcp/${id}`,
  ]);
  assert.deepEqual(hermes.skipped, []);
});

test("no proxy skips the server", () => {
  for (const without of [proxyOf(null), proxyOf("")]) {
    const inputs = proxiedServers(
      { servers: [srv], secrets: { [id]: { headers: {}, env: {} } }, bindings },
      without,
    );
    assert.equal(inputs.secrets[id], null);
    // Never the real URL with no headers.
    assert.deepEqual(mcpSections({ profiles, ...inputs }).servers, {});
    assert.deepEqual(mcpSections({ profiles, ...inputs }).skipped, ["docs"]);
    const hermes = mcpEntries(agent, inputs, { workspace: "/work/ap-a1" });
    assert.deepEqual(hermes.servers, {});
    assert.deepEqual(hermes.skipped, ["docs"]);
  }
});

test("a proxy that cannot reach the vault skips the server in both runtimes", () => {
  const inputs = proxiedServers(
    { servers: [srv], secrets: { [id]: { headers: {}, env: {} } }, bindings },
    { ...proxy, serves: () => false },
  );
  assert.equal(inputs.secrets[id], null);
  // Absent from what both compilers produce: never the upstream URL.
  const sections = mcpSections({ profiles, ...inputs });
  assert.deepEqual(sections.servers, {});
  assert.deepEqual(sections.skipped, ["docs"]);
  const hermes = mcpEntries(agent, inputs, { workspace: "/work/ap-a1" });
  assert.deepEqual(hermes.servers, {});
  assert.deepEqual(hermes.skipped, ["docs"]);
  for (const output of [sections, hermes])
    assert.equal(JSON.stringify(output).includes(srv.url), false);
});

test("an SSE server keeps its transport", () => {
  const sse = { ...srv, transport: "sse", url: "https://mcp.example.test/sse" };
  const inputs = proxiedServers(
    { servers: [sse], secrets: { [id]: { headers: {}, env: {} } }, bindings },
    proxy,
  );
  assert.equal(inputs.servers[0].transport, "sse");
  assert.equal(inputs.servers[0].url, `${proxy.url}/mcp/${id}`);
  assert.equal(mcpSections({ profiles, ...inputs }).servers.docs.transport, "sse");
});

test("file-mode inputs are unchanged", () => {
  const fixture = () => ({
    servers: [srv, { ...srv, id: "srv-other", name: "other" }],
    secrets: {
      [id]: { headers: { "X-Alpha": firstValue }, env: {} },
      "srv-other": { headers: {}, env: {} },
    },
    bindings,
  });
  const before = JSON.stringify(fixture());
  for (const notVaulted of [proxyOf(proxy.url, () => false), proxyOf(null, () => false)])
    assert.equal(JSON.stringify(proxiedServers(fixture(), notVaulted)), before);
  // A runtime without the proxy at all compiles as before.
  assert.equal(JSON.stringify(proxiedServers(fixture(), null)), before);
});

test("a stdio server is never routed to the proxy", () => {
  const stdio = { id, name: "docs", transport: "stdio", command: "/bin/tool", args: [] };
  const inputs = proxiedServers(
    { servers: [stdio], secrets: { [id]: { headers: {}, env: {} } }, bindings },
    proxy,
  );
  assert.deepEqual(inputs.servers[0], stdio);
  assert.deepEqual(inputs.secrets[id], { headers: {}, env: {} });
});

test("the store's vaulted server reaches the compile without value or marker", () => {
  const store = new McpServerStore({
    dataDir: tempDir("mcp-inputs-store-"),
    pathEnv: "/fake/bin",
  });
  const { id: serverId } = store.create({
    name: "docs",
    transport: "http",
    url: srv.url,
    headers: { "X-Alpha": firstValue },
  });
  store.setBindings("agent", "a1", [serverId]);
  assert.equal(
    new McpHeaderRows({ servers: store }).commit(
      serverId,
      { "X-Alpha": ref },
      { "X-Alpha": firstValue },
    ),
    true,
  );
  const vaulted = (s) => s === serverId;
  const compiled = (url) => {
    const inputs = readMcpInputs(store, { proxy: proxyOf(url, vaulted) });
    // readStoreInputs keeps the vaulted server.
    assert.deepEqual(
      inputs.servers.map((s) => s.id),
      [serverId],
    );
    const sections = mcpSections({ profiles, ...inputs });
    const hermes = mcpEntries(desiredAgent(profiles[0], { mcp: [serverId] }), inputs, {
      workspace: "/work/ap-a1",
    });
    const text = JSON.stringify([inputs.secrets, sections, hermes]);
    assert.equal(text.includes(firstValue), false);
    assert.equal(text.includes(ref), false);
    assert.equal(text.includes("\\u001f"), false);
    // Never the real URL: only the proxy entry, or nothing.
    for (const entry of Object.values(sections.servers))
      assert.equal(entry.url, `${url}/mcp/${serverId}`);
    for (const value of Object.values(hermes.env)) assert.notEqual(value, srv.url);
    return { inputs, sections, hermes };
  };
  const listening = compiled("http://127.0.0.1:41000");
  assert.deepEqual(Object.keys(listening.sections.servers.docs.headers), [
    "Authorization",
  ]);
  const down = compiled(null);
  assert.deepEqual(down.sections.skipped, ["docs"]);
  assert.deepEqual(down.hermes.skipped, ["docs"]);
  store.close();
});

test("a Hermes agent's change signature follows the proxy, never the vault", () => {
  const store = new McpServerStore({
    dataDir: tempDir("mcp-inputs-signature-"),
    pathEnv: "/fake/bin",
  });
  const { id: serverId } = store.create({
    name: "docs",
    transport: "http",
    url: srv.url,
    headers: { "X-Alpha": firstValue },
  });
  store.setBindings("agent", "a1", [serverId]);
  new McpHeaderRows({ servers: store }).commit(
    serverId,
    { "X-Alpha": ref },
    { "X-Alpha": firstValue },
  );
  let url = null;
  const changes = new McpChanges({
    assistants: {},
    servers: store,
    proxy: () => proxyOf(url, (s) => s === serverId),
    warn: () => assert.fail("no warning expected"),
  });
  const { inputs } = changes.agentInputs(profiles[0]);
  assert.equal(inputs.secrets[serverId], null);
  const down = changes.agentSignature(profiles[0]);
  url = "http://127.0.0.1:41000";
  const up = changes.agentSignature(profiles[0]);
  // The proxy coming up re-applies the agent; the same proxy does not.
  assert.notEqual(up, down);
  assert.equal(changes.agentSignature(profiles[0]), up);
  // What the agent compiles is the proxy credential, never a vault value.
  assert.deepEqual(changes.agentInputs(profiles[0]).inputs.secrets[serverId].headers, {
    Authorization: `Bearer ${proxyOf(url).credentialFor(serverId)}`,
  });
  store.close();
});
