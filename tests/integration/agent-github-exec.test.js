import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { randomUUID } from "node:crypto";
import { execFileSync, spawn } from "node:child_process";
import { once } from "node:events";
import { execFixture } from "../helpers/assistant-exec-fixture.js";
import { eventually, hermesFakeRuntime } from "../helpers/hermes-fake-runtime.js";
import { contractAgent } from "../helpers/hermes-native.js";
import { execShellScript } from "../../server/features/assistants/exec-shell.js";
import { githubShellVariables } from "../../server/features/assistants/agent-github-shell.js";
import { loadBrokerCa } from "../../server/features/github-broker/broker-ca.js";
import { createHermesRuntime } from "../../server/features/assistants/runtimes/hermes/hermes-runtime.js";
import { AccessTokens } from "../../server/features/github-broker/access-tokens.js";
import { BrokerRoutes } from "../../server/features/github-broker/broker-routes.js";
import {
  GithubBroker,
  brokerDir,
} from "../../server/features/github-broker/github-broker.js";
import { GithubCredentials } from "../../server/features/repositories/github-credentials.js";
import { githubOrigins } from "../../server/features/repositories/github-token-vault.js";
import { RepositoryStore } from "../../server/features/repositories/repository-store.js";

// "Always allow" resolves programs on the agent's own exec PATH, which starts with
// its GitHub directories (the managed gh) when it has GitHub access (AGENTPIER-129).
test("Always allow resolves gh from the agent's GitHub directories", async (t) => {
  const f = await execFixture(t);
  const dir = path.join(f.dataDir, "clis-gh-bin");
  fs.mkdirSync(dir);
  const gh = path.join(dir, "gh-managed");
  fs.writeFileSync(gh, "#!/bin/sh\n", { mode: 0o755 });
  const real = fs.realpathSync(gh);
  const ask = (id) =>
    f.request(id, {
      command: "gh-managed pr list",
      resolvedPath: real,
      allowedDecisions: ["allow-once", "deny"],
    });
  const without = await ask("without");
  assert.deepEqual(without.allowAlwaysPlan, {
    kind: "once",
    reason: "unresolved",
    program: "gh-managed",
  });
  f.workflows.github.shellDirs = (assistant) => (assistant.id === f.id ? [dir] : []);
  const withDirs = await ask("with");
  assert.equal(withDirs.allowAlwaysPlan.kind, "paths");
  assert.deepEqual(withDirs.allowAlwaysPlan.paths, [real]);
});

const silent = { warn() {}, info() {}, error() {} };
const GITHUB_TOKEN = "ghp_exec_token_never_shown";

// An agent's GitHub folder for a github.com profile: its token a file, or with `vault`
// in the key vault and served by a started broker. Short temp folders: the gh socket
// stays below the broker's home and goes with it.
async function agentFolder(t, { vault = false, environment = {} } = {}) {
  const root = fs.realpathSync(fs.mkdtempSync("/tmp/apgx-"));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const home = path.join(root, "h");
  fs.mkdirSync(home);
  const repositories = new RepositoryStore({ dataDir: path.join(root, "data"), home });
  const work = repositories.createCredential(
    { name: "Work", host: "https://github.com", token: GITHUB_TOKEN },
    vault
      ? {
          vaultRefs: Object.fromEntries(
            githubOrigins("https://github.com").map((o) => [o, randomUUID()]),
          ),
        }
      : {},
  );
  let broker = null;
  if (vault) {
    const accessTokens = new AccessTokens({
      file: path.join(brokerDir(repositories.dataDir), "access.json"),
      log: silent,
    });
    broker = new GithubBroker({
      dataDir: repositories.dataDir,
      routes: new BrokerRoutes({
        accessTokens,
        githubTokens: { refs: (id) => repositories.secret(id)?.vaultRefs ?? null },
        repositories,
      }),
      accessTokens,
      forwarderSocket: path.join(root, "no-forwarder.sock"),
      home,
      // Nothing leaves the machine, also for a git that reaches the broker.
      directRequest: () => {
        throw new Error("the GitHub broker sends no request in this test");
      },
      log: silent,
    });
    t.after(() => broker.close());
    await broker.start();
  }
  const github = new GithubCredentials({
    dataDir: repositories.dataDir,
    repositories,
    broker,
    log: silent,
    environment,
  });
  const prepare = (level) => github.prepareAgent("agent-1", work.id, level);
  const marker = await prepare("read");
  return { root, home, broker, marker, folder: path.dirname(marker), prepare };
}

