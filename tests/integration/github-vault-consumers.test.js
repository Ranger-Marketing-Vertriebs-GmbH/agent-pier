// The server's own GitHub calls with a connection whose token is in the key vault: the
// token check and its monitor, repository discovery, the ticket source and the PR forge
// go through the vault's fetch (the vault adds the Basic value), and the server-side
// clone goes through the GitHub broker's git door. Against the real vault daemon
// (unprivileged, temporary folders), the real broker and a loopback fake GitHub that
// `originFor` maps every logical origin to and that serves `git http-backend`; in file
// mode the same calls send the token as before.
import assert from "node:assert/strict";
import { execFile, spawnSync } from "node:child_process";
import fs from "node:fs";
import http from "node:http";
import path from "node:path";
import test, { after } from "node:test";
import { wireGithubVault } from "../../server/application/github-vault-wiring.js";
import { basicSecret } from "../../server/features/repositories/github-token-vault.js";
import { GithubTokenMonitor } from "../../server/features/repositories/github-token-monitor.js";
import { RepositoryStore } from "../../server/features/repositories/repository-store.js";
import {
  findPullRequest,
  defaultBranch,
} from "../../server/features/tickets/pr-forge.js";
import { githubSource } from "../../server/features/tickets/sources/github.js";
import { TicketService } from "../../server/features/tickets/ticket-service.js";
import { serverMessages } from "../../server/lib/i18n/de.js";
import { httpBackend } from "../helpers/fake-github.js";
import { createVaultDaemonFixture } from "../helpers/vault-daemon-fixture.js";
import { startTokenVault } from "../helpers/vault-token-backend-fixture.js";
import { collector, dataFolder, filesBelow } from "../helpers/token-store-seed.js";

const vault = createVaultDaemonFixture();
after(vault.cleanup);

const HOST = "https://git.corp.example";
const TOKEN = "ghp_consumer";
const NEW_TOKEN = "ghp_rotated";
const gitMissing =
  spawnSync("git", ["--version"]).status === 0 ? false : "git is not installed";

const gitEnv = (home) => ({
  PATH: process.env.PATH,
  HOME: home,
  GIT_CONFIG_GLOBAL: "/dev/null",
  GIT_CONFIG_NOSYSTEM: "1",
  GIT_TERMINAL_PROMPT: "0",
  GIT_AUTHOR_NAME: "Test",
  GIT_AUTHOR_EMAIL: "test@example.invalid",
  GIT_COMMITTER_NAME: "Test",
  GIT_COMMITTER_EMAIL: "test@example.invalid",
});

function git(args, { cwd, env }) {
  return new Promise((resolve, reject) =>
    execFile("git", args, { cwd, env }, (error, stdout, stderr) =>
      error ? reject(new Error(`git ${args.join(" ")}: ${stderr}`)) : resolve(stdout),
    ),
  );
}

// One bare repository <root>/o/r.git with one commit.
async function seedRepository(root, home) {
  const env = gitEnv(home);
  const bare = path.join(root, "o", "r.git");
  fs.mkdirSync(path.dirname(bare), { recursive: true });
  await git(["init", "-q", "--bare", "-b", "main", bare], { env });
  const work = fs.mkdtempSync(path.join(home, "seed-"));
  await git(["init", "-q", "-b", "main", work], { env });
  fs.writeFileSync(path.join(work, "a.txt"), "a\n");
  await git(["add", "."], { cwd: work, env });
  await git(["commit", "-q", "-m", "seed"], { cwd: work, env });
  await git(["push", "-q", bare, "main"], { cwd: work, env });
}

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

const json = (res, status, body, headers = {}) => {
  res.writeHead(status, { "content-type": "application/json", ...headers });
  res.end(JSON.stringify(body));
};

