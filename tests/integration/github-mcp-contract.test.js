import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import http from "node:http";
import os from "node:os";
import path from "node:path";
import { createHash, randomUUID } from "node:crypto";
import { spawn } from "node:child_process";
import {
  githubServerArgs,
  githubServerEnv,
} from "../../server/features/assistants/agent-github.js";
import { installGithubMcp } from "../../server/features/tools/github-mcp-installer.js";
import { run } from "../../server/features/tools/tool-run.js";
import { AccessTokens } from "../../server/features/github-broker/access-tokens.js";
import { BrokerRoutes } from "../../server/features/github-broker/broker-routes.js";
import { GithubBroker } from "../../server/features/github-broker/github-broker.js";
import {
  basicSecret,
  GITHUB_KIND,
  GITHUB_PLACEMENT,
  githubOrigins,
} from "../../server/features/repositories/github-token-vault.js";
import { startForwarder } from "../helpers/vault-forwarder-fixture.js";

// Opt-in: the pinned github-mcp-server against a fake GitHub API. Either name an
// installed binary (AGENTPIER_GITHUB_MCP_BINARY) or let the test download and check
// the pinned release (AGENTPIER_GITHUB_MCP_CONTRACT=1; needs network).
const binary = process.env.AGENTPIER_GITHUB_MCP_BINARY;
const download = process.env.AGENTPIER_GITHUB_MCP_CONTRACT === "1";
const token = "ghp_contract_token_never_echoed";

async function serverBinary(t) {
  if (binary) return binary;
  const root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "github-mcp-")));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  return (await installGithubMcp({ root, run, env: { PATH: "/usr/bin:/bin" } }))
    .executable;
}

// A GitHub Enterprise-style API over plain HTTP on loopback (GITHUB_HOST accepts it).
async function fakeGithub(t) {
  const requests = [];
  const server = http.createServer((req, res) => {
    requests.push({ method: req.method, url: req.url, auth: req.headers.authorization });
    res.setHeader("content-type", "application/json");
    res.setHeader("x-oauth-scopes", "repo");
    if (/\/repos\/octo\/app\/issues\/7$/.test(req.url))
      return res.end(
        JSON.stringify({ number: 7, title: "Fix login", state: "open", body: "Steps" }),
      );
    res.end("{}");
  });
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  t.after(() => server.close());
  return { url: `http://127.0.0.1:${server.address().port}`, requests };
}

// Starts the server as the Gateway would (compiled command, args, env) and speaks
// MCP over stdio: initialize, list tools, call one.
function mcpClient(t, command, level, host, env = githubServerEnv(host, token)) {
  const child = spawn(command, githubServerArgs(level), {
    env: { PATH: "/usr/bin:/bin", ...env },
    stdio: ["pipe", "pipe", "pipe"],
  });
  t.after(() => child.kill("SIGKILL"));
  let stderr = "",
    buffer = "",
    next = 1;
  const waiting = new Map();
  child.stderr.on("data", (chunk) => (stderr += chunk));
  child.stdout.on("data", (chunk) => {
    buffer += chunk;
    for (let at; (at = buffer.indexOf("\n")) >= 0;) {
      const message = JSON.parse(buffer.slice(0, at));
      buffer = buffer.slice(at + 1);
      waiting.get(message.id)?.(message);
    }
  });
  const call = (method, params = {}) =>
    new Promise((resolve) => {
      const id = next++;
      waiting.set(id, resolve);
      child.stdin.write(`${JSON.stringify({ jsonrpc: "2.0", id, method, params })}\n`);
    });
  return {
    stderr: () => stderr,
    async start() {
      await call("initialize", {
        protocolVersion: "2025-06-18",
        capabilities: {},
        clientInfo: { name: "agentpier-contract", version: "1" },
      });
      child.stdin.write(
        `${JSON.stringify({ jsonrpc: "2.0", method: "notifications/initialized" })}\n`,
      );
      return (await call("tools/list")).result.tools.map((tool) => tool.name);
    },
    call,
  };
}

test(
  "the pinned GitHub MCP server offers each level's tools and uses the token",
  { skip: !binary && !download, timeout: 300000 },
  async (t) => {
    const command = await serverBinary(t);
    const github = await fakeGithub(t);
    const read = mcpClient(t, command, "read", github.url);
    const readTools = await read.start();
    assert.ok(readTools.includes("issue_read"));
    assert.ok(readTools.includes("actions_list"));
    for (const name of ["create_pull_request", "issue_write", "push_files"])
      assert.ok(!readTools.includes(name), name);
    const result = await read.call("tools/call", {
      name: "issue_read",
      arguments: { method: "get", owner: "octo", repo: "app", issue_number: 7 },
    });
    assert.match(result.result.content[0].text, /Fix login/);
    const call = github.requests.find((r) => r.url.endsWith("/issues/7"));
    assert.equal(call.url, "/api/v3/repos/octo/app/issues/7");
    assert.match(call.auth, new RegExp(`${token}$`));
    const write = mcpClient(t, command, "write", github.url);
    const writeTools = await write.start();
    for (const name of [
      "create_pull_request",
      "issue_write",
      "create_or_update_file",
      "merge_pull_request",
      "delete_file",
      "push_files",
      "actions_list",
      "actions_get",
      // Nothing is excluded at this level (AGENTPIER-134).
      "actions_run_trigger",
      "create_repository",
      "fork_repository",
    ])
      assert.ok(writeTools.includes(name), name);
    // The server itself withholds delete_repository while no request-state key
    // (GITHUB_MCP_SERVER_MRTR_STATE_KEY) protects its confirmation round trip.
    assert.ok(!writeTools.includes("delete_repository"));
    // The token never shows up in a tool result or the server's log output.
    assert.doesNotMatch(JSON.stringify(result), new RegExp(token));
    assert.doesNotMatch(read.stderr() + write.stderr(), new RegExp(token));
  },
);