// What a command in a shell with `env` prints: its GitHub folder and git's proxy and
// push rewrite for github.com.
const probe = (file, args, env) =>
  execFileSync(
    file,
    [
      ...args,
      "-c",
      'printf "%s|%s|%s" "$GH_CONFIG_DIR" ' +
        '"$(git config --get http.https://github.com/.proxy)" ' +
        '"$(git config --get-all url.agentpier-read-only://github.com/.pushInsteadOf | head -1)"',
    ],
    { env: { GIT_CONFIG_NOSYSTEM: "1", ...env }, encoding: "utf8" },
  ).split("|");

test("a real shell command of an agent sees GH_CONFIG_DIR of its folder", async (t) => {
  const f = await agentFolder(t, { vault: true });
  const wrapper = path.join(f.root, "sh");
  fs.writeFileSync(wrapper, execShellScript(f.home), { mode: 0o700 });
  // As OpenClaw 2026.10.3 runs it: the marker in OPENCLAW_PREPEND_PATH (fact d).
  const [dir, proxy, push] = probe(wrapper, [], {
    PATH: "/usr/bin:/bin",
    HOME: f.home,
    OPENCLAW_PREPEND_PATH: f.marker,
    GH_TOKEN: "owner-login",
  });
  assert.equal(dir, f.folder);
  assert.equal(
    proxy,
    `http://x:${f.broker.token("agent:agent-1")}@127.0.0.1:${f.broker.port}`,
  );
  assert.equal(push, "https://github.com/");
});

for (const vault of [false, true])
  test(`a Hermes agent's shell command sees GH_CONFIG_DIR of its folder (${vault ? "vault" : "file"} mode)`, async (t) => {
    const f = await agentFolder(t, { vault });
    const fake = hermesFakeRuntime(t);
    const made = createHermesRuntime({
      dataDir: fake.dataDir,
      agentId: "agent-1",
      runtime: async () => fake.runtime,
      stopTimeoutMs: 3000,
    });
    // The stop writes the state tree again: remove the fake's folder once more after it
    // (after hooks run in the order they were added).
    t.after(async () => {
      await made.supervisor.stop();
      fs.rmSync(fake.root, { recursive: true, force: true });
    });
    const desired = () =>
      contractAgent(
        "agent-1",
        { baseUrl: "http://127.0.0.1:9/v1" },
        {},
        { shellPath: [f.marker] },
      );
    await made.runtime.config.apply({ desired: desired() });
    // Hermes runs the agent's commands with the gateway's environment.
    const command = (start) => probe("/bin/sh", [], start.env);
    const [first] = fake.starts("agent-1");
    const [dir, proxy, push] = command(first);
    assert.equal(dir, f.folder);
    assert.equal(
      proxy,
      vault
        ? `http://x:${f.broker.token("agent:agent-1")}@127.0.0.1:${f.broker.port}`
        : "",
    );
    assert.equal(push, "https://github.com/");
    assert.equal(first.env.GH_CONFIG_DIR, f.folder);
    assert.ok(first.env.PATH.split(":").includes(f.marker));
    for (const value of Object.values(first.env))
      assert.ok(!value.includes(GITHUB_TOKEN));
    // Unchanged: no restart. Read and write: the gateway restarts without the rewrite.
    assert.equal(
      (await made.runtime.config.apply({ desired: desired() })).restarted,
      false,
    );
    await f.prepare("write");
    assert.equal(
      (await made.runtime.config.apply({ desired: desired() })).restarted,
      true,
    );
    await eventually(() => fake.starts("agent-1").length === 2, 10000, "the restart");
    const [, , rewrite] = command(fake.starts("agent-1")[1]);
    assert.equal(rewrite, "");
  });