// A fake GitHub Enterprise Server: the REST API under /api/v3 (the token check, the
// repository list, issues, pulls and the repository), and git smart HTTP for o/r.
// `accepted` lists the Authorization values it takes; `reject` refuses every request.
async function fakeGithub(t, root, accepted) {
  const fake = { authorizations: [], accepted, reject: false };
  const server = http.createServer((req, res) => {
    req.on("error", () => {});
    const authorization = req.headers.authorization ?? null;
    fake.authorizations.push(authorization);
    const url = new URL(req.url, "http://fake");
    if (fake.reject || !fake.accepted.includes(authorization)) {
      req.resume();
      res.writeHead(401, { "www-authenticate": 'Basic realm="GitHub"' });
      return res.end("Bad credentials\n");
    }
    const api = url.pathname.startsWith("/api/v3/") ? url.pathname.slice(7) : null;
    if (api === "/user")
      return json(res, 200, { login: "octo" }, { "x-oauth-scopes": "repo" });
    if (api === "/user/repos")
      return json(res, 200, [
        { id: 1, name: "r", owner: { login: "o", type: "User" }, private: true },
      ]);
    if (api === "/repos/o/r")
      return json(res, 200, { default_branch: "main", permissions: { pull: true } });
    if (api === "/repos/o/r/issues")
      return json(res, 200, [
        {
          number: 7,
          title: "Seven",
          body: "",
          html_url: `${HOST}/o/r/issues/7`,
          labels: [],
          state: "open",
          updated_at: "2026-12-01T00:00:00Z",
        },
      ]);
    if (api === "/repos/o/r/pulls")
      return json(res, 200, [
        {
          number: 8,
          html_url: `${HOST}/o/r/pull/8`,
          head: { ref: "feat/x", repo: { full_name: "o/r" } },
          user: { login: "octo", type: "User" },
          created_at: "2026-12-01T00:00:00Z",
        },
      ]);
    if (api !== null) return json(res, 404, { message: "Not Found" });
    return httpBackend(root, req, res, url, "octo");
  });
  t.after(await listen(server));
  fake.port = server.address().port;
  fake.origin = `http://127.0.0.1:${fake.port}`;
  return fake;
}

// A ticket service whose project folder `projectPath` has o/r on HOST as its remote and
// selects the connection `id`.
function ticketService(repositories, id, projectPath, fetchImpl) {
  return new TicketService({
    repositories,
    github: { selections: () => [{ host: new URL(HOST).hostname, credentialId: id }] },
    gitRemotes: { read: async () => `${HOST}/o/r.git` },
    fetchImpl,
  });
}

/**
 * A connection to HOST whose token moved into the real vault, with the broker started.
 * In file mode (`mode: "file"`) the token stays a file and the store's fetch sends the
 * fake GitHub's requests to it.
 */
async function start(t, { mode = "vault" } = {}) {
  const dataDir = dataFolder(t, "ap-gvc-");
  const home = path.join(dataDir, "home");
  fs.mkdirSync(home);
  const reposRoot = path.join(dataDir, "repos");
  if (!gitMissing) await seedRepository(reposRoot, home);
  const accepted =
    mode === "vault"
      ? [`Basic ${basicSecret(TOKEN)}`, `Basic ${basicSecret(NEW_TOKEN)}`]
      : [`Bearer ${TOKEN}`];
  const fake = await fakeGithub(t, reposRoot, accepted);
  // File mode: requests to HOST reach the fake GitHub.
  const fileFetch = (input, init) => {
    const url = new URL(input?.url ?? String(input));
    return fetch(`${fake.origin}${url.pathname}${url.search}`, init);
  };
  const repositories = new RepositoryStore({
    dataDir,
    home,
    cloneTimeoutMs: 60000,
    fetchImpl: fileFetch,
  });
  t.after(() => repositories.close());
  const id = repositories.createCredential({ name: "Corp", host: HOST, token: TOKEN }).id;
  const log = collector();
  const s = { dataDir, home, fake, repositories, id, log, fileFetch };
  if (mode !== "vault") return s;
  const v = await startTokenVault(t, vault);
  const services = {
    config: { dataDir },
    sshManagement: { store: { keyBackend: { agentSocket: v.agentSocket } } },
    sshVault: { tokenBackend: v.backend },
    repositories,
  };
  const brokerHome = fs.mkdtempSync("/tmp/apgh-");
  t.after(() => fs.rmSync(brokerHome, { recursive: true, force: true }));
  // The git door's anonymous requests (a rejected mark) reach the fake GitHub too.
  const directRequest = (options, callback) =>
    http.request(
      { ...options, protocol: "http:", hostname: "127.0.0.1", port: fake.port },
      callback,
    );
  const wired = wireGithubVault(services, {
    log,
    originFor: () => fake.origin,
    brokerSeams: { home: brokerHome, directRequest },
  });
  t.after(() => services.githubBroker?.close());
  assert.deepEqual(await wired.move(), { moved: 1, left: 0 });
  assert.deepEqual(Object.keys(readSecret(repositories, id)), ["vaultRefs"]);
  fake.authorizations.length = 0;
  return { ...s, v, services, broker: services.githubBroker, routes: wired.routes };
}

