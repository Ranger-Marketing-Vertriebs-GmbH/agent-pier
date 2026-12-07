// test-runner-timeout-ms: 300000
// GitHub through the key vault end to end, the way a session gets it: the environment
// and files GithubCredentials.prepare builds, real git, real gh and real nono, the real
// vault daemon (unprivileged, temporary folders), the real broker from the wiring of a
// server start, and a loopback fake GitHub Enterprise Server (tests/helpers/fake-github.js)
// that the vault's records (`originFor`) and the broker's own direct requests
// (`directRequest`) reach. git and gh never see the user's configuration, login or
// keychain: a temporary HOME, GIT_CONFIG_GLOBAL (a logging credential helper that must
// never run), no system configuration, GH_CONFIG_DIR the session's folder.
//
// The tests share one data directory and run in order: a restart and a token switch
// happen in the middle, and the last test sweeps everything for the token.
import assert from "node:assert/strict";
import { spawn, spawnSync } from "node:child_process";
import { createHash, randomBytes } from "node:crypto";
import fs from "node:fs";
import http from "node:http";
import os from "node:os";
import path from "node:path";
import test, { after, before } from "node:test";
import { wireGithubVault } from "../../server/application/github-vault-wiring.js";
import {
  INSTALLATION_ROOT,
  wrapWithNono,
} from "../../server/features/nono/nono-launch.js";
import { GithubCredentials } from "../../server/features/repositories/github-credentials.js";
import { basicSecret } from "../../server/features/repositories/github-token-vault.js";
import { RepositoryStore } from "../../server/features/repositories/repository-store.js";
import {
  DOWNLOAD_HOST,
  run,
  seedRepository,
  startFakeGithub,
} from "../helpers/fake-github.js";
import { collector, filesBelow } from "../helpers/token-store-seed.js";
import { createVaultDaemonFixture } from "../helpers/vault-daemon-fixture.js";
import { startTokenVault } from "../helpers/vault-token-backend-fixture.js";

const HOST = "https://git.corp.example";
const GH_HOST = "git.corp.example";
const TOKEN = "ghp_e2eFirstTokenAaaa1111";
const NEW_TOKEN = "ghp_e2eSecondTokenBbbb2222";
const SECRETS = [TOKEN, NEW_TOKEN, basicSecret(TOKEN), basicSecret(NEW_TOKEN)];
const basic = (token) => `Basic ${basicSecret(token)}`;
const account = { tool: "codex" };
const sha256 = (bytes) => createHash("sha256").update(bytes).digest("hex");
const repoUrl = (name) => `${HOST}/o/${name}.git`;

// An executable on PATH, or null.
function onPath(name) {
  for (const directory of (process.env.PATH || "").split(path.delimiter).filter(Boolean))
    try {
      const candidate = path.join(directory, name);
      fs.accessSync(candidate, fs.constants.X_OK);
      if (fs.statSync(candidate).isFile()) return candidate;
    } catch {}
  return null;
}
const gitMissing =
  spawnSync("git", ["--version"]).status === 0 ? false : "git is not installed";
const ghPath = onPath("gh");
const ghMissing = gitMissing || (ghPath ? false : "gh is not installed");
const nonoPath = onPath("nono");
const nonoMissing =
  gitMissing ||
  (!nonoPath
    ? "nono is not installed"
    : process.platform !== "darwin"
      ? // --open-port under a blocking profile is verified on macOS only
        // (tests/matrix/nono-adapter-loopback.test.js, facts R1b).
        `nono's --open-port under a blocking profile is unverified on ${process.platform}`
      : false);
// AGENTPIER_REQUIRE_NONO=1 (the full suite's macOS nono step): a missing nono fails the
// nono test instead of skipping it.
const requireNono = process.env.AGENTPIER_REQUIRE_NONO === "1";
for (const [tool, reason] of [
  ["git", gitMissing],
  ["gh", ghMissing],
  ["nono", requireNono ? false : nonoMissing],
])
  if (reason)
    console.log(`# GitHub vault end-to-end tests with ${tool} skipped: ${reason}`);