// A CA file of the owner's own (a TLS-inspecting proxy's, say), not the broker's.
function ownerCa(root) {
  return loadBrokerCa({ dir: path.join(root, "owner-ca") }).caFile;
}

test("an inherited GIT_SSL_CAINFO is bundled with the broker CA for the agent's git", async (t) => {
  const root = fs.realpathSync(fs.mkdtempSync("/tmp/apca-"));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const inherited = ownerCa(root);
  const f = await agentFolder(t, {
    vault: true,
    environment: { GIT_SSL_CAINFO: inherited },
  });
  const bundle = path.join(f.folder, "ca-bundle.pem");
  const text = fs.readFileSync(path.join(f.folder, "shell-env.sh"), "utf8");
  assert.ok(text.includes(`\nexport GIT_SSL_CAINFO='${bundle}'\n`));
  assert.equal(
    fs.readFileSync(bundle, "utf8"),
    fs.readFileSync(inherited, "utf8") + fs.readFileSync(f.broker.caFile, "utf8"),
  );
  // Real git in the agent's shell, the owner's variable set: TLS to the broker's door
  // succeeds (the door then answers, the vault being absent), no certificate error.
  const wrapper = path.join(f.root, "sh");
  fs.writeFileSync(wrapper, execShellScript(f.home), { mode: 0o700 });
  // Spawned, not run synchronously: the broker answers from this process.
  const child = spawn(wrapper, ["-c", "git ls-remote https://github.com/octo/app.git"], {
    env: {
      PATH: "/usr/bin:/bin",
      HOME: f.home,
      OPENCLAW_PREPEND_PATH: f.marker,
      GIT_SSL_CAINFO: inherited,
      GIT_CONFIG_NOSYSTEM: "1",
    },
    stdio: ["ignore", "ignore", "pipe"],
  });
  t.after(() => child.kill("SIGKILL"));
  let failure = "";
  child.stderr.on("data", (chunk) => (failure += chunk));
  const [status] = await once(child, "close");
  assert.notEqual(status, 0);
  // The door's own answer: its TLS was trusted.
  assert.match(failure, /returned error|50\d|401|403/);
  assert.doesNotMatch(failure, /SSL|certificate/i);
  assert.ok(!failure.includes(f.broker.token("agent:agent-1")));
});

test("the variables of a real shell-env.sh parse in file and vault mode", async (t) => {
  const root = fs.realpathSync(fs.mkdtempSync("/tmp/apcv-"));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const inherited = ownerCa(root);
  for (const [vault, environment] of [
    [false, {}],
    [true, {}],
    [true, { GIT_SSL_CAINFO: inherited }],
  ]) {
    const f = await agentFolder(t, { vault, environment });
    const variables = githubShellVariables([f.marker]);
    assert.equal(variables.GH_CONFIG_DIR, f.folder);
    const count = Number(variables.GIT_CONFIG_COUNT);
    assert.ok(count >= 6);
    for (let index = 0; index < count; index++)
      assert.ok(`GIT_CONFIG_VALUE_${index}` in variables, String(index));
    assert.equal(
      variables.GIT_SSL_CAINFO,
      environment.GIT_SSL_CAINFO ? path.join(f.folder, "ca-bundle.pem") : undefined,
    );
    if (vault)
      assert.equal(
        variables.GIT_CONFIG_VALUE_0,
        `http://x:${f.broker.token("agent:agent-1")}@127.0.0.1:${f.broker.port}`,
      );
    else assert.match(variables.GIT_CONFIG_VALUE_1, /--git-credential --session/);
  }
});

test("a shell-env.sh line of another form gives no variables and one warning without values", async (t) => {
  const f = await agentFolder(t);
  fs.appendFileSync(path.join(f.folder, "shell-env.sh"), "export X=$(secret-value)\n");
  const warnings = [];
  t.mock.method(console, "warn", (line) => warnings.push(String(line)));
  assert.deepEqual(githubShellVariables([f.marker]), {});
  assert.equal(warnings.length, 1);
  assert.ok(!warnings[0].includes("secret-value"));
  assert.ok(!warnings[0].includes(f.folder));
});
