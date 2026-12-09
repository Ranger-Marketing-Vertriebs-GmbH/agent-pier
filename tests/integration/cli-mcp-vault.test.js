import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { CliMcpBindings } from "../../server/features/mcp-servers/cli-bindings.js";
import { adoptFinds } from "../../server/features/mcp-servers/cli-adoption.js";
import {
  centralFromNative,
  clis,
  isProxyEntry,
} from "../../server/features/mcp-servers/cli-native.js";
import { McpHeaderVault } from "../../server/features/mcp-servers/mcp-header-vault.js";
import { RuntimeProxy } from "../../server/features/model-logins/runtime-proxy.js";
import { cliMcpFixture } from "../helpers/cli-mcp.js";

// Servers whose header values are in the key vault reach the coding CLIs as entries of
// AgentPier's MCP proxy (cli-reconciler.js): the proxy URL and each CLI's own proxy
// credential, never a header value, a marker, or the real URL without headers. Temporary
// homes for all three CLIs; the proxy listens on port 0.

const firstValue = "plain-words-for-alpha";
const ref = "0b7c1f4e-1111-4a2b-8c3d-000000000001";
const upstream = "https://mcp.example.test/mcp";
const launch = () => ({ command: "/usr/bin/cli", args: [], env: { PATH: "/fake/bin" } });
// The header map of each CLI's native remote entry.
const headersOf = (cli, entry) => (cli === "codex" ? entry.http_headers : entry.headers);

async function startProxy(t, f, name) {
  const dataDir = path.join(f.root, name);
  fs.mkdirSync(dataDir);
  const proxy = new RuntimeProxy({ dataDir, warn: () => {} });
  await proxy.start();
  t.after(() => proxy.close());
  return proxy;
}

async function setup(t) {
  const f = cliMcpFixture(t);
  let proxy = await startProxy(t, f, "proxy-one");
  // Vault mode with a forwarder socket: the proxy can serve the vaulted server.
  const vault = new McpHeaderVault({
    servers: f.servers,
    tokens: { mode: "vault", holds: () => true, fileReasonFor: () => null },
    forwarderSocket: path.join(f.root, "forwarder.sock"),
  });
  const cli = new CliMcpBindings({
    servers: f.servers,
    extensions: f.extensions,
    warn: (line) => f.warnings.push(line),
    proxy: () => proxy,
    headers: () => vault,
  });
  const server = f.servers.create(
    {
      name: "docs",
      transport: "http",
      url: upstream,
      headers: { "X-Alpha": firstValue },
    },
    { bind: clis.map((id) => ["cli", id]) },
  );
  // The value moved into the vault: the store keeps a marker.
  assert.equal(
    vault.rows.commit(server.id, { "X-Alpha": ref }, { "X-Alpha": firstValue }),
    true,
  );
  assert.equal(vault.vaulted(server.id), true);
  const noValues = () => {
    for (const id of clis)
      if (fs.existsSync(f.file(id))) {
        const text = f.text(id);
        assert.equal(text.includes(firstValue), false, id);
        assert.equal(text.includes(ref), false, id);
        assert.equal(text.includes("agentpier-vault:"), false, id);
      }
  };
  return {
    f,
    cli,
    vault,
    server,
    noValues,
    proxy: () => proxy,
    setProxy: (next) => (proxy = next),
  };
}

test("a vaulted server is written as a proxy entry", async (t) => {
  const s = await setup(t);
  const results = s.cli.reconcileAll();
  const url = `${s.proxy().url}/mcp/${s.server.id}`;
  for (const cli of clis) {
    assert.equal(results[cli].statuses[s.server.id].status, "written", cli);
    const entry = s.f.entries(cli).docs;
    assert.equal(entry.url, url, cli);
    const headers = headersOf(cli, entry);
    assert.deepEqual(Object.keys(headers), ["Authorization"], cli);
    assert.match(headers.Authorization, /^Bearer apx1\./, cli);
  }
  assert.equal(s.f.entries("claude").docs.type, "http");
  assert.equal(s.f.entries("opencode").docs.type, "remote");
  s.noValues();
  // A second run changes nothing: the credential is stable.
  const again = s.cli.reconcileAll();
  for (const cli of clis) assert.deepEqual(again[cli].actions, [], cli);
});

test("only a header server goes through the proxy, whatever rows it holds", async (t) => {
  const s = await setup(t);
  // A marker left on a server whose authentication is OAuth (a crafted store).
  s.f.servers.db.prepare("UPDATE servers SET auth='oauth' WHERE id=?").run(s.server.id);
  assert.equal(s.vault.vaulted(s.server.id), true);
  const results = s.cli.reconcileAll();
  assert.equal(results.claude.statuses[s.server.id].status, "written");
  assert.equal(s.f.entries("claude").docs.url, upstream);
  s.noValues();
});