const vault = createVaultDaemonFixture();
// Cleanups of the shared world, run in reverse once all tests are done.
const cleanups = [];
const world = { after: (fn) => cleanups.push(fn) };
after(async () => {
  for (const fn of cleanups.reverse()) await fn();
  vault.cleanup();
});

// The world every test uses (filled by `before`).
const w = { accessTokens: new Set(), direct: [] };

// The launch environment a session starts from: nothing of the user's git, gh or home.
function baseEnv(home = w.home) {
  const xdg = path.join(home, "xdg");
  return {
    PATH: process.env.PATH,
    HOME: home,
    LANG: "C",
    XDG_CONFIG_HOME: path.join(xdg, "config"),
    XDG_STATE_HOME: path.join(xdg, "state"),
    XDG_CACHE_HOME: path.join(xdg, "cache"),
    XDG_DATA_HOME: path.join(xdg, "data"),
    GIT_CONFIG_GLOBAL: w.gitGlobal,
    GIT_CONFIG_NOSYSTEM: "1",
    GIT_TERMINAL_PROMPT: "0",
    GIT_AUTHOR_NAME: "Session",
    GIT_AUTHOR_EMAIL: "session@example.invalid",
    GIT_COMMITTER_NAME: "Session",
    GIT_COMMITTER_EMAIL: "session@example.invalid",
    GH_NO_UPDATE_NOTIFIER: "1",
    GH_PROMPT_DISABLED: "1",
    GH_SPINNER_DISABLED: "1",
    NO_COLOR: "1",
  };
}

// gh must never fall back to a token of the environment.
const ghBlocked = ["GH_TOKEN", "GITHUB_TOKEN", "GH_HOST", "GH_ENTERPRISE_TOKEN"];
const withoutTokens = (env) =>
  Object.fromEntries(Object.entries(env).filter(([key]) => !ghBlocked.includes(key)));

// The session s1's environment as prepare built it, with `extra` on top.
const sessionEnv = (extra = {}) => withoutTokens({ ...w.session.env, ...extra });

function git(args, cwd, env = sessionEnv()) {
  return run("git", args, { cwd, env });
}

async function gitOk(args, cwd, env) {
  const result = await git(args, cwd, env);
  assert.equal(result.code, 0, `git ${args.join(" ")}: ${result.stderr}`);
  return result.stdout.trim();
}

async function ghOk(args, cwd, env = sessionEnv()) {
  const result = await run(ghPath, args, { cwd, env });
  assert.equal(result.code, 0, `gh ${args.join(" ")}: ${result.stderr}`);
  return result.stdout.trim();
}

// A temporary folder of one test.
function workDir(t, prefix) {
  const dir = fs.mkdtempSync(path.join(w.root, prefix));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  return dir;
}

/**
 * Builds the server's GitHub side over the world's data directory as a start does: a
 * new store and GithubCredentials, their sync, then the vault wiring and its move (which
 * starts the broker on its saved port). A previous broker and store are closed first.
 */
async function boot() {
  await w.broker?.close();
  await w.repositories?.close();
  const repositories = new RepositoryStore({
    dataDir: w.dataDir,
    home: w.home,
    cloneTimeoutMs: 60000,
  });
  const github = new GithubCredentials({
    dataDir: w.dataDir,
    repositories,
    resolveGh: () => ghPath,
    // Only connections whose token is a file use AgentPier's helper; there are none.
    helperLocation: () => ({
      node: process.execPath,
      script: path.join(w.root, "no-helper.mjs"),
      reads: [],
    }),
    log: w.log,
  });
  await github.sync();
  const services = {
    config: { dataDir: w.dataDir },
    sshManagement: { store: { keyBackend: { agentSocket: w.v.agentSocket } } },
    sshVault: { tokenBackend: w.v.backend },
    repositories,
    github,
  };
  // The broker's own requests (signed downloads, anonymous retries) stay on loopback.
  const directRequest = (options, callback) => {
    w.direct.push({
      hostname: options.hostname,
      path: options.path,
      authorization: options.headers?.authorization ?? null,
    });
    return http.request(
      { ...options, protocol: "http:", hostname: "127.0.0.1", port: w.fake.port },
      callback,
    );
  };
  const wired = wireGithubVault(services, {
    log: w.log,
    originFor: () => w.fake.origin,
    brokerSeams: { home: w.ghHome, directRequest },
  });
  const result = await wired.move();
  Object.assign(w, {
    repositories,
    github,
    services,
    broker: services.githubBroker,
    routes: wired.routes,
  });
  return result;
}

