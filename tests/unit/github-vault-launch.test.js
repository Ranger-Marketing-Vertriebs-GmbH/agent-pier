// What a session gets at launch when its GitHub connection's token is in the key vault:
// gh through its own socket of the broker with the session's access token in hosts.yml,
// git through the broker's proxy scoped to the connection's hosts, and no GitHub token
// anywhere in the session's folder or environment. A real broker (loopback, temporary
// home and data dir); no vault, no forwarder, no network.
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { wireGithubVault } from "../../server/application/github-vault-wiring.js";
import { AccessTokens } from "../../server/features/github-broker/access-tokens.js";
import { BrokerRoutes } from "../../server/features/github-broker/broker-routes.js";
import {
  GithubBroker,
  brokerDir,
} from "../../server/features/github-broker/github-broker.js";
import { wrapWithNono } from "../../server/features/nono/nono-launch.js";
import { GithubCredentials } from "../../server/features/repositories/github-credentials.js";
import { githubOrigins } from "../../server/features/repositories/github-token-vault.js";
import {
  caBundle,
  ghSocketLocation,
  ghVaultFiles,
  quitHelper,
  vaultGitConfig,
} from "../../server/features/repositories/github-vault-launch.js";
import { RepositoryStore } from "../../server/features/repositories/repository-store.js";

const TOKEN = "ghp_abc";
const silent = { warn() {}, info() {}, error() {} };
const account = { tool: "codex" };
const readJson = (file) => JSON.parse(fs.readFileSync(file, "utf8"));

// GIT_CONFIG_KEY_n/VALUE_n of an environment as one object (the last entry wins).
function gitConfigOf(env) {
  const config = {};
  for (let index = 0; index < Number(env.GIT_CONFIG_COUNT || 0); index++)
    config[env[`GIT_CONFIG_KEY_${index}`]] = env[`GIT_CONFIG_VALUE_${index}`];
  return config;
}

// Every file's text below `folder`, to look for a token.
function fileTreeText(folder) {
  return fs
    .readdirSync(folder, { recursive: true, withFileTypes: true })
    .filter((entry) => entry.isFile())
    .map((entry) => fs.readFileSync(path.join(entry.parentPath, entry.name), "utf8"))
    .join("\n");
}

const vaultRefs = (host) =>
  Object.fromEntries(githubOrigins(host).map((origin) => [origin, randomUUID()]));

async function setup(t, { broker: withBroker = true, start = true } = {}) {
  const root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "apvl-")));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  // Short: the gh socket must fit below the temporary home (os.tmpdir() is too long on
  // macOS, and the /tmp fallback would leave its folder behind).
  const home = fs.mkdtempSync("/tmp/apgh-");
  t.after(() => fs.rmSync(home, { recursive: true, force: true }));
  const dataDir = path.join(root, "data");
  const repositories = new RepositoryStore({ dataDir, home });
  t.after(() => repositories.close?.());
  const cwd = path.join(root, "work");
  fs.mkdirSync(cwd);
  const warnings = [];
  const s = {
    root,
    home,
    dataDir: repositories.dataDir,
    repositories,
    cwd,
    warnings,
    log: { ...silent, warn: (line) => warnings.push(String(line)) },
  };
  if (withBroker) {
    s.tokens = new AccessTokens({
      file: path.join(brokerDir(s.dataDir), "access.json"),
      log: silent,
    });
    const routes = new BrokerRoutes({
      accessTokens: s.tokens,
      githubTokens: { refs: (id) => repositories.secret(id)?.vaultRefs ?? null },
      repositories,
    });
    s.broker = new GithubBroker({
      dataDir: s.dataDir,
      routes,
      accessTokens: s.tokens,
      forwarderSocket: path.join(root, "no-forwarder.sock"),
      home,
      directRequest: () => {
        throw new Error("the GitHub broker sends no request in this test");
      },
      log: silent,
    });
    t.after(() => s.broker.close());
    if (start) await s.broker.start();
  }
  s.github = new GithubCredentials({
    dataDir: s.dataDir,
    repositories,
    resolveGh: () => "/fixture/gh",
    ...(withBroker ? { broker: s.broker, log: s.log } : {}),
  });
  s.vaultConnection = (host = "https://github.com", name = "Vault") =>
    repositories.createCredential(
      { name, host, token: TOKEN, agentDefault: true },
      { vaultRefs: vaultRefs(host) },
    );
  s.fileConnection = (host, token, name = "File") =>
    repositories.createCredential({ name, host, token, agentDefault: true });
  s.folder = (id) => path.join(s.dataDir, "github-sessions", id);
  return s;
}