test("each CLI gets its own credential", async (t) => {
  const s = await setup(t);
  s.cli.reconcileAll();
  for (const cli of clis) {
    const { Authorization } = headersOf(cli, s.f.entries(cli).docs);
    assert.deepEqual(s.proxy().verify(Authorization), ["mcp", s.server.id, `cli:${cli}`]);
    assert.equal(
      Authorization,
      `Bearer ${s.proxy().credential(["mcp", s.server.id, `cli:${cli}`])}`,
    );
  }
});

test("no proxy removes the CLI entry", async (t) => {
  const s = await setup(t);
  s.cli.reconcileAll();
  assert.ok(s.f.entries("claude").docs);
  for (const down of [{ url: null, port: null }, null]) {
    s.setProxy(down);
    const results = s.cli.reconcileAll();
    for (const cli of clis) {
      assert.deepEqual(results[cli].statuses[s.server.id], {
        status: "error",
        reason: "proxy",
      });
      assert.equal(s.f.entries(cli).docs, undefined, cli);
    }
    s.noValues();
    const [shown] = await s.cli.decorate([s.f.servers.get(s.server.id)]);
    assert.equal(shown.cliStatus.claude.reason, "proxy");
    assert.equal(shown.cliStatus.claude.messageKey, "mcpServers.cliReasonProxy");
  }
});

test("a new proxy port rewrites the entries", async (t) => {
  const s = await setup(t);
  s.cli.reconcileAll();
  const first = s.proxy();
  const second = await startProxy(t, s.f, "proxy-two");
  assert.notEqual(second.port, first.port);
  s.setProxy(second);
  const results = s.cli.reconcileAll();
  for (const cli of clis) {
    assert.equal(results[cli].statuses[s.server.id].status, "written", cli);
    const entry = s.f.entries(cli).docs;
    assert.equal(entry.url, `${second.url}/mcp/${s.server.id}`, cli);
    assert.deepEqual(second.verify(headersOf(cli, entry).Authorization), [
      "mcp",
      s.server.id,
      `cli:${cli}`,
    ]);
  }
  s.noValues();
});

test("proxy entries are never adopted", async (t) => {
  const s = await setup(t);
  s.cli.reconcileAll();
  // A forgotten proxy entry under another name: a find that stays in the CLI.
  const written = s.f.entries("claude");
  s.f.write("claude", { ...written, stale: { ...written.docs } });
  const { finds } = s.cli.finds();
  const stale = finds.find((find) => find.name === "stale");
  assert.equal(stale.adoptable, false);
  assert.equal(stale.reason, "agentpier-proxy");
  assert.equal(stale.messageKey, "mcpServers.cliFindProxyEntry");
  await assert.rejects(
    async () =>
      adoptFinds({
        servers: s.f.servers,
        reconciler: s.cli.reconciler,
        groups: s.cli.findGroups(),
        keys: [stale.key],
      }),
    { status: 409 },
  );
  const byKey = s.cli.adopt({ keys: [stale.key] });
  assert.deepEqual(byKey.adopted, []);
  assert.equal(byKey.failed[0].reason, "not-adoptable");
  assert.deepEqual(s.cli.adopt({ all: true }).adopted, []);
  const count = s.f.servers.list().length;
  // The owner's edit of AgentPier's entry is still a proxy entry: a conflict that
  // cannot be adopted, and the server stays as it is.
  const other = s.proxy().credential(["mcp", s.server.id, "cli:codex"]);
  const edited = { ...written.docs, headers: { Authorization: `Bearer ${other}` } };
  s.f.write("claude", { docs: edited });
  const status = s.cli.reconciler.inspect("claude").statuses[s.server.id];
  assert.deepEqual(status, { status: "conflict", proxyEntry: true });
  const before = s.f.servers.get(s.server.id);
  await assert.rejects(s.cli.resolve(s.server.id, "claude", "adopt"), { status: 409 });
  assert.deepEqual(s.f.servers.get(s.server.id), before);
  assert.equal(s.vault.vaulted(s.server.id), true);
  assert.equal(s.f.servers.list().length, count);
  const { hash } = s.cli.reconciler.contested(s.server.id, "claude");
  assert.throws(() => s.cli.reconciler.claim(s.server.id, "claude", hash), {
    status: 409,
  });
  // The owner's entry was not recorded as AgentPier's.
  const [row] = s.f.servers.cliEntries.list("claude");
  assert.notEqual(row.hash, hash);
  assert.equal(row.pendingHash, null);
  // Overwriting with AgentPier's version stays possible.
  await s.cli.resolve(s.server.id, "claude", "overwrite");
  assert.equal(
    s.cli.reconciler.inspect("claude").statuses[s.server.id].status,
    "written",
  );
  s.noValues();
});

