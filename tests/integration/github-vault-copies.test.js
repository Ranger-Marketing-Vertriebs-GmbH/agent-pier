// Copies of a GitHub connection token outside its secret file, written in file mode,
// after the server starts in vault mode (server/application/github-vault-wiring.js):
// the session and agent gh folders, the agents' compiled MCP environment (a Hermes
// home's .env) and the leftovers of an interrupted write or clone. Against the real
// vault daemon (unprivileged, temporary folders), the real broker, the real
// GithubCredentials and AgentGithub, and a loopback fake GitHub that `originFor` maps
// every logical origin to. The agent feature is a stand-in: its Hermes "apply" writes
// the .env from AgentGithub.mcpInputs, as the runtime compiles it.
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { EventEmitter } from "node:events";
import fs from "node:fs";
import http from "node:http";
import path from "node:path";
import test, { after } from "node:test";
import { wireGithubVault } from "../../server/application/github-vault-wiring.js";
import { wireVaultTokens } from "../../server/application/vault-token-wiring.js";
import { AgentGithub } from "../../server/features/assistants/agent-github.js";
import {
  GithubCredentials,
  agentFolderName,
} from "../../server/features/repositories/github-credentials.js";
import { basicSecret } from "../../server/features/repositories/github-token-vault.js";
import { RepositoryStore } from "../../server/features/repositories/repository-store.js";
import { disabledToken } from "../../server/features/repositories/session-git-credential.js";
import { createFileTokenBackend } from "../../server/features/ssh/token-backend.js";
import { TicketStore } from "../../server/features/tickets/ticket-store.js";
import { createVaultDaemonFixture } from "../helpers/vault-daemon-fixture.js";
import { startTokenVault } from "../helpers/vault-token-backend-fixture.js";
import { collector, dataFolder, filesBelow } from "../helpers/token-store-seed.js";

const vault = createVaultDaemonFixture();
after(vault.cleanup);

const HOST = "https://git.corp.example";
const GH_HOST = "git.corp.example";
const TOKEN = "ghp_abc";
const SECRETS = [TOKEN, basicSecret(TOKEN)];
const account = { tool: "codex" };
const readJson = (file) => JSON.parse(fs.readFileSync(file, "utf8"));

function listen(server) {
  const sockets = new Set();
  server.on("connection", (socket) => {
    sockets.add(socket);
    socket.once("close", () => sockets.delete(socket));
  });
  return new Promise((resolve) =>
    server.listen(0, "127.0.0.1", () =>
      resolve(() => {
        for (const socket of sockets) socket.destroy();
        return new Promise((done) => server.close(() => done()));
      }),
    ),
  );
}

// A fake GitHub Enterprise Server: GET /api/v3/user answers 200 for the Basic value of
// TOKEN, anything else 401.
async function fakeGithub(t) {
  const fake = { authorizations: [] };
  const server = http.createServer((req, res) => {
    req.resume();
    fake.authorizations.push(req.headers.authorization ?? null);
    const known = req.headers.authorization === `Basic ${basicSecret(TOKEN)}`;
    if (req.url !== "/api/v3/user" || !known) {
      res.writeHead(401, { "content-type": "application/json" });
      return res.end("{}");
    }
    res.writeHead(200, { "content-type": "application/json", "x-oauth-scopes": "repo" });
    res.end(JSON.stringify({ login: "octo" }));
  });
  t.after(await listen(server));
  fake.origin = `http://127.0.0.1:${server.address().port}`;
  return fake;
}

/** The files below `folder` (relative paths) that hold any of `values`. */
function grepTree(folder, values) {
  return filesBelow(folder)
    .filter(({ bytes }) => values.some((value) => bytes.includes(value)))
    .map(({ file }) => path.relative(folder, file))
    .sort();
}