test("vaultGitConfig scopes the proxy, the CA and the quit helper to each host and its gist host", () => {
  const config = vaultGitConfig(["github.com"], {
    port: 4567,
    token: "tok",
    caFile: "/ca.pem",
  });
  assert.deepEqual(
    config.filter(([key]) => !key.includes("gist.") && !key.includes("127.0.0.1")),
    [
      ["http.https://github.com/.proxy", "http://x:tok@127.0.0.1:4567"],
      ["http.https://github.com/.sslCAInfo", "/ca.pem"],
      ["http.https://github.com/.proxyAuthMethod", "basic"],
      ["credential.https://github.com.helper", ""],
      ["credential.https://github.com.helper", quitHelper],
    ],
  );
  // The proxy's own helpers are cleared once: git would store the access token there.
  assert.deepEqual(config.at(-1), ["credential.http://127.0.0.1:4567.helper", ""]);
  assert.equal(config.length, 11);
  assert.deepEqual(vaultGitConfig([], { port: 1, token: "t", caFile: "/c" }), []);
  assert.ok(config.some(([key]) => key === "http.https://gist.github.com/.proxy"));
  // GitHub Enterprise Server serves gists under gist.<host>.
  const server = vaultGitConfig(["git.example.test"], {
    port: 1,
    token: "t",
    caFile: "/c",
  });
  assert.ok(server.some(([key]) => key === "http.https://gist.git.example.test/.proxy"));
  // ghe.com has no gist host; git never talks to its api. or uploads. host.
  const cloud = vaultGitConfig(["corp.ghe.com"], { port: 1, token: "t", caFile: "/c" });
  assert.deepEqual(
    cloud.map(([key]) => key),
    [
      "http.https://corp.ghe.com/.proxy",
      "http.https://corp.ghe.com/.sslCAInfo",
      "http.https://corp.ghe.com/.proxyAuthMethod",
      "credential.https://corp.ghe.com.helper",
      "credential.https://corp.ghe.com.helper",
      "credential.http://127.0.0.1:1.helper",
    ],
  );
});

test("ghVaultFiles name the access token per host and the gh socket", () => {
  assert.deepEqual(
    ghVaultFiles(["github.com", "corp.ghe.com"], { token: "tok", socket: "/s.sock" }),
    {
      hosts: {
        "github.com": { oauth_token: "tok", git_protocol: "https" },
        "corp.ghe.com": { oauth_token: "tok", git_protocol: "https" },
      },
      config: { version: 1, http_unix_socket: "/s.sock" },
    },
  );
});

test("caBundle is the broker CA without an inherited file, else a bundle of both", (t) => {
  const folder = fs.mkdtempSync(path.join(os.tmpdir(), "apvl-ca-"));
  t.after(() => fs.rmSync(folder, { recursive: true, force: true }));
  const caFile = path.join(folder, "broker.pem");
  fs.writeFileSync(caFile, "BROKER\n");
  const inherited = path.join(folder, "corp.pem");
  fs.writeFileSync(inherited, "CORP");
  assert.equal(caBundle({ inherited: undefined, caFile, folder }), caFile);
  const bundle = caBundle({ inherited, caFile, folder });
  assert.equal(bundle, path.join(folder, "ca-bundle.pem"));
  assert.equal(fs.readFileSync(bundle, "utf8"), "CORP\nBROKER\n");
  assert.equal(fs.statSync(bundle).mode & 0o777, 0o600);
});

