import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { parse as parseToml, stringify as stringifyToml } from "smol-toml";
import { cases, codexAuthStatus, command, url } from "../fixtures/cli-mcp-shapes.js";
import {
  browserAttempts,
  codexArgs,
  installedClis,
  isolatedHome,
  run,
} from "../helpers/cli-contract.js";
import { httpMcpServer } from "../helpers/mcp-test-servers.js";
import { sseMcpServer } from "../helpers/mcp-sse-server.js";
import { oauthMcpServer } from "../helpers/mcp-oauth-test-server.js";
import {
  centralFromNative,
  cliEntry,
} from "../../server/features/mcp-servers/cli-native.js";
import { RuntimeProxy } from "../../server/features/model-logins/runtime-proxy.js";
import { cliDriver } from "../../server/features/clis/drivers.js";
import { LocalRpcBroker } from "../../server/lib/local-rpc-broker.js";
import { writePrivate } from "../../server/lib/storage.js";
import { SessionToolsDoor } from "../../server/features/session-tools-door/session-tools-door.js";

// docs/cli-mcp-qualification.md records what this contract establishes.
const enabled = process.env.AGENTPIER_CLI_MCP_CONTRACT === "1";
const bins = enabled ? installedClis() : {};
const options = (cli) => ({
  skip: !enabled
    ? "set AGENTPIER_CLI_MCP_CONTRACT=1 to run the installed CLIs in a temporary HOME"
    : !bins[cli] && `${cli} is not installed`,
  timeout: 300000,
});

async function liveServers(t) {
  const servers = {
    http: await httpMcpServer(),
    sse: await sseMcpServer(),
    oauth: await oauthMcpServer(),
  };
  t.after(() => Promise.all(Object.values(servers).map((server) => server.close())));
  return { http: servers.http.url, sse: servers.sse.url, oauth: servers.oauth.url };
}

/**
 * The entry AgentPier writes for a server whose header values are in the key vault
 * (cli-reconciler.js): loopback `/mcp/<id>` with a proxy credential, here served by the
 * live HTTP server (which takes any path) in place of AgentPier's MCP proxy.
 */
function proxyEntry(t, cli, servers) {
  const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), "agentpier-cli-proxy-"));
  t.after(() => fs.rmSync(dataDir, { recursive: true, force: true }));
  const proxy = new RuntimeProxy({ dataDir, warn: () => {} });
  const credential = proxy.credential(["mcp", "srv-proxy", `cli:${cli}`]);
  const entry = cliEntry(
    cli,
    {
      transport: "http",
      url: `${new URL(servers.http).origin}/mcp/srv-proxy`,
      auth: "headers",
      args: [],
    },
    { headers: { Authorization: `Bearer ${credential}` }, env: {} },
  );
  assert.equal(centralFromNative(cli, entry).reason, "agentpier-proxy");
  return entry;
}

/** The fixture's entries for `cli`, named `ap-<case>` and pointed at live servers. */
function live(cli, servers) {
  const entries = {};
  for (const item of cases) {
    if (!item.native[cli]) continue;
    const target =
      item.central.auth === "oauth"
        ? servers.oauth
        : item.central.transport === "sse"
          ? servers.sse
          : servers.http;
    entries[`ap-${item.id}`] = JSON.parse(
      JSON.stringify(item.native[cli]).replaceAll(url, target),
    );
  }
  return entries;
}
const lineOf = (text, name) =>
  text.split("\n").find((line) => new RegExp(`(^|\\s)${name}(:|\\s)`).test(line));