// The agent feature as the wiring reaches it: `assistants.admit` and
// `workflows.github`, a real AgentGithub over a stand-in agent store. Its MCP apply
// writes the Hermes agent's .env from mcpInputs and prepares its shell folder, as the
// Hermes runtime's apply does (assistant-config.js applyOwnProcess).
function agentFeature(s) {
  const profile = {
    id: "a1",
    runtimeAgentId: "hermes-a1",
    shell: "full",
    revision: 1,
  };
  const envFile = path.join(
    s.dataDir,
    "assistants",
    "hermes",
    "state",
    "hermes-a1",
    ".env",
  );
  const workflows = {
    s: {
      // services.github, read per call: a restart builds a new one.
      get github() {
        return s.github;
      },
      repositories: s.repositories,
      githubMcp: { executable: () => "/fixture/github-mcp-server", ensure() {} },
    },
    a: { store: { listAssistants: () => [profile], getAssistant: () => profile } },
    access: { get: () => ({ github: { credentialId: s.id, level: "write" } }) },
  };
  const github = new AgentGithub(workflows);
  const apply = async () => {
    const { secrets } = github.mcpInputs([profile]);
    const env = Object.values(secrets).flatMap((secret) =>
      Object.entries(secret.env).map(([key, value]) => `${key}=${value}`),
    );
    fs.mkdirSync(path.dirname(envFile), { recursive: true });
    fs.writeFileSync(envFile, `${env.join("\n")}\n`, { mode: 0o600 });
    await github.shellPath(profile);
  };
  workflows.a.mcp = { applySaved: apply };
  const refreshes = [];
  const assistants = {
    workflows: { github },
    admit(operation) {
      const run = Promise.resolve().then(operation);
      refreshes.push(run);
      return run;
    },
  };
  return { profile, envFile, github, assistants, refreshes, apply };
}

/**
 * A data folder with connection Corp to HOST (file mode, the agents' default) and the
 * copies of its token file mode writes: session s1's gh folder, agent a1's GitHub
 * folder and the .env its Hermes home compiles; with `leftovers`, the files an
 * interrupted secret write, gh-folder write or clone leaves behind.
 */
async function seed(t, { leftovers = true } = {}) {
  const dataDir = dataFolder(t, "ap-gvcp-");
  const home = path.join(dataDir, "home");
  const cwd = path.join(dataDir, "work");
  fs.mkdirSync(home);
  fs.mkdirSync(cwd);
  const repositories = new RepositoryStore({ dataDir, home });
  t.after(() => repositories.close());
  const id = repositories.createCredential({
    name: "Corp",
    host: HOST,
    token: TOKEN,
    agentDefault: true,
  }).id;
  const github = new GithubCredentials({
    dataDir,
    repositories,
    resolveGh: () => null,
    helperLocation: () => ({
      node: "/fixture/node",
      script: "/fixture/h.mjs",
      reads: [],
    }),
  });
  const s = { dataDir, home, cwd, repositories, id, github, log: collector() };
  s.folder = (name) => path.join(github.directory, name);
  s.launch = (replace = false) =>
    github.prepare({ id: "s1", account, cwd, launch: { env: {} }, replace });
  await s.launch();
  s.agents = agentFeature(s);
  await s.agents.apply();
  if (leftovers) {
    // An interrupted writePrivate of the secret file, writeJsonAtomic of hosts.yml and
    // a clone killed before its scratch folder went.
    const secret = repositories.secretFile(id);
    fs.copyFileSync(secret, `${secret}.${randomUUID()}.tmp`);
    fs.copyFileSync(
      path.join(s.folder("s1"), "hosts.yml"),
      path.join(s.folder("s1"), `.tmp-${process.pid}-0a1b2c3d`),
    );
    const scratch = path.join(dataDir, ".clone-Xy12Ab");
    fs.mkdirSync(scratch, { mode: 0o700 });
    fs.writeFileSync(
      path.join(scratch, "credential.json"),
      JSON.stringify({ host: HOST, token: TOKEN }),
    );
    // The staging folder of a broker CA written when the process stopped, and a
    // folder of the owner's whose name is close to it.
    s.caStaging = path.join(dataDir, ".broker-ca-Q7wZ1p");
    fs.mkdirSync(s.caStaging, { mode: 0o700 });
    fs.writeFileSync(path.join(s.caStaging, "ca-key.pem"), "key\n", { mode: 0o600 });
    s.ownFolder = path.join(dataDir, ".broker-ca-kept-folder");
    fs.mkdirSync(s.ownFolder);
  }
  return s;
}

/**
 * The start in vault mode on `s`'s data folder: a vault (one per test), the wiring's
 * move with the broker on a short temporary home, and (`agents`) the agent feature
 * connected or switched off. Resolves when the move and the refresh it started are done.
 */
async function startInVaultMode(t, s, { agents = true } = {}) {
  s.v ??= await startTokenVault(t, vault);
  s.fake ??= await fakeGithub(t);
  s.brokerHome ??= (() => {
    const folder = fs.mkdtempSync("/tmp/apgh-");
    t.after(() => fs.rmSync(folder, { recursive: true, force: true }));
    return folder;
  })();
  s.feature = { events: new EventEmitter() };
  const services = {
    config: { dataDir: s.dataDir },
    sshManagement: { store: { keyBackend: { agentSocket: s.v.agentSocket } } },
    sshVault: { tokenBackend: s.v.backend },
    repositories: s.repositories,
    github: s.github,
    assistants: agents ? s.agents.assistants : null,
    assistantFeature: s.feature,
  };
  const wired = wireGithubVault(services, {
    log: s.log,
    originFor: () => s.fake.origin,
    brokerSeams: {
      home: s.brokerHome,
      directRequest: () => {
        throw new Error("the GitHub broker sends no request in this test");
      },
    },
  });
  t.after(() => services.githubBroker?.close());
  s.services = services;
  s.broker = services.githubBroker;
  s.result = await wired.move();
  await Promise.all(s.agents.refreshes);
  return s;
}