test("a coding session with a connection in the vault gets broker wiring and no token", async (t) => {
  const { github, broker, tokens, cwd, dataDir, home, vaultConnection, folder } =
    await setup(t);
  const connection = vaultConnection();
  const launch = await github.prepare({
    id: "s1",
    account,
    cwd,
    launch: { env: { GH_TOKEN: "ambient" }, args: [] },
  });
  const dir = folder("s1");
  assert.equal(launch.env.GH_CONFIG_DIR, dir);
  assert.equal(launch.env.GH_TOKEN, undefined);
  const hosts = readJson(path.join(dir, "hosts.yml"));
  const grants = { hosts: { "github.com": connection.id }, sandboxed: false };
  assert.equal(hosts["github.com"].oauth_token, tokens.issue("session:s1", grants));
  assert.deepEqual(tokens.resolve(hosts["github.com"].oauth_token).grants, grants);
  const socket = ghSocketLocation(dataDir, "session:s1", { home });
  assert.equal(readJson(path.join(dir, "config.yml")).http_unix_socket, socket);
  assert.ok(fs.statSync(socket).isSocket());
  const config = gitConfigOf(launch.env);
  assert.equal(
    config["http.https://github.com/.proxy"],
    `http://x:${hosts["github.com"].oauth_token}@127.0.0.1:${broker.port}`,
  );
  assert.equal(config["http.https://gist.github.com/.sslCAInfo"], broker.caFile);
  assert.equal(config["http.https://github.com/.proxyAuthMethod"], "basic");
  assert.equal(config["credential.https://github.com.helper"], quitHelper);
  assert.equal(config[`credential.http://127.0.0.1:${broker.port}.helper`], "");
  assert.ok(
    !Object.values(launch.env).some((value) =>
      String(value).includes("--git-credential"),
    ),
  );
  assert.deepEqual(launch.openPorts, [broker.port]);
  // The holder's own socket file only, never the folder of every holder's socket.
  const socketGrants = launch.sandboxGrants.filter((g) => g.access.startsWith("socket"));
  assert.deepEqual(socketGrants, [{ access: "socket", path: socket }]);
  assert.ok(
    launch.sandboxGrants.some((g) => g.access === "read" && g.path === broker.caFile),
  );
  assert.ok(!launch.sandboxGrants.some((g) => g.path === path.dirname(socket)));
  assert.ok(!fileTreeText(dir).includes(TOKEN));
  assert.ok(!JSON.stringify(launch).includes(TOKEN));
});

test("an inherited GIT_SSL_CAINFO becomes a bundle with the broker CA, granted for reading", async (t) => {
  const { github, broker, root, cwd, vaultConnection, folder } = await setup(t);
  vaultConnection();
  const inherited = path.join(root, "corp.pem");
  fs.writeFileSync(
    inherited,
    "-----BEGIN CERTIFICATE-----\nCORP\n-----END CERTIFICATE-----\n",
  );
  const launch = await github.prepare({
    id: "s1",
    account,
    cwd,
    launch: { env: { GIT_SSL_CAINFO: inherited }, args: [] },
  });
  const bundle = path.join(folder("s1"), "ca-bundle.pem");
  assert.equal(launch.env.GIT_SSL_CAINFO, bundle);
  assert.equal(gitConfigOf(launch.env)["http.https://github.com/.sslCAInfo"], bundle);
  const text = fs.readFileSync(bundle, "utf8");
  assert.ok(text.includes("CORP"));
  assert.ok(text.includes(fs.readFileSync(broker.caFile, "utf8").trim()));
  assert.ok(launch.sandboxGrants.some((g) => g.access === "read" && g.path === bundle));
  assert.ok(!launch.sandboxGrants.some((g) => g.path === broker.caFile));
});