test(
  "Claude Code lists every written entry with its transport and keeps it unchanged",
  options("claude"),
  async (t) => {
    // CLAUDE_CONFIG_DIR (with its secure storage) lies in the temporary HOME, so
    // Claude Code reads this .claude.json, never the owner's file or credentials.
    const isolated = isolatedHome(t);
    const { env, claudeConfig } = isolated;
    const servers = await liveServers(t);
    const entries = live("claude", servers);
    entries["ap-proxy"] = proxyEntry(t, "claude", servers);
    const file = path.join(claudeConfig, ".claude.json");
    fs.writeFileSync(file, JSON.stringify({ mcpServers: entries }, null, 2), {
      mode: 0o600,
    });
    const list = await run(bins.claude, ["mcp", "list"], env);
    t.diagnostic(list.text);
    for (const [name, entry] of Object.entries(entries)) {
      const line = lineOf(list.text, name);
      assert.ok(line, `${name} is listed:\n${list.text}`);
      if (entry.type === "http") assert.match(line, /\(HTTP\)/);
      if (entry.type === "sse") assert.match(line, /\(SSE\)/);
    }
    // Live header servers connect: the SSE form works.
    for (const name of ["ap-http", "ap-sse", "ap-proxy"])
      assert.match(lineOf(list.text, name), /Connected/);
    // An OAuth entry without a login asks for authentication instead of failing.
    for (const name of ["ap-http-oauth", "ap-sse-oauth"])
      assert.match(lineOf(list.text, name), /auth/i);
    // Claude rewrites ~/.claude.json on every start; AgentPier's entries survive as written.
    assert.deepEqual(JSON.parse(fs.readFileSync(file, "utf8")).mcpServers, entries);
    // A stdio working directory is not part of Claude's schema: it is dropped.
    await run(
      bins.claude,
      [
        "mcp",
        "add-json",
        "-s",
        "user",
        "with-cwd",
        JSON.stringify({ type: "stdio", command, args: [], cwd: "/tmp" }),
      ],
      env,
    );
    assert.equal(
      JSON.parse(fs.readFileSync(file, "utf8")).mcpServers["with-cwd"].cwd,
      undefined,
    );
    assert.deepEqual(browserAttempts(isolated), []);
  },
);

test(
  "Codex lists every written entry, keeps cwd, and has no SSE form",
  options("codex"),
  async (t) => {
    const isolated = isolatedHome(t);
    const { home, env } = isolated;
    const servers = await liveServers(t);
    const entries = live("codex", servers);
    // Codex's only remote form is streamable HTTP, even for an SSE endpoint.
    entries["ap-sse-as-http"] = { url: servers.sse, http_headers: {} };
    entries["ap-proxy"] = proxyEntry(t, "codex", servers);
    const file = path.join(home, ".codex/config.toml");
    fs.mkdirSync(path.dirname(file), { recursive: true, mode: 0o700 });
    fs.writeFileSync(file, stringifyToml({ mcp_servers: entries }), { mode: 0o600 });
    const listing = await run(bins.codex, codexArgs("mcp", "list", "--json"), env);
    t.diagnostic(listing.stdout);
    const listed = JSON.parse(listing.stdout);
    const byName = Object.fromEntries(listed.map((entry) => [entry.name, entry]));
    for (const name of Object.keys(entries)) assert.ok(byName[name], name);
    assert.equal(byName["ap-stdio"].transport.type, "stdio");
    assert.equal(byName["ap-stdio-cwd"].transport.cwd, "/tmp");
    assert.equal(byName["ap-http"].transport.type, "streamable_http");
    assert.deepEqual(Object.keys(byName["ap-http"].transport.http_headers), [
      "Authorization",
    ]);
    assert.equal(byName["ap-sse-as-http"].transport.type, "streamable_http");
    assert.equal(byName["ap-proxy"].transport.type, "streamable_http");
    assert.deepEqual(Object.keys(byName["ap-proxy"].transport.http_headers), [
      "Authorization",
    ]);
    assert.equal(byName["ap-http-oauth"].auth_status, codexAuthStatus.loggedOut);
    // Codex reads both timeouts in seconds (as floats) from the entry.
    assert.deepEqual(
      [
        byName["ap-stdio-timeouts"].startup_timeout_sec,
        byName["ap-stdio-timeouts"].tool_timeout_sec,
      ],
      [30, 450],
    );
    assert.deepEqual(
      [
        byName["ap-http-timeouts"].startup_timeout_sec,
        byName["ap-http-timeouts"].tool_timeout_sec,
      ],
      [null, 3600],
    );
    // smol-toml parses tables into null-prototype objects; compare plain values.
    const written = parseToml(fs.readFileSync(file, "utf8")).mcp_servers;
    assert.deepEqual(JSON.parse(JSON.stringify(written)), entries);
    assert.deepEqual(browserAttempts(isolated), []);
  },
);

