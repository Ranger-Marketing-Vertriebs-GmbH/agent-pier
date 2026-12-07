import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { randomUUID } from "node:crypto";
import { execFileSync } from "node:child_process";
import { execFixture } from "../helpers/assistant-exec-fixture.js";
import { eventually, hermesFakeRuntime } from "../helpers/hermes-fake-runtime.js";
import { contractAgent } from "../helpers/hermes-native.js";
import { execShellScript } from "../../server/features/assistants/exec-shell.js";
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
async function agentFolder(t, { vault = false } = {}) {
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
    t.after(() => made.supervisor.stop());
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