before(async () => {
  if (gitMissing) return;
  w.root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "ap-ge2e-")));
  world.after(() => fs.rmSync(w.root, { recursive: true, force: true }));
  for (const name of ["data", "home", "repos", "project"])
    fs.mkdirSync(path.join(w.root, name));
  w.dataDir = path.join(w.root, "data");
  w.home = path.join(w.root, "home");
  w.reposRoot = path.join(w.root, "repos");
  w.project = path.join(w.root, "project");
  // A credential helper that writes down every call: it must never run.
  w.helperLog = path.join(w.root, "helper.log");
  w.gitGlobal = path.join(w.root, "gitconfig");
  fs.writeFileSync(
    w.gitGlobal,
    `[credential]\n\thelper = "!f() { echo \\"$1\\" >> '${w.helperLog}'; cat >> '${w.helperLog}'; }; f"\n`,
  );
  // A short home keeps the gh sockets within 100 bytes (no /tmp fallback).
  w.ghHome = fs.mkdtempSync("/tmp/apgh-");
  world.after(() => fs.rmSync(w.ghHome, { recursive: true, force: true }));
  const owner = path.join(w.reposRoot, "o");
  const sub = await seedRepository(owner, w.home, "sub", { "x.txt": "sub\n" });
  await seedRepository(owner, w.home, "r", { "a.txt": "a\n" });
  await seedRepository(owner, w.home, "pub", { "p.txt": "public\n" });
  await seedRepository(
    owner,
    w.home,
    "super",
    { ".gitmodules": `[submodule "sub"]\n\tpath = sub\n\turl = ${repoUrl("sub")}\n` },
    { gitlinks: { sub } },
  );
  w.fake = await startFakeGithub({
    after: world.after,
    root: w.reposRoot,
    host: GH_HOST,
    accepted: [basic(TOKEN)],
  });
  w.v = await startTokenVault(world, vault);
  w.log = collector();
  // The connection, saved in file mode; the first start moves it into the vault.
  const store = new RepositoryStore({ dataDir: w.dataDir, home: w.home });
  w.id = store.createCredential({
    name: "Corp",
    host: HOST,
    token: TOKEN,
    agentDefault: true,
  }).id;
  await store.close();
  world.after(async () => {
    await w.broker?.close();
    await w.repositories?.close();
  });
  assert.deepEqual(await boot(), { moved: 1, left: 0 });
  assert.deepEqual(Object.keys(readSecret()), ["vaultRefs"]);
  w.session = await w.github.prepare({
    id: "s1",
    account,
    cwd: w.project,
    launch: { env: baseEnv() },
  });
  w.accessTokens.add(w.broker.token("session:s1"));
});

const readSecret = () =>
  JSON.parse(fs.readFileSync(w.repositories.secretFile(w.id), "utf8"));

// GitHub saw only the vault's Basic values (or nothing), never an access token, and no
// credential helper outside AgentPier's ran.
function assertGithubSide() {
  const allowed = new Set([null, basic(TOKEN), basic(NEW_TOKEN)]);
  for (const request of w.fake.requests)
    assert.ok(
      allowed.has(request.authorization),
      `${request.method} ${request.url}: ${request.authorization}`,
    );
  for (const token of w.accessTokens)
    assert.ok(!JSON.stringify(w.fake.requests).includes(token));
  assert.equal(
    fs.existsSync(w.helperLog),
    false,
    `a credential helper ran: ${fs.existsSync(w.helperLog) ? fs.readFileSync(w.helperLog, "utf8") : ""}`,
  );
}