test(
  "OpenCode lists every written entry, keeps cwd, and reaches SSE through remote",
  options("opencode"),
  async (t) => {
    const isolated = isolatedHome(t);
    const { home, env } = isolated;
    const servers = await liveServers(t);
    const entries = live("opencode", servers);
    entries["ap-proxy"] = proxyEntry(t, "opencode", servers);
    const marker = path.join(home, "cwd-marker");
    // A dedicated directory, compared by real path (on macOS /tmp is /private/tmp).
    const cwd = path.join(home, "cwd-target");
    fs.mkdirSync(cwd, { mode: 0o700 });
    // Not an MCP server: it only records the directory OpenCode starts it in.
    const probe = {
      type: "local",
      command: [
        process.execPath,
        "-e",
        "require('fs').writeFileSync(process.argv[1], process.cwd())",
        marker,
      ],
      cwd,
      enabled: true,
    };
    const file = path.join(home, ".config/opencode/opencode.jsonc");
    fs.mkdirSync(path.dirname(file), { recursive: true, mode: 0o700 });
    fs.writeFileSync(
      file,
      JSON.stringify({ mcp: { ...entries, "ap-cwd-probe": probe } }, null, 2),
      { mode: 0o600 },
    );
    const list = await run(bins.opencode, ["mcp", "list"], env);
    t.diagnostic(list.text);
    for (const name of Object.keys(entries))
      assert.ok(lineOf(list.text, name), `${name}:\n${list.text}`);
    for (const name of ["ap-http", "ap-sse", "ap-proxy"])
      assert.match(lineOf(list.text, name), /connected/);
    // The marker proves OpenCode started the command, in the configured `cwd`.
    assert.ok(
      fs.existsSync(marker),
      `OpenCode did not start the cwd probe:\n${list.text}`,
    );
    const started = fs.realpathSync(fs.readFileSync(marker, "utf8"));
    t.diagnostic(`cwd probe started in ${started}`);
    assert.equal(started, fs.realpathSync(cwd));
    const auth = await run(bins.opencode, ["mcp", "auth", "list"], env);
    t.diagnostic(auth.text);
    assert.match(auth.text, /ap-http-oauth[\s\S]*?not authenticated/);
    const after = JSON.parse(fs.readFileSync(file, "utf8")).mcp;
    delete after["ap-cwd-probe"];
    assert.deepEqual(after, entries);
    assert.deepEqual(browserAttempts(isolated), []);
  },
);

/**
 * The session tools door (session-tools-door.js) in front of a LocalRpcBroker, the
 * socket AgentBus and memory serve: entries written by each CLI's URL form of
 * addMcpServer, one with the right bearer and one with a wrong one.
 */