test("a session with one connection in the vault and one as a file wires each host its own way", async (t) => {
  const { github, broker, tokens, cwd, vaultConnection, fileConnection, folder } =
    await setup(t);
  const vault = vaultConnection();
  const file = fileConnection("https://git.example.test", "ghp_file");
  const launch = await github.prepare({
    id: "s1",
    account,
    cwd,
    launch: {
      env: {
        GIT_CONFIG_COUNT: "1",
        GIT_CONFIG_KEY_0: "color.ui",
        GIT_CONFIG_VALUE_0: "false",
      },
      args: [],
    },
  });
  const hosts = readJson(path.join(folder("s1"), "hosts.yml"));
  const access = tokens.token("session:s1");
  assert.equal(hosts["github.com"].oauth_token, access);
  assert.equal(hosts["git.example.test"].oauth_token, "ghp_file");
  // gh sends every host through the socket; the door passes the file host's own token on.
  assert.deepEqual(tokens.resolve(access).grants.hosts, {
    "github.com": vault.id,
    "git.example.test": file.id,
  });
  assert.equal(launch.env.GIT_CONFIG_KEY_0, "color.ui");
  const config = gitConfigOf(launch.env);
  assert.equal(config["color.ui"], "false");
  assert.equal(
    config["http.https://github.com/.proxy"],
    `http://x:${access}@127.0.0.1:${broker.port}`,
  );
  assert.equal(config["http.https://git.example.test/.proxy"], undefined);
  const helpers = Object.keys(launch.env)
    .filter((key) => /^GIT_CONFIG_KEY_/.test(key))
    .filter((key) => launch.env[key] === "credential.https://git.example.test.helper")
    .map((key) => launch.env[key.replace("KEY", "VALUE")]);
  assert.equal(helpers.length, 3);
  assert.match(helpers[1], /--git-credential$/);
  assert.ok(!JSON.stringify(launch).includes("ghp_"));
});

test("a shell session gets the git part only and keeps the owner's GH_CONFIG_DIR", async (t) => {
  const { github, broker, tokens, cwd, vaultConnection } = await setup(t);
  vaultConnection();
  const launch = await github.prepare({
    id: "sh1",
    account: { tool: "shell" },
    cwd,
    launch: { env: { GH_CONFIG_DIR: "/owner/gh", GH_TOKEN: "owner" }, args: [] },
  });
  assert.equal(launch.env.GH_CONFIG_DIR, "/owner/gh");
  assert.equal(launch.env.GH_TOKEN, "owner");
  assert.equal(
    gitConfigOf(launch.env)["http.https://github.com/.proxy"],
    `http://x:${tokens.token("session:sh1")}@127.0.0.1:${broker.port}`,
  );
  assert.ok(!launch.sandboxGrants.some((g) => g.access === "socket"));
  assert.ok(
    !Object.values(launch.env).some((value) =>
      String(value).includes("--git-credential"),
    ),
  );
});

test("reload keeps the access token and the socket; discard revokes both", async (t) => {
  const { github, tokens, cwd, dataDir, home, vaultConnection } = await setup(t);
  vaultConnection();
  const input = (sandboxed) => ({
    id: "s1",
    account,
    cwd,
    launch: { env: {}, args: [] },
    sandboxed,
  });
  await github.prepare(input(false));
  const token = tokens.token("session:s1");
  const socket = ghSocketLocation(dataDir, "session:s1", { home });
  // A reload into the sandbox updates the grants and keeps the token and the socket.
  const reloaded = await github.prepare({ ...input(true), replace: true });
  assert.equal(tokens.token("session:s1"), token);
  assert.equal(tokens.resolve(token).grants.sandboxed, true);
  assert.equal(
    gitConfigOf(reloaded.env)["http.https://github.com/.proxy"].includes(token),
    true,
  );
  assert.ok(fs.statSync(socket).isSocket());
  await github.prepare({ ...input(false), replace: true });
  assert.equal(tokens.resolve(token).grants.sandboxed, false);
  await github.discard("s1");
  assert.equal(tokens.token("session:s1"), null);
  assert.equal(fs.existsSync(socket), false);
});