const readSecret = (repositories, id) =>
  JSON.parse(fs.readFileSync(repositories.secretFile(id), "utf8"));

// No token, Basic value or broker access token in any file or log line.
function assertNoSecrets(s, extra = []) {
  const values = [TOKEN, NEW_TOKEN, basicSecret(TOKEN), basicSecret(NEW_TOKEN), ...extra];
  for (const { file, bytes } of filesBelow(s.dataDir)) {
    if (file.includes(`${path.sep}repos${path.sep}`)) continue;
    for (const value of values) assert.ok(!bytes.includes(value), file);
  }
  for (const line of s.log.lines)
    for (const value of values) assert.ok(!line.includes(value), line);
}

test("check, monitor run and discovery reach GitHub with the Basic value and no Bearer header", async (t) => {
  const s = await start(t);
  const checked = await s.repositories.checkCredential(s.id);
  assert.equal(checked.tokenCheck.state, "valid");
  assert.equal(checked.tokenCheck.tokenType, "classic"); // from the saved type
  assert.deepEqual(checked.tokenCheck.scopes, ["repo"]); // from the response header
  // The daily monitor's run checks through the same path.
  const notified = [];
  const monitor = new GithubTokenMonitor({
    repositories: s.repositories,
    notifications: { notify: (item) => notified.push(item) },
    maxAgeMs: 0,
  });
  t.after(() => monitor.close());
  const before = s.fake.authorizations.length;
  await monitor.run();
  assert.ok(s.fake.authorizations.length > before);
  assert.equal(s.repositories.credential(s.id).tokenCheck.state, "valid");
  assert.deepEqual(notified, []);
  const found = await s.repositories.discover({ credentialId: s.id });
  assert.deepEqual(
    found.repositories.map((item) => item.fullName),
    ["o/r"],
  );
  assert.ok(s.fake.authorizations.length >= 2);
  assert.ok(
    s.fake.authorizations.every((value) => value === `Basic ${basicSecret(TOKEN)}`),
  );
  assertNoSecrets(s);
});

test("a successful check clears the rejected mark, a failed one keeps it", async (t) => {
  const s = await start(t);
  s.routes.markRejected(s.id);
  await s.repositories.checkCredential(s.id);
  assert.equal(s.routes.rejected(s.id), false);
  s.routes.markRejected(s.id);
  s.fake.reject = true;
  const failed = await s.repositories.checkCredential(s.id);
  assert.equal(failed.tokenCheck.state, "invalid");
  assert.equal(s.routes.rejected(s.id), true);
  // Saving a new token clears it as well.
  s.fake.reject = false;
  await s.services.githubTokens.update(s.id, { name: "Corp", token: NEW_TOKEN });
  assert.equal(s.routes.rejected(s.id), false);
  assertNoSecrets(s);
});