// No token, Basic value or access token (session, agent shell, agent MCP server) in a
// log line.
function assertCleanLog(s) {
  const holders = ["session:s1", "agent:a1", `mcp:${s.id}:write`];
  const values = [...SECRETS, ...holders.map((holder) => s.broker.token(holder))];
  for (const line of s.log.lines)
    for (const value of values) assert.ok(!line.includes(value), line);
}

/** One request over a gh socket as gh sends it; `{ status, body }`. */
function overSocket(socket, { host, path: target, token }) {
  return new Promise((resolve, reject) => {
    const req = http.request(
      {
        socketPath: socket,
        path: target,
        headers: { host, authorization: `token ${token}` },
      },
      (res) => {
        const chunks = [];
        res.on("data", (chunk) => chunks.push(chunk));
        res.on("end", () =>
          resolve({ status: res.statusCode, body: Buffer.concat(chunks).toString() }),
        );
      },
    );
    req.on("error", reject);
    req.end();
  });
}

test("after the move no file under the data directory holds the token or its Basic value", async (t) => {
  const s = await seed(t);
  // File mode wrote every copy.
  assert.deepEqual(
    grepTree(s.dataDir, SECRETS),
    [
      ".clone-Xy12Ab/credential.json",
      path.join("assistants", "hermes", "state", "hermes-a1", ".env"),
      path.join("github-sessions", agentFolderName("a1"), "hosts.yml"),
      path.join("github-sessions", "s1", ".tmp-" + process.pid + "-0a1b2c3d"),
      path.join("github-sessions", "s1", "hosts.yml"),
      ...fs
        .readdirSync(path.join(s.dataDir, "repository-secrets"))
        .map((name) => path.join("repository-secrets", name))
        .sort(),
    ].sort(),
  );
  await startInVaultMode(t, s);
  assert.deepEqual(s.result, { moved: 1, left: 0 });
  assert.deepEqual(grepTree(s.dataDir, SECRETS), []);
  assert.equal(fs.existsSync(s.caStaging), false);
  assert.equal(fs.existsSync(s.ownFolder), true);
  // The copies now use the broker: the agent's gh folder and shell, its MCP server.
  const agentHolder = "agent:a1";
  const agentToken = s.broker.token(agentHolder);
  assert.ok(agentToken);
  assert.equal(
    readJson(path.join(s.folder(agentFolderName("a1")), "hosts.yml"))[GH_HOST]
      .oauth_token,
    agentToken,
  );
  assert.match(
    fs.readFileSync(path.join(s.folder(agentFolderName("a1")), "shell-env.sh"), "utf8"),
    new RegExp(`127\\.0\\.0\\.1:${s.broker.port}`),
  );
  const env = fs.readFileSync(s.agents.envFile, "utf8");
  assert.match(
    env,
    new RegExp(`^GITHUB_HOST=http://127\\.0\\.0\\.1:${s.broker.port}$`, "m"),
  );
  assert.doesNotMatch(env, /ghp_/);
  assert.equal(s.agents.refreshes.length, 1);
  assertCleanLog(s);
});

test("a session started before the move has the disabled token until it is reloaded, then works", async (t) => {
  const s = await seed(t, { leftovers: false });
  await startInVaultMode(t, s);
  const hosts = path.join(s.folder("s1"), "hosts.yml");
  const config = path.join(s.folder("s1"), "config.yml");
  // No holder: its files were written in file mode, it keeps running on what it has.
  assert.equal(readJson(hosts)[GH_HOST].oauth_token, disabledToken);
  assert.equal(readJson(config).http_unix_socket, undefined);
  assert.equal(s.broker.token("session:s1"), null);
  // The reload launches it again with the broker.
  await s.launch(true);
  const token = s.broker.token("session:s1");
  const socket = s.broker.socket("session:s1");
  assert.ok(token && socket);
  assert.equal(readJson(hosts)[GH_HOST].oauth_token, token);
  assert.equal(readJson(config).http_unix_socket, socket);
  const answer = await overSocket(socket, {
    host: GH_HOST,
    path: "/api/v3/user",
    token,
  });
  assert.equal(answer.status, 200);
  assert.match(answer.body, /octo/);
  assert.equal(s.fake.authorizations.at(-1), `Basic ${basicSecret(TOKEN)}`);
  assert.deepEqual(grepTree(s.dataDir, SECRETS), []);
  assertCleanLog(s);
});