test("a reload after the connection went back to a file drops the session's holder", async (t) => {
  const { github, tokens, cwd, repositories, vaultConnection } = await setup(t);
  const connection = vaultConnection();
  const input = { id: "s1", account, cwd, launch: { env: {}, args: [] } };
  await github.prepare(input);
  repositories.writeSecret(repositories.credential(connection.id), "ghp_back");
  const launch = await github.prepare({ ...input, replace: true });
  assert.equal(tokens.token("session:s1"), null);
  assert.equal(launch.openPorts, undefined);
  assert.equal(gitConfigOf(launch.env)["http.https://github.com/.proxy"], undefined);
});

test("a sandboxed launch carries --open-port <broker port>; an unsandboxed one does not", async (t) => {
  const { github, broker, tokens, cwd, vaultConnection } = await setup(t);
  vaultConnection();
  const launch = await github.prepare({
    id: "s1",
    account,
    cwd,
    launch: { command: "/bin/cli", env: {}, args: [] },
    sandboxed: true,
  });
  assert.equal(tokens.resolve(tokens.token("session:s1")).grants.sandboxed, true);
  const wrap = (profile) =>
    wrapWithNono({ launch, executable: "/bin/nono", profile, cwd, releases: null });
  const sandboxed = wrap("default");
  const at = sandboxed.args.indexOf("--open-port");
  assert.ok(at > 0 && at < sandboxed.args.indexOf("--"));
  assert.equal(sandboxed.args[at + 1], String(broker.port));
  const socketAt = sandboxed.args.indexOf("--allow-unix-socket");
  assert.ok(socketAt > 0 && sandboxed.args[socketAt + 1].endsWith(".sock"));
  assert.equal(sandboxed.openPorts, undefined, "the session record carries no ports");
  const plain = wrap(null);
  assert.equal(plain.args.includes("--open-port"), false);
  assert.equal(plain.openPorts, undefined);
});

test("file mode prepares exactly what it prepared before", async (t) => {
  const withBroker = await setup(t);
  const without = await setup(t, { broker: false });
  for (const s of [withBroker, without])
    s.fileConnection("https://github.com", "ghp_file");
  const launch = { env: { PATH: "/bin" }, args: [] };
  const id = "s1";
  const [a, b] = await Promise.all(
    [withBroker, without].map((s) =>
      s.github.prepare({ id, account, cwd: s.cwd, launch }),
    ),
  );
  const relative = (s, value) =>
    JSON.parse(JSON.stringify(value).replaceAll(s.root, "<root>"));
  assert.deepEqual(relative(withBroker, a), relative(without, b));
  assert.equal(a.openPorts, undefined);
  assert.deepEqual(withBroker.tokens.holders(), []);
  assert.deepEqual(readJson(path.join(withBroker.folder(id), "config.yml")), {
    version: 1,
  });
});

test("a sync keeps the session's gh socket and access token in its files", async (t) => {
  const { github, tokens, cwd, vaultConnection, folder } = await setup(t);
  vaultConnection();
  await github.prepare({ id: "s1", account, cwd, launch: { env: {}, args: [] } });
  const before = {
    hosts: readJson(path.join(folder("s1"), "hosts.yml")),
    config: readJson(path.join(folder("s1"), "config.yml")),
  };
  await github.sync();
  assert.deepEqual(readJson(path.join(folder("s1"), "hosts.yml")), before.hosts);
  assert.deepEqual(readJson(path.join(folder("s1"), "config.yml")), before.config);
  // A folder whose holder is gone keeps no access token and no socket.
  await tokens.revoke("session:s1");
  await github.sync();
  assert.equal(
    readJson(path.join(folder("s1"), "hosts.yml"))["github.com"].oauth_token,
    "agentpier-disabled-no-token",
  );
  assert.deepEqual(readJson(path.join(folder("s1"), "config.yml")), { version: 1 });
});