test("the ticket source and the PR forge work with token null", async (t) => {
  const s = await start(t);
  const project = fs.mkdtempSync(path.join(s.dataDir, "project-"));
  const unused = () => {
    throw new Error("the ticket service's own fetch is for file mode");
  };
  const access = await ticketService(s.repositories, s.id, project, unused).githubAccess(
    project,
  );
  assert.equal(access.token, null);
  assert.equal(access.apiBase, `${HOST}/api/v3`);
  const { tickets } = await githubSource.list(access, {});
  assert.deepEqual(
    tickets.map((ticket) => ticket.key),
    ["o/r#7"],
  );
  assert.deepEqual(await findPullRequest(access, { branch: "feat/x" }), {
    number: 8,
    url: `${HOST}/o/r/pull/8`,
    headRef: "feat/x",
  });
  assert.equal(await defaultBranch(access), "main");
  assert.ok(s.fake.authorizations.length >= 3);
  assert.ok(
    s.fake.authorizations.every((value) => value === `Basic ${basicSecret(TOKEN)}`),
  );
  assertNoSecrets(s);
});

test(
  "the server-side clone runs through the git door and writes no credential.json",
  { skip: gitMissing },
  async (t) => {
    const s = await start(t);
    const parentDirectory = fs.mkdtempSync(path.join(s.home, "clones-"));
    const issued = [];
    const issue = s.broker.issue.bind(s.broker);
    s.broker.issue = async (holder, grants) => {
      const result = await issue(holder, grants);
      issued.push({ holder, grants, token: result.token });
      return result;
    };
    const [first, second] = await Promise.all([
      s.repositories.clone({
        credentialId: s.id,
        url: `${HOST}/o/r.git`,
        parentDirectory,
        folderName: "r",
      }),
      s.repositories.clone({
        credentialId: s.id,
        url: `${HOST}/o/r.git`,
        parentDirectory,
        folderName: "r2",
      }),
    ]);
    assert.equal(first.credentialId, s.id);
    assert.equal(second.credentialId, s.id);
    for (const name of ["r", "r2"]) {
      const repo = path.join(parentDirectory, name);
      assert.equal(fs.existsSync(path.join(repo, ".git")), true);
      assert.equal(fs.readFileSync(path.join(repo, "a.txt"), "utf8"), "a\n");
      // No proxy, CA, helper or token persisted in the clone's config.
      const config = fs.readFileSync(path.join(repo, ".git", "config"), "utf8");
      assert.doesNotMatch(config, /proxy|sslCAInfo|helper|127\.0\.0\.1/i);
    }
    // Each clone had its own holder, granted this connection only.
    assert.equal(issued.length, 2);
    assert.notEqual(issued[0].holder, issued[1].holder);
    for (const entry of issued) {
      assert.match(entry.holder, new RegExp(`^server:${s.id}:`));
      assert.deepEqual(entry.grants, {
        hosts: { "git.corp.example": s.id },
        sandboxed: false,
      });
    }
    // Both holders went with their clones.
    const access = JSON.parse(
      fs.readFileSync(path.join(s.dataDir, "github-broker", "access.json"), "utf8"),
    );
    assert.deepEqual(
      Object.keys(access.holders).filter((holder) => holder.startsWith("server:")),
      [],
    );
    // GitHub saw the vault's Basic value only, and the scratch folders are gone.
    assert.ok(s.fake.authorizations.length > 0);
    assert.ok(
      s.fake.authorizations.every((value) => value === `Basic ${basicSecret(TOKEN)}`),
    );
    assert.deepEqual(
      fs.readdirSync(s.dataDir).filter((name) => name.startsWith(".clone-")),
      [],
    );
    assertNoSecrets(
      s,
      issued.map((entry) => entry.token),
    );
  },
);

test(
  "a clone the vault refuses reports an authentication failure without the access token",
  { skip: gitMissing },
  async (t) => {
    const s = await start(t);
    s.fake.reject = true;
    const parentDirectory = fs.mkdtempSync(path.join(s.home, "clones-"));
    let token = null;
    const issue = s.broker.issue.bind(s.broker);
    s.broker.issue = async (holder, grants) => {
      const result = await issue(holder, grants);
      token = result.token;
      return result;
    };
    const error = await s.repositories
      .clone({
        credentialId: s.id,
        url: `${HOST}/o/r.git`,
        parentDirectory,
        folderName: "r",
      })
      .then(
        () => null,
        (failure) => failure,
      );
    assert.equal(error?.message, serverMessages.repositories.cloneAuthenticationFailed);
    assert.ok(token);
    assert.ok(!JSON.stringify({ message: error.message, ...error }).includes(token));
    assert.equal(fs.existsSync(path.join(parentDirectory, "r")), false);
    assertNoSecrets(s, [token]);
  },
);