test(
  "a session's environment as prepare built it: clone, commit, push, fetch, shallow clone, submodule",
  { skip: gitMissing },
  async (t) => {
    // The environment routes the host through the broker and holds no GitHub token.
    const env = sessionEnv();
    assert.equal(env.GH_CONFIG_DIR, path.join(w.dataDir, "github-sessions", "s1"));
    for (const secret of SECRETS) assert.ok(!JSON.stringify(env).includes(secret));
    assert.match(JSON.stringify(env), new RegExp(`127\\.0\\.0\\.1:${w.broker.port}`));
    const work = workDir(t, "git-");
    const a = path.join(work, "a");
    const b = path.join(work, "b");
    await gitOk(["clone", "-q", repoUrl("r"), a], work);
    await gitOk(["clone", "-q", repoUrl("r"), b], work);
    assert.equal(fs.readFileSync(path.join(a, "a.txt"), "utf8"), "a\n");
    fs.writeFileSync(path.join(a, "b.txt"), "b\n");
    await gitOk(["add", "b.txt"], a);
    await gitOk(["commit", "-q", "-m", "from the session"], a);
    await gitOk(["push", "-q", "origin", "main"], a);
    const head = await gitOk(["rev-parse", "HEAD"], a);
    assert.equal(await w.fake.revision("o/r"), head);
    await gitOk(["fetch", "-q", "origin"], b);
    assert.equal(await gitOk(["rev-parse", "origin/main"], b), head);
    const shallow = path.join(work, "shallow");
    await gitOk(["clone", "-q", "--depth", "1", repoUrl("r"), shallow], work);
    assert.equal(await gitOk(["rev-parse", "--is-shallow-repository"], shallow), "true");
    assert.equal(await gitOk(["rev-parse", "HEAD"], shallow), head);
    const superRepo = path.join(work, "super");
    await gitOk(
      ["clone", "-q", "--recurse-submodules", repoUrl("super"), superRepo],
      work,
    );
    assert.equal(fs.readFileSync(path.join(superRepo, "sub", "x.txt"), "utf8"), "sub\n");
    // Nothing of the broker or a token was written into the clones.
    for (const repo of [a, b, shallow, superRepo]) {
      const config = fs.readFileSync(path.join(repo, ".git", "config"), "utf8");
      assert.doesNotMatch(config, /proxy|sslCAInfo|helper|127\.0\.0\.1|ghp_/i);
    }
    // Every git request reached GitHub with the vault's Basic value.
    const gitRequests = w.fake.requests.filter((r) => r.url.startsWith("/o/"));
    assert.ok(gitRequests.length >= 10);
    assert.ok(gitRequests.every((r) => r.authorization === basic(TOKEN)));
    assertGithubSide();
  },
);

test(
  "a pack over 64 MiB is cloned and pushed byte for byte",
  { skip: gitMissing, timeout: 300_000 },
  async (t) => {
    const size = 70 * 1024 * 1024;
    const work = workDir(t, "big-");
    const bare = path.join(w.reposRoot, "o", "big.git");
    t.after(() => fs.rmSync(bare, { recursive: true, force: true }));
    const source = randomBytes(size);
    const sourceFile = path.join(work, "source.bin");
    fs.writeFileSync(sourceFile, source);
    await seedRepository(path.join(w.reposRoot, "o"), work, "big", { "big.bin": source });
    const clone = path.join(work, "clone");
    await gitOk(["clone", "-q", repoUrl("big"), clone], work);
    const clonedFile = path.join(clone, "big.bin");
    assert.equal(fs.statSync(clonedFile).size, size);
    assert.equal(
      sha256(fs.readFileSync(clonedFile)),
      sha256(fs.readFileSync(sourceFile)),
    );
    const pushed = randomBytes(size);
    const pushedFile = path.join(clone, "pushed.bin");
    fs.writeFileSync(pushedFile, pushed);
    await gitOk(["add", "pushed.bin"], clone);
    await gitOk(["commit", "-q", "-m", "a big push"], clone);
    await gitOk(["push", "-q", "origin", "main"], clone);
    assert.equal(sha256(await w.fake.blob("o/big", "main:pushed.bin")), sha256(pushed));
    assertGithubSide();
  },
);