test("after a restart in vault mode the gh files of sessions and agents name the broker again", async (t) => {
  const s = await seed(t, { leftovers: false });
  await startInVaultMode(t, s);
  await s.launch(true);
  const sessionToken = s.broker.token("session:s1");
  const sessionSocket = s.broker.socket("session:s1");
  const agentHolder = "agent:a1";
  const agentToken = s.broker.token(agentHolder);
  const agentSocket = s.broker.socket(agentHolder);
  await s.broker.close();
  // The restart: services.js syncs the gh folders before the broker exists, then the
  // token step wires the vault again over the same data folder; nothing is left to move.
  s.github = new GithubCredentials({
    dataDir: s.dataDir,
    repositories: s.repositories,
    resolveGh: () => null,
    helperLocation: () => ({
      node: "/fixture/node",
      script: "/fixture/h.mjs",
      reads: [],
    }),
  });
  await s.github.sync();
  const hosts = path.join(s.folder("s1"), "hosts.yml");
  assert.equal(readJson(hosts)[GH_HOST].oauth_token, disabledToken);
  s.agents.refreshes.length = 0;
  await startInVaultMode(t, s);
  assert.deepEqual(s.result, { moved: 0, left: 0 });
  assert.equal(readJson(hosts)[GH_HOST].oauth_token, sessionToken);
  assert.equal(
    readJson(path.join(s.folder("s1"), "config.yml")).http_unix_socket,
    sessionSocket,
  );
  const agentFolder = s.folder(agentFolderName("a1"));
  assert.equal(
    readJson(path.join(agentFolder, "hosts.yml"))[GH_HOST].oauth_token,
    agentToken,
  );
  assert.equal(
    readJson(path.join(agentFolder, "config.yml")).http_unix_socket,
    agentSocket,
  );
  // The agents were brought in line with the broker at this start too.
  assert.equal(s.agents.refreshes.length, 1);
  assert.deepEqual(grepTree(s.dataDir, SECRETS), []);
  assertCleanLog(s);
});

test("with agents switched off, a stored Hermes .env that names the token is rewritten at the next agent start and the start log says so once", async (t) => {
  const s = await seed(t, { leftovers: false });
  await startInVaultMode(t, s, { agents: false });
  // Nothing could compile it: the .env keeps the token until the agents start.
  assert.deepEqual(grepTree(s.dataDir, SECRETS), [
    path.join("assistants", "hermes", "state", "hermes-a1", ".env"),
  ]);
  const notes = s.log.lines.filter((line) => /agent/i.test(line));
  assert.equal(notes.length, 1);
  assert.match(notes[0], /next start/);
  assert.equal(s.agents.refreshes.length, 0);
  // The owner switches the agents on: the feature connects and starts.
  s.services.assistants = s.agents.assistants;
  s.feature.events.emit("started");
  assert.equal(s.agents.refreshes.length, 1);
  await Promise.all(s.agents.refreshes);
  assert.deepEqual(grepTree(s.dataDir, SECRETS), []);
  assert.match(fs.readFileSync(s.agents.envFile, "utf8"), /GITHUB_HOST=http:\/\/127/);
  assert.equal(s.log.lines.filter((line) => /agent/i.test(line)).length, 1);
  assertCleanLog(s);
});

test("file mode: the start rewrites no copy and logs nothing", async (t) => {
  const s = await seed(t);
  const services = {
    config: { dataDir: s.dataDir },
    repositories: s.repositories,
    github: s.github,
    assistants: s.agents.assistants,
    assistantFeature: { events: new EventEmitter() },
    ticketStore: new TicketStore({ dataDir: s.dataDir }),
    sshVault: { tokenBackend: createFileTokenBackend() },
  };
  const before = filesBelow(s.dataDir).map(({ file, bytes }) => [file, bytes.toString()]);
  await wireVaultTokens(services, { log: s.log });
  services.assistantFeature.events.emit("started");
  const afterStart = filesBelow(s.dataDir).map(({ file, bytes }) => [
    file,
    bytes.toString(),
  ]);
  assert.deepEqual(afterStart, before);
  assert.equal(s.agents.refreshes.length, 0);
  assert.deepEqual(s.log.lines, []);
});
