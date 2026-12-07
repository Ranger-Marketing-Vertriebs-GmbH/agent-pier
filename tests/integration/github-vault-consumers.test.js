// The server's own GitHub calls with a connection whose token is in the key vault: the
// token check and its monitor, repository discovery, the ticket source and the PR forge
// go through the vault's fetch (the vault adds the Basic value), and the server-side
// clone goes through the GitHub broker's git door. Against the real vault daemon
// (unprivileged, temporary folders), the real broker and a loopback fake GitHub that
// `originFor` maps every logical origin to and that serves `git http-backend`; in file
// mode the same calls send the token as before.
import assert from "node:assert/strict";
import { execFile, spawn, spawnSync } from "node:child_process";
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
    const cgi = spawn("git", ["http-backend"], {
      env: {
        PATH: process.env.PATH,
        GIT_PROJECT_ROOT: root,
        GIT_HTTP_EXPORT_ALL: "1",
        GIT_CONFIG_GLOBAL: "/dev/null",
        GIT_CONFIG_NOSYSTEM: "1",
        REQUEST_METHOD: req.method,
        PATH_INFO: url.pathname,
        QUERY_STRING: url.search.slice(1),
        CONTENT_TYPE: req.headers["content-type"] ?? "",
        REMOTE_ADDR: "127.0.0.1",
        REMOTE_USER: "octo",
        ...(req.headers["content-length"]
          ? { CONTENT_LENGTH: req.headers["content-length"] }
          : {}),
        ...(req.headers["content-encoding"]
          ? { HTTP_CONTENT_ENCODING: req.headers["content-encoding"] }
          : {}),
        ...(req.headers["git-protocol"]
          ? { GIT_PROTOCOL: req.headers["git-protocol"] }
          : {}),
      },
    });
    res.once("close", () => cgi.kill());
    req.pipe(cgi.stdin);
    cgi.stdin.on("error", () => {});
    cgi.stderr.resume();
    let head = Buffer.alloc(0);
    let sent = false;
    cgi.stdout.on("data", (chunk) => {
      if (sent) return void res.write(chunk);
      head = Buffer.concat([head, chunk]);
      let end = head.indexOf("\r\n\r\n");
      let gap = 4;
      if (end < 0) [end, gap] = [head.indexOf("\n\n"), 2];
      if (end < 0) return;
      let status = 200;
      const headers = {};
      for (const line of head.subarray(0, end).toString().split(/\r?\n/)) {
        const colon = line.indexOf(":");
        const key = line.slice(0, colon);
        const value = line.slice(colon + 1).trim();
        if (key.toLowerCase() === "status") status = Number.parseInt(value, 10);
        else headers[key] = value;
      }
      res.writeHead(status, headers);
      sent = true;
      res.write(head.subarray(end + gap));
    });
    cgi.on("close", () => {
      if (!sent) res.writeHead(500);
      res.end();
    });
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