test(
  "gh api user, gh api graphql, gh repo clone and gh release download with a redirect to a download host",
  { skip: ghMissing },
  async (t) => {
    const work = workDir(t, "gh-");
    const folder = w.session.env.GH_CONFIG_DIR;
    const config = JSON.parse(fs.readFileSync(path.join(folder, "config.yml"), "utf8"));
    assert.equal(config.http_unix_socket, w.broker.socket("session:s1"));
    const user = JSON.parse(await ghOk(["api", "user", "--hostname", GH_HOST], work));
    assert.equal(user.login, "octo");
    const graphql = JSON.parse(
      await ghOk(
        [
          "api",
          "graphql",
          "--hostname",
          GH_HOST,
          "-f",
          "query=query { viewer { login } }",
        ],
        work,
      ),
    );
    assert.equal(graphql.data.viewer.login, "octo");
    await ghOk(
      ["repo", "clone", `${GH_HOST}/o/r`, path.join(work, "r"), "--", "-q"],
      work,
    );
    assert.equal(fs.readFileSync(path.join(work, "r", "a.txt"), "utf8"), "a\n");
    const directBefore = w.direct.length;
    await ghOk(
      ["release", "download", "v1", "-R", `${GH_HOST}/o/r`, "-D", path.join(work, "dl")],
      work,
    );
    assert.deepEqual(fs.readFileSync(path.join(work, "dl", "tool.bin")), w.fake.asset);
    // The redirect went to the download host from the server itself, without a token.
    const downloads = w.direct.slice(directBefore);
    assert.deepEqual(
      downloads.map((d) => [d.hostname, d.path.split("?")[0], d.authorization]),
      [[DOWNLOAD_HOST, w.fake.downloadPath, null]],
    );
    // The API calls reached GitHub with the vault's Basic value.
    const api = w.fake.requests.filter((r) => r.url.startsWith("/api/"));
    assert.ok(api.length >= 4);
    assert.ok(api.every((r) => r.authorization === basic(TOKEN)));
    assertGithubSide();
  },
);

// A nono profile that grants nothing of its own (tests/matrix/nono-adapter-loopback.test.js).
const restrictive = (block) => ({
  meta: { name: "agentpier-github-e2e" },
  groups: { include: ["system_read_macos", "system_read_linux_core"], exclude: [] },
  workdir: { access: "readwrite" },
  filesystem: { allow: [], read: [], write: [], deny: [] },
  network: { block },
});

/**
 * One sandboxed session: launched through prepare (`sandboxed`), wrapped by nono as the
 * session's launch is, running `script` in a temporary working folder. nono's HOME lies
 * under the repository's .cache: nono refuses a state root below /private or /tmp, which
 * its system read group covers.
 */
async function inNono(t, id, block, script) {
  const scratch = path.join(INSTALLATION_ROOT, ".cache");
  fs.mkdirSync(scratch, { recursive: true });
  const box = fs.mkdtempSync(path.join(scratch, "ap-ge2e-nono-"));
  t.after(() => fs.rmSync(box, { recursive: true, force: true }));
  const home = path.join(box, "home");
  const cwd = path.join(box, "work");
  for (const dir of [home, cwd]) fs.mkdirSync(dir);
  const profile = path.join(box, "profile.json");
  fs.writeFileSync(profile, JSON.stringify(restrictive(block)));
  const env = baseEnv(home);
  const prepared = await w.github.prepare({
    id,
    account,
    cwd,
    sandboxed: true,
    launch: {
      command: "/bin/sh",
      args: ["-c", script],
      env,
      // The CLI's own needs: its tools and the XDG folders it writes.
      sandboxGrants: [
        ...(ghPath ? [{ access: "read", path: ghPath }] : []),
        { access: "allow", path: path.join(home, "xdg") },
      ],
    },
  });
  fs.mkdirSync(path.join(home, "xdg"));
  t.after(() => w.github.discard(id));
  w.accessTokens.add(w.broker.token(`session:${id}`));
  assert.deepEqual(prepared.openPorts, [w.broker.port]);
  assert.ok(
    prepared.sandboxGrants.some(
      (g) => g.access === "socket" && g.path === w.broker.socket(`session:${id}`),
    ),
  );
  const wrapped = wrapWithNono({
    launch: prepared,
    executable: nonoPath,
    profile,
    cwd,
  });
  assert.ok(wrapped.args.includes("--open-port"));
  assert.ok(wrapped.args.includes("--allow-unix-socket"));
  const child = spawn(wrapped.command, ["wrap", "-s", ...wrapped.args.slice(1)], {
    cwd,
    env: withoutTokens({ ...wrapped.env, NONO_THEME: "minimal" }),
    stdio: ["ignore", "pipe", "pipe"],
  });
  let output = "";
  child.stdout.on("data", (chunk) => (output += chunk));
  child.stderr.on("data", (chunk) => (output += chunk));
  const timer = setTimeout(() => child.kill("SIGKILL"), 120_000);
  t.after(() => clearTimeout(timer));
  const code = await new Promise((resolve) => child.on("close", resolve));
  return { code, output, cwd };
}