test("a clone while the broker is not running says the key vault's GitHub access is not available", async (t) => {
  const s = await start(t);
  await s.broker.close();
  assert.equal(s.repositories.broker.port, null);
  const parentDirectory = fs.mkdtempSync(path.join(s.home, "clones-"));
  await assert.rejects(
    s.repositories.clone({
      credentialId: s.id,
      url: `${HOST}/o/r.git`,
      parentDirectory,
      folderName: "r",
    }),
    { message: serverMessages.repositories.vaultGithubUnavailable, status: 503 },
  );
  assert.equal(fs.existsSync(path.join(parentDirectory, "r")), false);
  assert.deepEqual(s.fake.authorizations, []);
});

test("in file mode all four use the token as before", async (t) => {
  const s = await start(t, { mode: "file" });
  assert.equal(s.repositories.broker, null);
  const checked = await s.repositories.checkCredential(s.id);
  assert.equal(checked.tokenCheck.state, "valid");
  await s.repositories.discover({ credentialId: s.id });
  const project = fs.mkdtempSync(path.join(s.dataDir, "project-"));
  const access = await ticketService(
    s.repositories,
    s.id,
    project,
    s.fileFetch,
  ).githubAccess(project);
  assert.equal(access.token, TOKEN);
  assert.equal(access.fetchImpl, s.fileFetch);
  await githubSource.list(access, {});
  await findPullRequest(access, { branch: "feat/x" });
  assert.ok(s.fake.authorizations.length >= 4);
  assert.ok(s.fake.authorizations.every((value) => value === `Bearer ${TOKEN}`));
});

