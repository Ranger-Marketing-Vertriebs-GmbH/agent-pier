import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { spawnSync } from "node:child_process";
import { randomUUID } from "node:crypto";
import { RepositoryStore } from "../../server/features/repositories/repository-store.js";
import { GithubCredentials } from "../../server/features/repositories/github-credentials.js";
function setup(t) {
  const root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "agentpier-gh-")));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const repositories = new RepositoryStore({
    dataDir: path.join(root, "data"),
    home: root,
  });
  const credentials = new GithubCredentials({
    dataDir: repositories.dataDir,
    repositories,
    resolveGh: () => "/fixture/gh",
  });
  return { root, repositories, credentials };
}
const launch = {
  args: ["native"],
  env: {
    PATH: process.env.PATH,
    GH_TOKEN: "ambient",
    GITHUB_TOKEN: "ambient",
    GH_ENTERPRISE_TOKEN: "ambient",
    GITHUB_ENTERPRISE_TOKEN: "ambient",
    GH_HOST: "wrong",
    GH_REPO: "wrong",
    GIT_CONFIG_COUNT: "1",
    GIT_CONFIG_KEY_0: "color.ui",
    GIT_CONFIG_VALUE_0: "false",
  },
};
test("per-host credentials select defaults and nearest cloned project without exposing secrets in environment", async (t) => {
  const { root, repositories, credentials } = setup(t);
  const a = repositories.createCredential({
    name: "A",
    host: "github.com",
    token: "secret-a",
  });
  const b = repositories.createCredential({
    name: "B",
    host: "github.com",
    token: "secret-b",
  });
  repositories.createCredential({
    name: "Enterprise",
    host: "git.example.test",
    token: "secret-e",
  });
  const project = path.join(root, "project");
  const nested = path.join(project, "nested");
  fs.mkdirSync(nested, { recursive: true });
  repositories.projects = [
    { path: project, url: "https://github.com/owner/repo", credentialId: b.id },
  ];
  const result = await credentials.prepare({
    id: "one",
    account: { tool: "codex" },
    cwd: nested,
    launch,
  });
  const hosts = JSON.parse(
    fs.readFileSync(path.join(result.env.GH_CONFIG_DIR, "hosts.yml")),
  );
  assert.equal(hosts["github.com"].oauth_token, "secret-b");
  assert.equal(hosts["git.example.test"].oauth_token, "secret-e");
  assert.equal(JSON.stringify(result).includes("secret-"), false);
  for (const key of [
    "GH_TOKEN",
    "GITHUB_TOKEN",
    "GH_ENTERPRISE_TOKEN",
    "GITHUB_ENTERPRISE_TOKEN",
    "GH_HOST",
    "GH_REPO",
  ])
    assert.equal(result.env[key], undefined);
  assert.equal(result.env.GIT_CONFIG_VALUE_0, "false");
  // Per host and its gist host: reset the helper list, AgentPier's helper, then
  // the quit fallback.
  assert.equal(result.env.GIT_CONFIG_COUNT, "13");
  for (const index of [4, 5, 6])
    assert.equal(
      result.env[`GIT_CONFIG_KEY_${index}`],
      "credential.https://gist.github.com.helper",
    );
  for (const index of [1, 2, 3])
    assert.match(
      result.env[`GIT_CONFIG_KEY_${index}`],
      /credential\.https:\/\/github.com\.helper/,
    );
  assert.equal(result.env.GIT_CONFIG_VALUE_1, "");
  assert.match(
    result.env.GIT_CONFIG_VALUE_2,
    /server\/github-credentials\.js' --git-credential$/,
  );
  assert.match(result.env.GIT_CONFIG_VALUE_3, /^!echo quit=1 # /);
  assert.equal(
    fs.statSync(path.join(result.env.GH_CONFIG_DIR, "hosts.yml")).mode & 0o777,
    0o600,
  );
  assert.equal(
    JSON.parse(fs.readFileSync(path.join(result.env.GH_CONFIG_DIR, "config.yml")))
      .version,
    1,
  );
  assert.equal(
    repositories.listCredentials().find((x) => x.id === a.id).agentDefault,
    true,
  );
});
test("rotation, revocation and restart synchronize saved selections without retaining old secrets", async (t) => {
  const { root, repositories, credentials } = setup(t);
  const a = repositories.createCredential({
    name: "A",
    host: "github.com",
    token: "before",
  });
  const prepared = await credentials.prepare({
    id: "rotate",
    account: { tool: "claude" },
    cwd: root,
    launch,
  });
  const file = path.join(prepared.env.GH_CONFIG_DIR, "hosts.yml");
  repositories.updateCredential(a.id, { name: "A", token: "after" });
  await credentials.sync();
  assert.equal(fs.readFileSync(file, "utf8").includes("before"), false);
  assert.equal(JSON.parse(fs.readFileSync(file))["github.com"].oauth_token, "after");
  repositories.removeCredential(a.id);
  await new GithubCredentials({ dataDir: repositories.dataDir, repositories }).sync();
  assert.equal(
    JSON.parse(fs.readFileSync(file))["github.com"].oauth_token,
    "agentpier-disabled-no-token",
  );
  await credentials.discard("rotate");
  assert.equal(fs.existsSync(prepared.env.GH_CONFIG_DIR), false);
});
test("login sessions skip, shells keep the owner's gh config; unsupported native hosts skipped; symlink directories and secrets fail closed", async (t) => {
  const { root, repositories, credentials } = setup(t);
  repositories.createCredential({
    name: "Port",
    host: "example.test:8443",
    token: "port-secret",
  });
  const a = repositories.createCredential({
    name: "A",
    host: "github.com",
    token: "secret",
  });
  assert.deepEqual(
    await credentials.prepare({
      id: "skip",
      cwd: root,
      launch,
      account: { tool: "codex" },
      purpose: "login",
    }),
    launch,
  );
  const shell = await credentials.prepare({
    id: "shell",
    account: { tool: "shell" },
    cwd: root,
    launch,
  });
  // gh in a shell keeps the owner's own login; git gets the per-host helper.
  assert.equal(shell.env.GH_CONFIG_DIR, undefined);
  assert.equal(shell.env.GH_TOKEN, "ambient");
  assert.equal(shell.env.PATH, launch.env.PATH);
  assert.ok(
    shell.env.GIT_CONFIG_VALUE_2.endsWith(
      `--git-credential --session ${"'" + credentials.folder("shell") + "'"}`,
    ),
  );
  const prepared = await credentials.prepare({
    id: "valid",
    account: { tool: "opencode" },
    cwd: root,
    launch,
  });
  assert.deepEqual(
    Object.keys(
      JSON.parse(fs.readFileSync(path.join(prepared.env.GH_CONFIG_DIR, "hosts.yml"))),
    ),
    ["github.com"],
  );
  const outside = path.join(root, "outside");
  fs.mkdirSync(outside);
  fs.symlinkSync(outside, path.join(path.dirname(prepared.env.GH_CONFIG_DIR), "escape"));
  await assert.rejects(
    credentials.prepare({ id: "escape", account: { tool: "codex" }, cwd: root, launch }),
  );
  assert.deepEqual(fs.readdirSync(outside), []);
  fs.unlinkSync(repositories.secretFile(a.id));
  fs.writeFileSync(
    path.join(outside, "secret.json"),
    JSON.stringify({ token: "outside" }),
  );
  fs.symlinkSync(path.join(outside, "secret.json"), repositories.secretFile(a.id));
  await credentials.sync();
  assert.equal(
    JSON.parse(fs.readFileSync(path.join(prepared.env.GH_CONFIG_DIR, "hosts.yml")))[
      "github.com"
    ].oauth_token,
    "agentpier-disabled-no-token",
  );
});
test("session helper cannot release tokens to unknown hosts, protocols, operations or revoked credentials", async (t) => {
  const { gitCredential } =
    await import("../../server/features/repositories/github-credentials.js");
  const { root, repositories, credentials } = setup(t);
  const a = repositories.createCredential({
    name: "A",
    host: "github.com",
    token: "fixture-a",
  });
  const prepared = await credentials.prepare({
    id: "helper",
    account: { tool: "codex" },
    cwd: root,
    launch,
  });
  assert.match(prepared.env.PATH, /\/fixture/);
  assert.ok(prepared.env.PATH.includes(path.join(repositories.dataDir, "clis/gh/bin")));
  assert.equal(
    gitCredential("protocol=https\nhost=github.com\n\n", prepared.env),
    "username=x-access-token\npassword=fixture-a\n\n",
  );
  for (const input of [
    "protocol=https\nhost=unknown.test\n\n",
    "protocol=http\nhost=github.com\n\n",
    "protocol=https\nhost=api.github.com\n\n",
    "protocol=https\nhost=github.com\nhost=evil.test\n\n",
  ])
    assert.equal(gitCredential(input, prepared.env), "");
  assert.equal(
    gitCredential("protocol=https\nhost=github.com\n\n", prepared.env, "store"),
    "",
  );
  repositories.removeCredential(a.id);
  await credentials.sync();
  assert.equal(gitCredential("protocol=https\nhost=github.com\n\n", prepared.env), "");
});
test("installed gh reads generated multi-host config offline without a user name migration", async (t) => {
  const available = spawnSync("gh", ["--version"], { encoding: "utf8" });
  if (available.error?.code === "ENOENT") {
    t.skip("gh not installed");
    return;
  }
  const { root, repositories, credentials } = setup(t);
  repositories.createCredential({
    name: "Public",
    host: "github.com",
    token: "fixture-public",
  });
  repositories.createCredential({
    name: "Tenant",
    host: "tenant.ghe.com",
    token: "fixture-tenant",
  });
  repositories.createCredential({
    name: "Enterprise",
    host: "git.example.test",
    token: "fixture-enterprise",
  });
  const prepared = await credentials.prepare({
    id: "offline",
    account: { tool: "claude" },
    cwd: root,
    launch,
  });
  const env = {
    ...prepared.env,
    HOME: root,
    GH_NO_UPDATE_NOTIFIER: "1",
    HTTPS_PROXY: "http://127.0.0.1:1",
    HTTP_PROXY: "http://127.0.0.1:1",
  };
  for (const [host, token] of [
    ["github.com", "fixture-public"],
    ["tenant.ghe.com", "fixture-tenant"],
    ["git.example.test", "fixture-enterprise"],
  ]) {
    const result = spawnSync("gh", ["auth", "token", "--hostname", host], {
      env,
      cwd: root,
      encoding: "utf8",
      timeout: 3000,
    });
    assert.equal(result.status, 0, result.stderr);
    assert.equal(result.stdout.trim(), token);
  }
  const result = spawnSync("git", ["credential", "fill"], {
    input: "protocol=https\nhost=github.com\n\n",
    encoding: "utf8",
    cwd: root,
    env: {
      ...env,
      GIT_CONFIG_NOSYSTEM: "1",
      GIT_CONFIG_GLOBAL: "/dev/null",
      GIT_TERMINAL_PROMPT: "0",
    },
    timeout: 3000,
  });
  assert.equal(result.status, 0, result.stderr);
  assert.match(result.stdout, /password=fixture-public/);
  assert.equal(fs.existsSync(path.join(root, ".gitconfig")), false);
  repositories.removeCredential(
    repositories.listCredentials().find((item) => item.host === "https://github.com").id,
  );
  await credentials.sync();
  const revoked = spawnSync("gh", ["auth", "token", "--hostname", "github.com"], {
    env,
    cwd: root,
    encoding: "utf8",
    timeout: 3000,
  });
  assert.equal(revoked.status, 0);
  assert.equal(revoked.stdout.trim(), "agentpier-disabled-no-token");
});
test("nearest project wins and moved credentials cannot override a different repository host", async (t) => {
  const { root, repositories, credentials } = setup(t);
  const a = repositories.createCredential({
    name: "A",
    host: "github.com",
    token: "default",
  });
  const b = repositories.createCredential({
    name: "B",
    host: "github.com",
    token: "outer",
  });
  const c = repositories.createCredential({
    name: "C",
    host: "github.com",
    token: "inner",
  });
  const outer = path.join(root, "outer"),
    inner = path.join(outer, "inner");
  fs.mkdirSync(inner, { recursive: true });
  repositories.projects = [
    { path: outer, url: "https://github.com/org/outer", credentialId: b.id },
    { path: inner, url: "https://github.com/org/inner", credentialId: c.id },
  ];
  const first = await credentials.prepare({
    id: "nested",
    account: { tool: "codex" },
    cwd: inner,
    launch,
  });
  assert.equal(
    JSON.parse(fs.readFileSync(path.join(first.env.GH_CONFIG_DIR, "hosts.yml")))[
      "github.com"
    ].oauth_token,
    "inner",
  );
  repositories.updateCredential(c.id, { name: "C", host: "different.test" });
  await credentials.sync();
  assert.equal(
    JSON.parse(fs.readFileSync(path.join(first.env.GH_CONFIG_DIR, "hosts.yml")))[
      "github.com"
    ].oauth_token,
    "agentpier-disabled-no-token",
  );
  const second = await credentials.prepare({
    id: "changed",
    account: { tool: "codex" },
    cwd: inner,
    launch,
  });
  const hosts = JSON.parse(
    fs.readFileSync(path.join(second.env.GH_CONFIG_DIR, "hosts.yml")),
  );
  assert.equal(hosts["github.com"].oauth_token, "default");
  assert.equal(hosts["different.test"].oauth_token, "inner");
  assert.equal(
    repositories.listCredentials().find((item) => item.id === a.id).agentDefault,
    true,
  );
});
test("corrupt or missing selection metadata disables existing session copies instead of retaining revoked tokens", async (t) => {
  const { gitCredential } =
    await import("../../server/features/repositories/github-credentials.js");
  const { root, repositories, credentials } = setup(t);
  const a = repositories.createCredential({
    name: "A",
    host: "github.com",
    token: "to-revoke",
  });
  const first = await credentials.prepare({
    id: "corrupt",
    account: { tool: "codex" },
    cwd: root,
    launch,
  });
  const second = await credentials.prepare({
    id: "missing",
    account: { tool: "codex" },
    cwd: root,
    launch,
  });
  const third = await credentials.prepare({
    id: "invalid",
    account: { tool: "codex" },
    cwd: root,
    launch,
  });
  // The server's own copy; the one in the session folder is never read.
  const kept = (id) => path.join(credentials.dataDir, "github-selections", `${id}.json`);
  fs.writeFileSync(kept("corrupt"), "{broken");
  fs.unlinkSync(kept("missing"));
  fs.writeFileSync(kept("invalid"), JSON.stringify({ id: "other", selections: [] }));
  repositories.removeCredential(a.id);
  await credentials.sync();
  for (const prepared of [first, second, third]) {
    assert.equal(
      JSON.parse(fs.readFileSync(path.join(prepared.env.GH_CONFIG_DIR, "config.yml"))),
      "agentpier-disabled",
    );
    const text = fs.readFileSync(
      path.join(prepared.env.GH_CONFIG_DIR, "hosts.yml"),
      "utf8",
    );
    assert.equal(text.includes("to-revoke"), false);
    assert.equal(
      JSON.parse(text)["github.com"].oauth_token,
      "agentpier-disabled-no-token",
    );
    assert.equal(gitCredential("protocol=https\nhost=github.com\n\n", prepared.env), "");
  }
  // The disabled config must make native gh refuse on its own, even if a revoked
  // token were still cached because removing it failed after the config was written.
  fs.writeFileSync(
    path.join(first.env.GH_CONFIG_DIR, "hosts.yml"),
    JSON.stringify({ "github.com": { oauth_token: "to-revoke" } }),
  );
  const gh = spawnSync("gh", ["auth", "token", "--hostname", "github.com"], {
    env: {
      ...first.env,
      HOME: root,
      HTTPS_PROXY: "http://127.0.0.1:1",
      HTTP_PROXY: "http://127.0.0.1:1",
    },
    cwd: root,
    encoding: "utf8",
    timeout: 3000,
  });
  if (!gh.error) {
    assert.equal(gh.stdout.includes("to-revoke"), false);
    assert.notEqual(gh.status, 0, gh.stderr);
    assert.equal(gh.stdout, "");
    assert.match(gh.stderr, /invalid config file/i);
  }
});
test("a session cannot take another connection's token by rewriting the selection in its own folder", async (t) => {
  const { root, repositories, credentials } = setup(t);
  const own = `own-${randomUUID()}`,
    other = `other-${randomUUID()}`;
  const a = repositories.createCredential({ name: "A", host: "github.com", token: own });
  const b = repositories.createCredential({
    name: "B",
    host: "github.com",
    token: other,
  });
  const project = path.join(root, "elsewhere");
  fs.mkdirSync(project);
  repositories.projects = [
    { path: project, url: "https://github.com/owner/repo", credentialId: b.id },
  ];
  const prepared = await credentials.prepare({
    id: "intruder",
    account: { tool: "codex" },
    cwd: root,
    launch,
  });
  const folder = prepared.env.GH_CONFIG_DIR;
  const hosts = () => fs.readFileSync(path.join(folder, "hosts.yml"), "utf8");
  assert.equal(JSON.parse(hosts())["github.com"].oauth_token, own);
  // What the sandboxed session can write: its own folder.
  fs.writeFileSync(
    path.join(folder, "selection.json"),
    JSON.stringify({
      id: "intruder",
      selections: [{ host: "github.com", credentialId: b.id }],
    }),
  );
  await credentials.sync();
  assert.equal(hosts().includes(other), false);
  assert.equal(JSON.parse(hosts())["github.com"].oauth_token, own);
  assert.deepEqual(
    credentials.status("intruder").hosts.map((host) => host.credentialId),
    [a.id],
  );
  // Removing the selection there does not disable the session either.
  fs.unlinkSync(path.join(folder, "selection.json"));
  await credentials.sync();
  assert.equal(JSON.parse(hosts())["github.com"].oauth_token, own);
});
test("a session folder from before the server kept its own selection is rebuilt from the session record, never from its file", async (t) => {
  const { root, repositories, credentials } = setup(t);
  const own = `own-${randomUUID()}`,
    other = `other-${randomUUID()}`;
  repositories.createCredential({ name: "A", host: "github.com", token: own });
  const b = repositories.createCredential({
    name: "B",
    host: "github.com",
    token: other,
  });
  const project = path.join(root, "elsewhere");
  fs.mkdirSync(project);
  repositories.projects = [
    { path: project, url: "https://github.com/owner/repo", credentialId: b.id },
  ];
  const forged = (id) =>
    JSON.stringify({ id, selections: [{ host: "github.com", credentialId: b.id }] });
  const folders = {};
  for (const id of ["recorded", "unrecorded"]) {
    folders[id] = (
      await credentials.prepare({ id, account: { tool: "codex" }, cwd: root, launch })
    ).env.GH_CONFIG_DIR;
    // The layout before this change: only the session's own copy.
    fs.rmSync(path.join(credentials.dataDir, "github-selections", `${id}.json`), {
      force: true,
    });
    fs.writeFileSync(path.join(folders[id], "selection.json"), forged(id));
  }
  fs.mkdirSync(path.join(credentials.dataDir, "sessions"), { recursive: true });
  fs.writeFileSync(
    path.join(credentials.dataDir, "sessions", "recorded.json"),
    JSON.stringify({ id: "recorded", cwd: root, tool: "codex" }),
  );
  await credentials.sync();
  const hosts = (id) => fs.readFileSync(path.join(folders[id], "hosts.yml"), "utf8");
  assert.equal(JSON.parse(hosts("recorded"))["github.com"].oauth_token, own);
  assert.equal(hosts("unrecorded").includes(other), false);
  assert.equal(
    JSON.parse(hosts("unrecorded"))["github.com"].oauth_token,
    "agentpier-disabled-no-token",
  );
  // Kept from now on: a later sync uses the server's copy.
  fs.unlinkSync(path.join(credentials.dataDir, "sessions", "recorded.json"));
  await credentials.sync();
  assert.equal(JSON.parse(hosts("recorded"))["github.com"].oauth_token, own);
});
test("a damaged kept selection disables the folder even with a session record; only a missing one is rebuilt", async (t) => {
  const { root, repositories, credentials } = setup(t);
  const own = `own-${randomUUID()}`;
  repositories.createCredential({ name: "A", host: "github.com", token: own });
  fs.mkdirSync(path.join(credentials.dataDir, "sessions"), { recursive: true });
  const folders = {};
  for (const id of ["damaged", "missing"]) {
    folders[id] = (
      await credentials.prepare({ id, account: { tool: "codex" }, cwd: root, launch })
    ).env.GH_CONFIG_DIR;
    fs.writeFileSync(
      path.join(credentials.dataDir, "sessions", `${id}.json`),
      JSON.stringify({ id, cwd: root, tool: "codex" }),
    );
  }
  const kept = (id) => path.join(credentials.dataDir, "github-selections", `${id}.json`);
  fs.writeFileSync(kept("damaged"), "{broken");
  fs.unlinkSync(kept("missing"));
  await credentials.sync();
  const token = (id) =>
    JSON.parse(fs.readFileSync(path.join(folders[id], "hosts.yml"), "utf8"))["github.com"]
      .oauth_token;
  assert.equal(token("damaged"), "agentpier-disabled-no-token");
  assert.equal(
    JSON.parse(fs.readFileSync(path.join(folders.damaged, "config.yml"))),
    "agentpier-disabled",
  );
  assert.equal(fs.readFileSync(kept("damaged"), "utf8"), "{broken");
  assert.equal(token("missing"), own);
});
test("status and discard ignore a selection written in the session's folder", async (t) => {
  const { root, repositories, credentials } = setup(t);
  const a = repositories.createCredential({
    name: "A",
    host: "github.com",
    token: `own-${randomUUID()}`,
  });
  const b = repositories.createCredential({
    name: "B",
    host: "github.com",
    token: `other-${randomUUID()}`,
  });
  const folder = (
    await credentials.prepare({
      id: "forger",
      account: { tool: "codex" },
      cwd: root,
      launch,
    })
  ).env.GH_CONFIG_DIR;
  // Names another connection, then another id, which once kept discard from removing it.
  fs.writeFileSync(
    path.join(folder, "selection.json"),
    JSON.stringify({
      id: "forger",
      selections: [{ host: "github.com", credentialId: b.id }],
    }),
  );
  assert.deepEqual(
    credentials.status("forger").hosts.map((host) => host.credentialId),
    [a.id],
  );
  fs.writeFileSync(
    path.join(folder, "selection.json"),
    JSON.stringify({ id: "someone-else", selections: [] }),
  );
  assert.equal(credentials.status("forger").configured, true);
  await credentials.discard("forger");
  assert.equal(fs.existsSync(folder), false);
  assert.equal(
    fs.existsSync(path.join(credentials.dataDir, "github-selections", "forger.json")),
    false,
  );
  assert.equal(credentials.status("forger").configured, false);
});