test("wireGithubVault hands the broker to the sessions and keeps only holders with a folder", async (t) => {
  const { root, home, dataDir, repositories } = await setup(t, { broker: false });
  const github = new GithubCredentials({ dataDir, repositories });
  fs.mkdirSync(path.join(dataDir, "github-sessions", "kept"), { recursive: true });
  const tokens = new AccessTokens({
    file: path.join(brokerDir(dataDir), "access.json"),
    log: silent,
  });
  const grants = { hosts: {}, sandboxed: false };
  for (const holder of [
    "session:kept",
    "session:gone",
    "agent:gone",
    "mcp:c1:read",
    "server:c1:left-by-a-crash",
  ])
    tokens.issue(holder, grants);
  const services = {
    config: { dataDir },
    repositories,
    github,
    sshManagement: { store: { keyBackend: { agentSocket: path.join(root, "a.sock") } } },
    sshVault: { tokenBackend: { mode: "vault" } },
  };
  const wired = wireGithubVault(services, {
    log: silent,
    brokerSeams: {
      home,
      directRequest: () => {
        throw new Error("the GitHub broker sends no request in this test");
      },
    },
  });
  t.after(() => services.githubBroker?.close());
  assert.equal(github.broker, services.githubBroker);
  await wired.move();
  const kept = new AccessTokens({
    file: path.join(brokerDir(dataDir), "access.json"),
    log: silent,
  });
  assert.deepEqual(kept.holders().sort(), ["mcp:c1:read", "session:kept"]);
});

test("the broker names a holder's token and gh socket, null without a token", async (t) => {
  const { broker, dataDir, home } = await setup(t);
  assert.equal(broker.token("session:s1"), null);
  assert.equal(broker.socket("session:s1"), null);
  const { token, socket } = await broker.issue("session:s1", {
    hosts: {},
    sandboxed: false,
  });
  assert.equal(broker.token("session:s1"), token);
  assert.equal(broker.socket("session:s1"), socket);
  assert.equal(socket, ghSocketLocation(dataDir, "session:s1", { home }));
  await broker.issue("server:c1:x", { hosts: {}, sandboxed: false });
  assert.equal(broker.socket("server:c1:x"), null);
});

test("a launch before the broker listens warns once and leaves vault hosts without access", async (t) => {
  const { github, tokens, cwd, warnings, vaultConnection, folder } = await setup(t, {
    start: false,
  });
  vaultConnection();
  const launch = await github.prepare({
    id: "s1",
    account,
    cwd,
    launch: { env: {}, args: [] },
  });
  assert.equal(warnings.length, 1);
  assert.doesNotMatch(warnings[0], /ghp_|127\.0\.0\.1/);
  assert.equal(tokens.token("session:s1"), null);
  assert.equal(launch.openPorts, undefined);
  assert.equal(
    readJson(path.join(folder("s1"), "hosts.yml"))["github.com"].oauth_token,
    "agentpier-disabled-no-token",
  );
});

test("caBundle follows no link planted at its temporary name or at the bundle", (t) => {
  const folder = fs.mkdtempSync(path.join(os.tmpdir(), "apvl-ca-"));
  t.after(() => fs.rmSync(folder, { recursive: true, force: true }));
  const caFile = path.join(folder, "broker.pem");
  fs.writeFileSync(caFile, "BROKER\n");
  const inherited = path.join(folder, "corp.pem");
  fs.writeFileSync(inherited, "CORP");
  const session = path.join(folder, "session");
  fs.mkdirSync(session);
  const bundle = path.join(session, "ca-bundle.pem");
  // What a process of the session could leave in its own folder before a reload.
  const targets = ["temporary", "bundle"].map((name) => {
    const target = path.join(folder, `owner-${name}.txt`);
    fs.writeFileSync(target, `kept-${name}`);
    return target;
  });
  fs.symlinkSync(targets[0], `${bundle}.${process.pid}.tmp`);
  fs.symlinkSync(targets[1], bundle);
  assert.equal(caBundle({ inherited, caFile, folder: session }), bundle);
  assert.equal(fs.readFileSync(targets[0], "utf8"), "kept-temporary");
  assert.equal(fs.readFileSync(targets[1], "utf8"), "kept-bundle");
  assert.equal(fs.lstatSync(bundle).isSymbolicLink(), false);
  assert.equal(fs.readFileSync(bundle, "utf8"), "CORP\nBROKER\n");
});