// One plain HTTP request as gh sends it over a gh socket (`socketPath`) or as the MCP
// server sends it to the broker's listener (`port`); `{ status, body }`.
function brokerRequest({ socketPath, port, host, path: target, authorization }) {
  return new Promise((resolve, reject) => {
    const req = http.request(
      {
        ...(socketPath ? { socketPath } : { host: "127.0.0.1", port }),
        path: target,
        headers: { host: host ?? `127.0.0.1:${port}`, authorization },
        agent: false,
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

const GH = new URL(HOST).hostname;
const HOST2 = "https://git2.corp.example";

// A session holder granted both connections, and the MCP holder of the first; requests
// through the gh door (the API of either host) and the MCP door.
async function liveAccess(s, id2) {
  const session = await s.broker.issue("session:live", {
    hosts: { [GH]: s.id, [new URL(HOST2).hostname]: id2 },
    sandboxed: false,
  });
  const mcp = s.broker.issueToken(`mcp:${s.id}:write`, {
    hosts: { [GH]: s.id },
    sandboxed: false,
  });
  const gh = (host = GH) =>
    brokerRequest({
      socketPath: session.socket,
      host,
      path: "/api/v3/user",
      authorization: `token ${session.token}`,
    });
  const viaMcp = () =>
    brokerRequest({
      port: s.broker.port,
      path: "/api/v3/user",
      authorization: `Bearer ${mcp}`,
    });
  return { session, mcp, gh, viaMcp };
}

test("restored onto a vault without the records: each connection shows missing, the doors refuse, saving the token again repairs it", async (t) => {
  const s = await start(t);
  const second = await s.services.githubTokens.create({
    name: "Corp 2",
    host: HOST2,
    token: TOKEN,
  });
  const live = await liveAccess(s, second.id);
  assert.equal((await live.gh()).status, 200);
  assert.equal((await live.gh(new URL(HOST2).hostname)).status, 200);
  assert.equal((await live.viaMcp()).status, 200);
  // The vault comes back without any record, as after a restore onto another vault.
  const refs = [s.id, second.id].flatMap((id) =>
    Object.values(readSecret(s.repositories, id).vaultRefs),
  );
  assert.equal(refs.length, 4);
  await s.v.stop();
  for (const ref of refs) fs.rmSync(s.v.tokenFile(ref));
  await s.v.restart();
  await s.v.backend.list();
  s.fake.authorizations.length = 0;
  const storage = () =>
    s.repositories
      .listCredentials()
      .map((item) => [item.name, s.services.githubTokens.view(item).tokenStorage]);
  assert.deepEqual(storage(), [
    ["Corp", "missing"],
    ["Corp 2", "missing"],
  ]);
  // Nothing is sent without the token: the doors answer the vault's refusal.
  const refused = "The key vault holds no token for this GitHub connection.\n";
  for (const answer of [
    await live.gh(),
    await live.gh(new URL(HOST2).hostname),
    await live.viaMcp(),
  ])
    assert.deepEqual(answer, { status: 401, body: refused });
  assert.equal(s.fake.authorizations.length, 0);
  // Saving the token again repairs each connection; the running session goes on.
  await s.services.githubTokens.update(s.id, { name: "Corp", token: TOKEN });
  assert.deepEqual(storage(), [
    ["Corp", "vault"],
    ["Corp 2", "missing"],
  ]);
  assert.equal((await live.gh()).status, 200);
  assert.equal((await live.viaMcp()).status, 200);
  assert.equal((await live.gh(new URL(HOST2).hostname)).status, 401);
  await s.services.githubTokens.update(second.id, { name: "Corp 2", token: TOKEN });
  assert.equal((await live.gh(new URL(HOST2).hostname)).status, 200);
  assertNoSecrets(s);
  for (const line of s.log.lines)
    for (const access of [live.session.token, live.mcp])
      assert.ok(!line.includes(access));
});

test("the vault going down and coming back while a session's access is live: 502 while down, then it works without a reload", async (t) => {
  const s = await start(t);
  const live = await liveAccess(s, s.id);
  assert.equal((await live.gh()).status, 200);
  await s.v.stop();
  const down = { status: 502, body: "The key vault is not reachable.\n" };
  assert.deepEqual(await live.gh(), down);
  assert.deepEqual(await live.viaMcp(), down);
  await s.v.restart();
  const again = await live.gh();
  assert.equal(again.status, 200);
  assert.match(again.body, /octo/);
  assert.equal((await live.viaMcp()).status, 200);
  assert.ok(s.log.lines.some((line) => /did not answer a gh request/.test(line)));
  assertNoSecrets(s);
  for (const line of s.log.lines)
    for (const access of [live.session.token, live.mcp])
      assert.ok(!line.includes(access));
});

test("sessions and agents of a deleted connection: their grants route nothing and the broker goes on", async (t) => {
  const s = await start(t);
  const second = await s.services.githubTokens.create({
    name: "Corp 2",
    host: HOST2,
    token: TOKEN,
  });
  const live = await liveAccess(s, second.id);
  const agent = await s.broker.issue("agent:a1", {
    hosts: { [GH]: s.id },
    sandboxed: false,
  });
  await s.services.githubTokens.remove(s.id);
  assert.equal(fs.existsSync(s.repositories.secretFile(s.id)), false);
  const before = s.fake.authorizations.length;
  const unusable = { status: 502, body: "This GitHub connection cannot be used.\n" };
  assert.deepEqual(await live.gh(), unusable);
  assert.deepEqual(
    await brokerRequest({
      socketPath: agent.socket,
      host: GH,
      path: "/api/v3/user",
      authorization: `token ${agent.token}`,
    }),
    unusable,
  );
  assert.deepEqual(await live.viaMcp(), unusable);
  for (const access of [live.session.token, agent.token])
    assert.equal(s.routes.route(access, GH), null);
  assert.equal(s.fake.authorizations.length, before);
  // The session's other connection still works.
  assert.equal((await live.gh(new URL(HOST2).hostname)).status, 200);
});