test(
  "the same git and gh calls under nono with the session's grants, with and without a profile that blocks the network",
  { skip: requireNono ? false : nonoMissing, timeout: 240_000 },
  async (t) => {
    assert.equal(nonoMissing, false, `AGENTPIER_REQUIRE_NONO is set: ${nonoMissing}`);
    // A loopback port the session was not given: the fake GitHub itself.
    const other = `http://127.0.0.1:${w.fake.port}/o/pub.git/info/refs`;
    const script = [
      `git clone -q ${repoUrl("r")} r; echo "GIT:$?"`,
      `cat r/a.txt`,
      ...(ghMissing
        ? []
        : [`gh api user --hostname ${GH_HOST} --jq .login; echo "GH:$?"`]),
      `curl -s -m 5 -o /dev/null ${other}; echo "DIRECT:$?"`,
    ].join("\n");
    for (const [id, block] of [
      ["n1", false],
      ["n2", true],
    ]) {
      const { code, output, cwd } = await inNono(t, id, block, script);
      assert.equal(code, 0, output);
      assert.match(output, /^GIT:0$/m, output);
      assert.equal(fs.readFileSync(path.join(cwd, "r", "a.txt"), "utf8"), "a\n");
      if (!ghMissing) assert.match(output, /^octo\nGH:0$/m, output);
      // The broker is all a blocking profile lets through.
      if (block) assert.match(output, /^DIRECT:[1-9]\d*$/m, output);
      else assert.match(output, /^DIRECT:0$/m, output);
    }
    assertGithubSide();
  },
);

test(
  "a restart of the server between two git calls of the same session changes nothing for it",
  { skip: gitMissing },
  async (t) => {
    const work = workDir(t, "restart-");
    const env = sessionEnv();
    const port = w.broker.port;
    const ca = fs.readFileSync(w.broker.caFile, "utf8");
    const token = w.broker.token("session:s1");
    await gitOk(["clone", "-q", repoUrl("r"), path.join(work, "before")], work, env);
    const restarted = async (label) => {
      assert.deepEqual(await boot(), { moved: 0, left: 0 }, label);
      assert.equal(w.broker.port, port, label);
      assert.equal(fs.readFileSync(w.broker.caFile, "utf8"), ca, label);
      assert.equal(w.broker.token("session:s1"), token, label);
      await gitOk(["clone", "-q", repoUrl("r"), path.join(work, label)], work, env);
      assert.equal(fs.readFileSync(path.join(work, label, "a.txt"), "utf8"), "a\n");
      if (!ghMissing)
        assert.equal(
          await ghOk(["api", "user", "--hostname", GH_HOST, "--jq", ".login"], work, env),
          "octo",
        );
    };
    // The vault daemon keeps running.
    await restarted("server");
    // The vault daemon restarts as well.
    await w.broker.close();
    await w.v.restart();
    await restarted("server-and-vault");
    assertGithubSide();
  },
);