async function doorEntries(t, cli) {
  const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), "agentpier-cli-door-"));
  t.after(() => fs.rmSync(dataDir, { recursive: true, force: true }));
  const token = "ab".repeat(32);
  const broker = new LocalRpcBroker({
    root: dataDir,
    name: "contract",
    respond: async (credential, request) => {
      if (credential.token !== token) throw Error("refused");
      if (request.id === undefined) return null;
      const result =
        request.method === "initialize"
          ? {
              protocolVersion: request.params?.protocolVersion ?? "2025-06-18",
              capabilities: { tools: {} },
              serverInfo: { name: "agentpier_contract", version: "1.0.0" },
            }
          : request.method === "tools/list"
            ? { tools: [{ name: "ping", inputSchema: { type: "object" } }] }
            : {};
      return { jsonrpc: "2.0", id: request.id, result };
    },
  });
  await broker.ready;
  t.after(async () => {
    await broker.close();
    fs.rmSync(path.dirname(broker.socketPath), { recursive: true, force: true });
  });
  const door = new SessionToolsDoor({
    dataDir,
    sockets: {
      agentbus: () => broker.socketPath,
      memory: () => null,
      session: () => null,
    },
    log: { warn: () => {} },
  });
  await door.start();
  t.after(() => door.close());
  const launch = { args: [], env: {} };
  const entries = {};
  for (const [name, secret] of [
    ["ap-door", token],
    ["ap-door-wrong", "cd".repeat(32)],
  ]) {
    const server = { name, url: door.url("agentbus"), bearer: `contract.${secret}` };
    if (cli === "claude") {
      const plugin = path.join(dataDir, name);
      cliDriver("claude").addMcpServer(launch, server, {
        pluginFolder: () => plugin,
        manifest: { name, version: "1.0.0", description: "Contract." },
        write: writePrivate,
      });
      entries[name] = JSON.parse(
        fs.readFileSync(path.join(plugin, ".mcp.json"), "utf8"),
      ).mcpServers[name];
    } else if (cli === "opencode") {
      cliDriver("opencode").addMcpServer(launch, server);
      entries[name] = JSON.parse(launch.env.OPENCODE_CONFIG_CONTENT).mcp[name];
    } else {
      cliDriver("codex").addMcpServer(launch, server);
      entries[name] = parseToml(
        launch.args.at(-1).replace(/^mcp_servers\.[^=]+=/, "x="),
      ).x;
    }
  }
  return { entries, env: launch.env, broker };
}

test(
  "Claude Code connects to the session tools door with its bearer and fails without it",
  options("claude"),
  async (t) => {
    const isolated = isolatedHome(t);
    const { entries } = await doorEntries(t, "claude");
    const file = path.join(isolated.claudeConfig, ".claude.json");
    fs.writeFileSync(file, JSON.stringify({ mcpServers: entries }), { mode: 0o600 });
    const list = await run(bins.claude, ["mcp", "list"], isolated.env);
    t.diagnostic(list.text);
    assert.match(lineOf(list.text, "ap-door"), /\(HTTP\)[\s\S]*Connected/);
    assert.doesNotMatch(lineOf(list.text, "ap-door-wrong"), /Connected/);
    assert.deepEqual(browserAttempts(isolated), []);
  },
);

test(
  "OpenCode connects to the session tools door with its bearer and fails without it",
  options("opencode"),
  async (t) => {
    const isolated = isolatedHome(t);
    const { entries } = await doorEntries(t, "opencode");
    const file = path.join(isolated.home, ".config/opencode/opencode.jsonc");
    fs.mkdirSync(path.dirname(file), { recursive: true, mode: 0o700 });
    fs.writeFileSync(file, JSON.stringify({ mcp: entries }), { mode: 0o600 });
    const list = await run(bins.opencode, ["mcp", "list"], isolated.env);
    t.diagnostic(list.text);
    assert.match(lineOf(list.text, "ap-door"), /connected/);
    assert.doesNotMatch(lineOf(list.text, "ap-door-wrong"), /\bconnected/);
    assert.deepEqual(browserAttempts(isolated), []);
  },
);

test(
  "Codex reads the door's URL and the bearer's variable from the launch override",
  options("codex"),
  async (t) => {
    const isolated = isolatedHome(t);
    const { entries, env } = await doorEntries(t, "codex");
    const file = path.join(isolated.home, ".codex/config.toml");
    fs.writeFileSync(file, stringifyToml({ mcp_servers: entries }), { mode: 0o600 });
    const listing = await run(bins.codex, codexArgs("mcp", "list", "--json"), {
      ...isolated.env,
      ...env,
    });
    t.diagnostic(listing.stdout);
    const byName = Object.fromEntries(
      JSON.parse(listing.stdout).map((entry) => [entry.name, entry]),
    );
    assert.equal(byName["ap-door"].transport.type, "streamable_http");
    assert.equal(byName["ap-door"].transport.url, entries["ap-door"].url);
    assert.equal(
      byName["ap-door"].transport.bearer_token_env_var,
      "AGENTPIER_AP_DOOR_TOKEN",
    );
    // `codex mcp list` does not connect; the bearer is never in its arguments.
    assert.equal(JSON.stringify(entries).includes("ab".repeat(32)), false);
  },
);