// A github.com repository as the API answers it: octo/app with README.md on main and
// issue 7. Every request is recorded; anything else answers 404.
async function fakeGithubApi(t) {
  const text = "hello from the vault\n";
  const content = Buffer.from(text).toString("base64");
  const sha = createHash("sha1")
    .update(`blob ${Buffer.byteLength(text)}\0${text}`)
    .digest("hex");
  const requests = [];
  const server = http.createServer((req, res) => {
    req.resume();
    requests.push({ method: req.method, url: req.url, auth: req.headers.authorization });
    res.setHeader("content-type", "application/json");
    const answer = (body) => res.end(JSON.stringify(body));
    const url = req.url.split("?")[0];
    if (url === "/repos/octo/app")
      return answer({ name: "app", full_name: "octo/app", default_branch: "main" });
    if (url === "/repos/octo/app/git/ref/heads/main")
      return answer({
        ref: "refs/heads/main",
        object: { sha: "c0ffee", type: "commit" },
      });
    if (url === "/repos/octo/app/contents/README.md")
      return answer({
        type: "file",
        name: "README.md",
        path: "README.md",
        sha,
        size: Buffer.byteLength(text),
        encoding: "base64",
        content,
      });
    if (url === `/repos/octo/app/git/blobs/${sha}`)
      return answer({ sha, size: Buffer.byteLength(text), encoding: "base64", content });
    if (url === "/repos/octo/app/issues/7")
      return answer({ number: 7, title: "Fix login", state: "open", body: "Steps" });
    res.statusCode = 404;
    answer({ message: "Not Found" });
  });
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  t.after(() => server.close());
  return { origin: `http://127.0.0.1:${server.address().port}`, requests, text };
}

// Vault mode: the server takes the broker's MCP door as a GitHub Enterprise host with
// the pair's access token; the real broker and the real vault forwarder send each
// request to a loopback stand-in for api.github.com with the connection's record.
test(
  "the pinned GitHub MCP server works through the broker's MCP door",
  { skip: !binary && !download, timeout: 300000 },
  async (t) => {
    const command = await serverBinary(t);
    const github = await fakeGithubApi(t);
    const forwarder = await startForwarder(t);
    const dir = fs.realpathSync(fs.mkdtempSync("/tmp/apmc-"));
    t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
    const refs = {};
    for (const origin of githubOrigins("https://github.com")) {
      refs[origin] = randomUUID();
      forwarder.tokens.put({
        ref: refs[origin],
        kind: GITHUB_KIND,
        origin: github.origin,
        placement: GITHUB_PLACEMENT,
        secret: basicSecret(token),
      });
    }
    const repositories = {
      credential: (id) => ({ id, host: "https://github.com" }),
      secret: (id) => (id === "c1" ? { vaultRefs: refs } : null),
    };
    const accessTokens = new AccessTokens({
      file: path.join(dir, "data", "github-broker", "access.json"),
    });
    const broker = new GithubBroker({
      dataDir: path.join(dir, "data"),
      routes: new BrokerRoutes({
        accessTokens,
        githubTokens: { refs: (id) => (id === "c1" ? refs : null) },
        repositories,
      }),
      accessTokens,
      forwarderSocket: forwarder.socket,
      home: dir,
      directRequest: () => {
        throw new Error("the GitHub broker sends no request in this test");
      },
      log: { warn() {}, info() {}, error() {} },
    });
    t.after(() => broker.close());
    await broker.start();
    const access = broker.issueToken("mcp:c1:read", {
      hosts: { "github.com": "c1" },
      sandboxed: false,
    });
    const env = githubServerEnv("https://github.com", access, {
      brokerUrl: `http://127.0.0.1:${broker.port}`,
    });
    const client = mcpClient(t, command, "read", null, env);
    const tools = await client.start();
    assert.ok(tools.includes("get_file_contents"));
    assert.ok(!tools.includes("push_files"));
    const file = await client.call("tools/call", {
      name: "get_file_contents",
      arguments: { owner: "octo", repo: "app", path: "README.md" },
    });
    assert.equal(file.result.isError, undefined, JSON.stringify(file));
    assert.ok(JSON.stringify(file.result.content).includes("hello from the vault"));
    const issue = await client.call("tools/call", {
      name: "issue_read",
      arguments: { method: "get", owner: "octo", repo: "app", issue_number: 7 },
    });
    assert.match(issue.result.content[0].text, /Fix login/);
    // Every request reached the API host's paths (no /raw/…) with the connection's
    // token from the vault record; the access token never reached GitHub.
    assert.ok(github.requests.length >= 2);
    for (const request of github.requests) {
      assert.match(request.url, /^\/repos\/octo\/app(\/|$)/);
      assert.ok(!request.url.startsWith("/raw/"));
      assert.ok(!String(request.auth).includes(access));
      assert.equal(request.auth, `Basic ${basicSecret(token)}`, request.url);
    }
    assert.doesNotMatch(client.stderr(), new RegExp(access));
  },
);