test(
  "a rejected token: a public repository still clones, a private one fails as GitHub answers it, and a new token ends it",
  { skip: gitMissing },
  async (t) => {
    const work = workDir(t, "rejected-");
    // GitHub no longer takes the token.
    w.fake.accepted = new Set([basic(NEW_TOKEN)]);
    await gitOk(["clone", "-q", repoUrl("pub"), path.join(work, "pub")], work);
    assert.equal(fs.readFileSync(path.join(work, "pub", "p.txt"), "utf8"), "public\n");
    assert.equal(w.routes.rejected(w.id), true);
    const refused = await git(["clone", "-q", repoUrl("r"), path.join(work, "r")], work);
    assert.notEqual(refused.code, 0);
    assert.match(refused.stderr, /told us to quit/);
    assert.doesNotMatch(refused.stderr, /Username for/);
    assert.equal(fs.existsSync(path.join(work, "r")), false);
    // The owner saves a new token; the session is not touched.
    await w.services.githubTokens.update(w.id, { name: "Corp", token: NEW_TOKEN });
    assert.equal(w.routes.rejected(w.id), false);
    const before = w.fake.requests.length;
    await gitOk(["clone", "-q", repoUrl("r"), path.join(work, "r")], work);
    assert.equal(fs.readFileSync(path.join(work, "r", "a.txt"), "utf8"), "a\n");
    const after = w.fake.requests.slice(before);
    assert.ok(after.length > 0);
    assert.ok(after.every((r) => r.authorization === basic(NEW_TOKEN)));
    assertGithubSide();
  },
);

test(
  "after everything, no file under the data directory, the session's HOME and XDG folders or a clone, no log line and no git or gh trace holds the token or its Basic value",
  { skip: gitMissing },
  async (t) => {
    const work = workDir(t, "trace-");
    const gitTrace = await git(
      ["clone", "-q", repoUrl("r"), path.join(work, "r")],
      work,
      sessionEnv({
        GIT_TRACE: "1",
        GIT_TRACE_CURL: "1",
        GIT_CURL_VERBOSE: "1",
        GIT_TRACE_PACKET: "1",
        GIT_TRACE_REDACT: "0",
      }),
    );
    assert.equal(gitTrace.code, 0, gitTrace.stderr);
    // The trace is real: it shows the proxy exchange and its headers.
    assert.match(gitTrace.stderr, /CONNECT git\.corp\.example:443/);
    assert.match(gitTrace.stderr, /Proxy-Authorization: Basic /);
    const traces = [`${gitTrace.stdout}${gitTrace.stderr}`];
    if (!ghMissing) {
      const ghTrace = await run(ghPath, ["api", "user", "--hostname", GH_HOST], {
        cwd: work,
        env: sessionEnv({ GH_DEBUG: "api" }),
      });
      assert.equal(ghTrace.code, 0, ghTrace.stderr);
      assert.match(ghTrace.stderr, /GET .*\/api\/v3\/user/);
      assert.match(ghTrace.stderr, /Authorization: token /);
      traces.push(`${ghTrace.stdout}${ghTrace.stderr}`);
      await ghOk(
        ["repo", "clone", `${GH_HOST}/o/r`, path.join(work, "gh-r"), "--", "-q"],
        work,
      );
    }
    // The data directory, the session's HOME with its XDG folders (where git and gh
    // keep state and caches), and the clones.
    const swept = [w.dataDir, w.home, work];
    const files = swept.flatMap((dir) =>
      filesBelow(dir).map((entry) => ({ dir, ...entry })),
    );
    assert.ok(files.some(({ file }) => file === path.join(work, "r", ".git", "config")));
    if (!ghMissing) {
      assert.ok(
        files.some(({ file }) => file === path.join(work, "gh-r", ".git", "config")),
      );
    }
    const leaks = [];
    for (const { dir, file, bytes } of files)
      for (const secret of SECRETS)
        if (bytes.includes(secret))
          leaks.push(`${path.relative(w.root, dir)}: ${path.relative(dir, file)}`);
    assert.deepEqual(leaks, []);
    // The access tokens, and the proxy credential git sends with them.
    const access = [...w.accessTokens].flatMap((token) => [
      token,
      Buffer.from(`x:${token}`).toString("base64"),
    ]);
    const lines = [...w.log.lines, ...w.v.log().split("\n")];
    for (const line of lines)
      for (const value of [...SECRETS, ...access])
        assert.ok(!line.includes(value), `a log line holds a secret: ${line}`);
    for (const trace of traces)
      for (const secret of SECRETS) assert.ok(!trace.includes(secret));
    assertGithubSide();
  },
);