test("the sandbox opens the proxy port", async (t) => {
  const s = await setup(t);
  const account = s.f.accounts.get("local-claude");
  const prepared = await s.cli.prepare({
    account,
    launch: { ...launch(), openPorts: [s.proxy().port, 4] },
  });
  assert.deepEqual(prepared.openPorts, [s.proxy().port, 4]);
  const fresh = await s.cli.prepare({ account, launch: launch() });
  assert.deepEqual(fresh.openPorts, [s.proxy().port]);
  // Without a listening proxy there is no entry and no port.
  s.setProxy({ url: null, port: null });
  assert.deepEqual(await s.cli.prepare({ account, launch: launch() }), launch());
});

test("a managed account's start opens the port and keeps stdio grants on a failed lookup", async (t) => {
  const s = await setup(t);
  s.f.servers.create(
    { name: "local", transport: "stdio", command: s.f.executable("local"), args: [] },
    { bind: [["cli", "claude"]] },
  );
  const account = s.f.accounts.create({ name: "Managed", tool: "claude" });
  const prepared = await s.cli.prepare({ account, launch: launch() });
  assert.deepEqual(prepared.openPorts, [s.proxy().port]);
  const { openPorts: _port, ...granted } = prepared;
  assert.notDeepEqual(granted, launch());
  // The port lookup fails after the entries were written: the stdio grants stay,
  // only the port is missing.
  const real = s.proxy();
  s.setProxy(
    Object.create(real, {
      port: {
        get() {
          throw Object.assign(new Error("plain-words-for-failure"), { code: "EIO" });
        },
      },
      url: { value: real.url },
      credential: { value: (scope) => real.credential(scope) },
    }),
  );
  assert.deepEqual(await s.cli.prepare({ account, launch: launch() }), granted);
  assert.ok(s.f.warnings.some((line) => line.includes("(EIO)")));
});

test("a proxy entry is told by its shape", () => {
  const bearer = (scheme = "Bearer") => `${scheme} apx1.plain-words.more-words`;
  const at = (url) => ({ url });
  assert.equal(
    isProxyEntry(at("http://127.0.0.1:9/mcp/a"), { authorization: bearer() }),
    true,
  );
  assert.equal(
    isProxyEntry(at("http://127.0.0.1:9/mcp/a"), { AUTHORIZATION: bearer() }),
    true,
  );
  // Every loopback spelling and any case of the scheme.
  for (const url of ["http://localhost:9/mcp/a", "http://[::1]:9/mcp/a"])
    assert.equal(isProxyEntry(at(url), { Authorization: bearer() }), true, url);
  for (const scheme of ["bearer", "BEARER", "bEaReR"])
    assert.equal(
      isProxyEntry(at("http://127.0.0.1:9/mcp/a"), { Authorization: bearer(scheme) }),
      true,
      scheme,
    );
  for (const url of [
    "https://127.0.0.1:9/mcp/a",
    "http://mcp.example.test/mcp/a",
    "http://127.0.0.1:9/mcp/a/b",
    "http://127.0.0.1:9/other/a",
    "not a url",
  ])
    assert.equal(isProxyEntry(at(url), { Authorization: bearer() }), false, url);
  assert.equal(
    isProxyEntry(at("http://127.0.0.1:9/mcp/a"), { Authorization: bearer("Basic") }),
    false,
  );
  assert.equal(
    isProxyEntry(at("http://127.0.0.1:9/mcp/a"), { "X-Alpha": bearer() }),
    false,
  );
  assert.equal(isProxyEntry(at("http://127.0.0.1:9/mcp/a"), {}), false);
  assert.equal(isProxyEntry(null, null), false);
});

test("an ordinary remote server under /mcp/ with its own bearer stays adoptable", () => {
  const entry = {
    type: "http",
    url: "https://mcp.example.test/mcp/x",
    headers: { Authorization: `bearer ${firstValue}` },
  };
  const parsed = centralFromNative("claude", entry);
  assert.equal(parsed.ok, true);
  assert.equal(parsed.definition.url, entry.url);
  // Even a proxy-shaped credential on a public host is the owner's own server.
  const shaped = { ...entry, headers: { Authorization: "Bearer apx1.plain.words" } };
  assert.equal(centralFromNative("claude", shaped).ok, true);
});
