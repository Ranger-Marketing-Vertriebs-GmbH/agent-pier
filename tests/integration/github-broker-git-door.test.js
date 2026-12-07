// The git door of the GitHub broker (server/features/github-broker/): a loopback
// forward proxy that ends git's TLS with a leaf of the broker CA and sends every request
// through the vault forwarder, which adds the connection's token. Against the real
// forwarder code (unprivileged, temporary socket), a loopback fake GitHub serving
// `git http-backend` that the records' origin points at, and real `git` with no global
// or system configuration.
import assert from "node:assert/strict";
import { execFile, spawn, spawnSync } from "node:child_process";
import { randomUUID } from "node:crypto";
import { EventEmitter, once } from "node:events";
import fs from "node:fs";
import http from "node:http";
import net from "node:net";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import tls from "node:tls";
import { wireGithubVault } from "../../server/application/github-vault-wiring.js";
import { AccessTokens } from "../../server/features/github-broker/access-tokens.js";
import { BrokerRoutes } from "../../server/features/github-broker/broker-routes.js";
import { GithubBroker } from "../../server/features/github-broker/github-broker.js";
import { gitDoorLimits } from "../../server/features/github-broker/git-door.js";
import { vaultAnswer } from "../../server/features/github-broker/vault-exchange.js";
import {
  GITHUB_KIND,
  GITHUB_PLACEMENT,
  basicSecret,
  githubOrigins,
} from "../../server/features/repositories/github-token-vault.js";
import { vaultGitConfig } from "../../server/features/repositories/github-vault-launch.js";
import { RepositoryStore } from "../../server/features/repositories/repository-store.js";
import { forwarderLimits } from "../../vault/forwarder.mjs";
import { startForwarder } from "../helpers/vault-forwarder-fixture.js";

const HOST = "git.corp.example";
const TOKEN = "ghp_abc";
const gitMissing =
  spawnSync("git", ["--version"]).status === 0 ? false : "git is not installed";
if (gitMissing) console.log(`# git door tests with git skipped: ${gitMissing}`);

function collector() {
  const lines = [];
  const add = (line) => lines.push(String(line));
  return { lines, warn: add, info: add, error: add };
}

function tracked(server) {
  const sockets = new Set();
  server.on("connection", (socket) => {
    sockets.add(socket);
    socket.once("close", () => sockets.delete(socket));
  });
  return () => {
    for (const socket of sockets) socket.destroy();
    return new Promise((resolve) => server.close(() => resolve()));
  };
}

const gitEnv = (home, extra = {}) => ({
  PATH: process.env.PATH,
  HOME: home,
  GIT_CONFIG_GLOBAL: "/dev/null",
  GIT_CONFIG_NOSYSTEM: "1",
  GIT_TERMINAL_PROMPT: "0",
  GIT_AUTHOR_NAME: "Test",
  GIT_AUTHOR_EMAIL: "test@example.invalid",
  GIT_COMMITTER_NAME: "Test",
  GIT_COMMITTER_EMAIL: "test@example.invalid",
  ...extra,
});

function run(command, args, { cwd, env }) {
  return new Promise((resolve) => {
    execFile(command, args, { cwd, env, maxBuffer: 16 << 20 }, (error, stdout, stderr) =>
      resolve({ code: error ? (error.code ?? 1) : 0, stdout, stderr }),
    );
  });
}

async function runOk(command, args, options) {
  const result = await run(command, args, options);
  assert.equal(result.code, 0, `${command} ${args.join(" ")}: ${result.stderr}`);
  return result.stdout.trim();
}

// Bare repositories under <root>/o: r (private), sub (private), super (private, with sub
// as a submodule at https://<HOST>/o/sub.git) and pub (public).
async function seedRepositories(root, home) {
  const env = gitEnv(home);
  const owner = path.join(root, "o");
  fs.mkdirSync(owner, { recursive: true });
  const work = fs.mkdtempSync(path.join(home, "seed-"));
  async function repository(name, files, extra = async () => {}) {
    const bare = path.join(owner, `${name}.git`);
    await runOk("git", ["init", "-q", "--bare", "-b", "main", bare], { env });
    const dir = path.join(work, name);
    await runOk("git", ["init", "-q", "-b", "main", dir], { env });
    for (const [file, text] of Object.entries(files))
      fs.writeFileSync(path.join(dir, file), text);
    await runOk("git", ["add", "."], { cwd: dir, env });
    await extra(dir);
    await runOk("git", ["commit", "-q", "-m", `seed ${name}`], { cwd: dir, env });
    await runOk("git", ["push", "-q", bare, "main"], { cwd: dir, env });
    return runOk("git", ["rev-parse", "HEAD"], { cwd: dir, env });
  }
  const sub = await repository("sub", { "x.txt": "sub\n" });
  await repository("r", { "a.txt": "a\n" });
  await repository("pub", { "p.txt": "public\n" });
  await repository(
    "super",
    {
      ".gitmodules": `[submodule "sub"]\n\tpath = sub\n\turl = https://${HOST}/o/sub.git\n`,
    },
    (dir) =>
      runOk("git", ["update-index", "--add", "--cacheinfo", `160000,${sub},sub`], {
        cwd: dir,
        env,
      }),
  );
}

// A fake GitHub on loopback http: git smart HTTP through `git http-backend` for the
// repositories under `root` (pub* readable without a token, pushes need the token; a
// wrong token is refused everywhere), and
// /hold (head and part of the body, then nothing), /cut (head and part of the body,
// then the connection ends) and /echo.
async function fakeGithub(t, root) {
  const fake = Object.assign(new EventEmitter(), {
    authorizations: new Set(),
    requests: [],
    rejectPost: false,
  });
  const server = http.createServer((req, res) => {
    req.on("error", () => {});
    res.on("error", () => {});
    const authorization = req.headers.authorization;
    if (authorization !== undefined) fake.authorizations.add(authorization);
    const entry = { method: req.method, url: req.url, authorization, req };
    fake.requests.push(entry);
    fake.emit("request", entry);
    const url = new URL(req.url, "http://fake");
    if (url.pathname === "/hold") {
      res.writeHead(200, { "content-length": "100" });
      res.write("partial");
      return fake.emit("held", entry);
    }
    if (url.pathname === "/cut") {
      res.writeHead(200, { "content-length": "1000" });
      return res.write("x".repeat(10), () => res.socket.destroy());
    }
    if (url.pathname === "/echo") {
      req.resume();
      return req.on("end", () => res.end("echo\n"));
    }
    const authorized = authorization === `Basic ${basicSecret(TOKEN)}`;
    const name = url.pathname.split("/")[2] ?? "";
    const push =
      url.searchParams.get("service") === "git-receive-pack" ||
      url.pathname.endsWith("/git-receive-pack");
    // As GitHub: a wrong token is refused even where no token is needed.
    if (
      (req.method === "POST" && fake.rejectPost) ||
      (authorization !== undefined && !authorized) ||
      (!authorized && (push || !name.startsWith("pub")))
    ) {
      req.resume();
      res.writeHead(401, { "www-authenticate": 'Basic realm="GitHub"' });
      return res.end("Bad credentials\n");
    }
    const env = {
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
      ...(authorized ? { REMOTE_USER: "octo" } : {}),
      ...(req.headers["content-length"]
        ? { CONTENT_LENGTH: req.headers["content-length"] }
        : {}),
      ...(req.headers["content-encoding"]
        ? { HTTP_CONTENT_ENCODING: req.headers["content-encoding"] }
        : {}),
      ...(req.headers["git-protocol"]
        ? { GIT_PROTOCOL: req.headers["git-protocol"] }
        : {}),
    };
    const cgi = spawn("git", ["http-backend"], { env });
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
  const close = tracked(server);
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  t.after(close);
  fake.port = server.address().port;
  fake.origin = `http://127.0.0.1:${fake.port}`;
  return fake;
}

// A Unix socket in front of the forwarder that counts its connections (one request each).
async function countingRelay(t, target) {
  const folder = fs.mkdtempSync("/tmp/apv-");
  const relay = { socket: path.join(folder, "c.sock"), requests: 0 };
  const server = net.createServer((client) => {
    relay.requests += 1;
    const upstream = net.connect(target);
    client.on("error", () => upstream.destroy());
    upstream.on("error", () => client.destroy());
    client.pipe(upstream).pipe(client);
  });
  const close = tracked(server);
  await new Promise((resolve) => server.listen(relay.socket, resolve));
  t.after(async () => {
    await close();
    fs.rmSync(folder, { recursive: true, force: true });
  });
  return relay;
}

/**
 * A broker with one connection `c1` to HOST whose records hold `token` (none stored with
 * `missing`), granted to the holder session:s1.
 */
async function setup(
  t,
  { token = TOKEN, limits, missing = false, own = false, doorLimits } = {},
) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "ap-gdoor-"));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const home = path.join(dir, "home");
  fs.mkdirSync(home);
  const reposRoot = path.join(dir, "repos");
  const fake = await fakeGithub(t, reposRoot);
  const forwarder = await startForwarder(t, limits ? { limits } : {});
  const relay = await countingRelay(t, forwarder.socket);
  const refs = {};
  for (const origin of githubOrigins(`https://${HOST}`)) {
    refs[origin] = randomUUID();
    if (!missing)
      forwarder.tokens.put({
        ref: refs[origin],
        kind: GITHUB_KIND,
        origin: fake.origin,
        placement: GITHUB_PLACEMENT,
        secret: basicSecret(token),
      });
  }
  const log = collector();
  const dataDir = path.join(dir, "data");
  const accessTokens = new AccessTokens({
    file: path.join(dataDir, "github-broker", "access.json"),
    log,
  });
  const repositories = {
    credential: (id) => {
      if (id !== "c1") throw new Error("not found");
      return { id, host: `https://${HOST}` };
    },
    secret: (id) => {
      if (id !== "c1") return null;
      return own ? { token: "ghp_file" } : { vaultRefs: refs };
    },
  };
  const routes = new BrokerRoutes({
    accessTokens,
    githubTokens: { refs: (id) => (id === "c1" && !own ? refs : null) },
    repositories,
  });
  // The fake GitHub stands in for every host the server would reach itself.
  const direct = { requests: [] };
  const directRequest = (options, callback) => {
    direct.requests.push({
      hostname: options.hostname,
      path: options.path,
      headers: options.headers,
    });
    return http.request(
      { ...options, protocol: "http:", hostname: "127.0.0.1", port: fake.port },
      callback,
    );
  };
  // How many forwarder requests followed the first rejected mark.
  let markedAt = null;
  const markRejected = routes.markRejected.bind(routes);
  routes.markRejected = (id) => {
    markedAt ??= relay.requests;
    markRejected(id);
  };
  // A short home keeps the gh sockets of session holders inside a test folder.
  const ghHome = fs.mkdtempSync("/tmp/apgh-");
  t.after(() => fs.rmSync(ghHome, { recursive: true, force: true }));
  const broker = new GithubBroker({
    dataDir,
    routes,
    accessTokens,
    forwarderSocket: relay.socket,
    directRequest,
    log,
    limits: doorLimits,
    home: ghHome,
  });
  const { port } = await broker.start();
  t.after(() => broker.close());
  const { token: access } = await broker.issue("session:s1", {
    hosts: { [HOST]: "c1" },
    sandboxed: false,
  });
  return {
    dir,
    home,
    reposRoot,
    fake,
    forwarder: {
      relay,
      get requestsAfterMark() {
        return markedAt === null ? null : relay.requests - markedAt;
      },
    },
    refs,
    log,
    dataDir,
    routes,
    direct,
    broker,
    port,
    access,
    caPem: fs.readFileSync(broker.caFile, "utf8"),
  };
}

function git(s, args, { cwd = s.home, config = [] } = {}) {
  const base = `http.https://${HOST}/`;
  const entries = [
    [`${base}.proxy`, `http://x:${s.access}@127.0.0.1:${s.port}`],
    [`${base}.sslCAInfo`, s.broker.caFile],
    [`${base}.proxyAuthMethod`, "basic"],
    ...config,
  ];
  const extra = { GIT_CONFIG_COUNT: String(entries.length) };
  entries.forEach(([key, value], index) => {
    extra[`GIT_CONFIG_KEY_${index}`] = key;
    extra[`GIT_CONFIG_VALUE_${index}`] = value;
  });
  return run("git", args, { cwd, env: gitEnv(s.home, extra) });
}

async function gitOk(s, args, options) {
  const result = await git(s, args, options);
  assert.equal(result.code, 0, `git ${args.join(" ")}: ${result.stderr}`);
  return result.stdout.trim();
}

// CONNECT on a raw socket: the status, the head and the socket after the head.
function connect(port, { target = `${HOST}:443`, token } = {}) {
  return new Promise((resolve, reject) => {
    const socket = net.connect(port, "127.0.0.1");
    socket.on("error", reject);
    let buffer = Buffer.alloc(0);
    const onData = (chunk) => {
      buffer = Buffer.concat([buffer, chunk]);
      const end = buffer.indexOf("\r\n\r\n");
      if (end < 0) return;
      socket.off("data", onData);
      socket.off("error", reject);
      socket.on("error", () => {});
      const head = buffer.subarray(0, end).toString();
      const [statusLine, ...lines] = head.split("\r\n");
      const headers = {};
      for (const line of lines) {
        const colon = line.indexOf(":");
        headers[line.slice(0, colon).toLowerCase()] = line.slice(colon + 1).trim();
      }
      resolve({ status: Number(statusLine.split(" ")[1]), headers, socket });
    };
    socket.on("data", onData);
    const auth =
      token === undefined
        ? ""
        : `Proxy-Authorization: Basic ${Buffer.from(`x:${token}`).toString("base64")}\r\n`;
    socket.write(`CONNECT ${target} HTTP/1.1\r\nHost: ${target}\r\n${auth}\r\n`);
  });
}

// A TLS connection through an established tunnel.
async function tunnel(t, s, { servername = HOST, ALPNProtocols = ["http/1.1"] } = {}) {
  const { status, socket } = await connect(s.port, { token: s.access });
  assert.equal(status, 200);
  const secure = tls.connect({
    socket,
    servername,
    ca: s.caPem,
    ALPNProtocols,
    rejectUnauthorized: servername === HOST,
  });
  t.after(() => secure.destroy());
  await once(secure, "secureConnect");
  return secure;
}

// Everything a TLS socket sends back after `text` until it closes.
function rawUntilClose(secure, text) {
  const chunks = [];
  secure.on("data", (chunk) => chunks.push(chunk));
  const closed = once(secure, "close").then(() => Buffer.concat(chunks).toString());
  secure.write(text);
  return closed;
}

// One request on a TLS socket: status, headers and body, or `complete: false` when the
// connection ended before the body did.
function send(secure, { method = "GET", path: target, headers = {}, body } = {}) {
  return new Promise((resolve, reject) => {
    const req = http.request(
      {
        createConnection: () => secure,
        method,
        path: target,
        headers: { host: HOST, ...headers },
      },
      (res) => {
        const chunks = [];
        res.on("data", (chunk) => chunks.push(chunk));
        res.on("error", () => {});
        res.once("close", () =>
          resolve({
            status: res.statusCode,
            headers: res.headers,
            body: Buffer.concat(chunks).toString(),
            complete: res.complete,
          }),
        );
      },
    );
    req.on("error", reject);
    req.end(body);
  });
}

test(
  "clone, fetch, push, shallow clone and a submodule on the same host work without any credential",
  { skip: gitMissing },
  async (t) => {
    const s = await setup(t);
    await seedRepositories(s.reposRoot, s.home);
    const remote = `https://${HOST}/o/r.git`;
    await gitOk(s, ["clone", "-q", remote, "a"]);
    await gitOk(s, ["clone", "-q", remote, "b"]);
    const a = path.join(s.home, "a");
    fs.writeFileSync(path.join(a, "b.txt"), "pushed\n");
    await gitOk(s, ["add", "b.txt"], { cwd: a });
    await gitOk(s, ["commit", "-q", "-m", "pushed"], { cwd: a });
    await gitOk(s, ["push", "-q", "origin", "main"], { cwd: a });
    const b = path.join(s.home, "b");
    await gitOk(s, ["fetch", "-q"], { cwd: b });
    assert.equal(
      await gitOk(s, ["rev-parse", "origin/main"], { cwd: b }),
      await gitOk(s, ["rev-parse", "HEAD"], { cwd: a }),
    );
    await gitOk(s, ["clone", "-q", "--depth", "1", remote, "shallow"]);
    assert.equal(
      await gitOk(s, ["rev-parse", "--is-shallow-repository"], {
        cwd: path.join(s.home, "shallow"),
      }),
      "true",
    );
    await gitOk(s, [
      "clone",
      "-q",
      "--recurse-submodules",
      `https://${HOST}/o/super.git`,
      "super",
    ]);
    assert.equal(
      fs.readFileSync(path.join(s.home, "super", "sub", "x.txt"), "utf8"),
      "sub\n",
    );
    assert.equal(s.routes.rejected("c1"), false);
    assert.deepEqual(s.direct.requests, []);
  },
);

test(
  "the fake GitHub saw only the Basic value, never the client's Authorization",
  { skip: gitMissing },
  async (t) => {
    const s = await setup(t);
    await seedRepositories(s.reposRoot, s.home);
    await gitOk(s, ["clone", "-q", `https://${HOST}/o/r.git`, "a"], {
      config: [["http.extraHeader", "Authorization: Bearer client-secret"]],
    });
    assert.deepEqual([...s.fake.authorizations], [`Basic ${basicSecret(TOKEN)}`]);
  },
);

test("CONNECT without Proxy-Authorization answers 407, with a wrong token 407", async (t) => {
  const s = await setup(t);
  for (const token of [undefined, "wrong", ""]) {
    const answer = await connect(s.port, { token });
    answer.socket.destroy();
    assert.equal(answer.status, 407);
    assert.match(answer.headers["proxy-authenticate"], /^Basic /);
    assert.equal(answer.headers.connection, "close");
  }
  assert.equal(s.fake.requests.length, 0);
});

test("CONNECT to a host that is not granted answers 403", async (t) => {
  const s = await setup(t);
  for (const target of ["github.com:443", "evil.example:443", `x.${HOST}:443`]) {
    const answer = await connect(s.port, { target, token: s.access });
    answer.socket.destroy();
    assert.equal(answer.status, 403, target);
  }
  // A grant for another holder's host does not route this holder.
  await s.broker.issue("session:s2", { hosts: { "github.com": "c1" }, sandboxed: false });
  const answer = await connect(s.port, { target: "github.com:443", token: s.access });
  answer.socket.destroy();
  assert.equal(answer.status, 403);
});

test("CONNECT to a port other than 443 answers 403", async (t) => {
  const s = await setup(t);
  for (const target of [`${HOST}:80`, `${HOST}:8443`, `${HOST}:0443`]) {
    const answer = await connect(s.port, { target, token: s.access });
    answer.socket.destroy();
    assert.equal(answer.status, 403, target);
  }
});

test("a Host header that names another host than the CONNECT target answers 421 and reaches nothing", async (t) => {
  const s = await setup(t);
  const secure = await tunnel(t, s);
  const answer = await send(secure, { path: "/echo", headers: { host: "github.com" } });
  assert.equal(answer.status, 421);
  // A TLS server name that differs from the CONNECT target is refused the same way.
  const other = await tunnel(t, s, { servername: "github.com" });
  assert.equal((await send(other, { path: "/echo" })).status, 421);
  assert.equal(s.fake.requests.length, 0);
  assert.equal(s.forwarder.relay.requests, 0);
  assert.deepEqual(s.direct.requests, []);
  // The port may be named.
  const third = await tunnel(t, s);
  const named = await send(third, { path: "/echo", headers: { host: `${HOST}:443` } });
  assert.equal(named.status, 200);
});

test("only http/1.1 is offered", async (t) => {
  const s = await setup(t);
  const secure = await tunnel(t, s, { ALPNProtocols: ["h2", "http/1.1"] });
  assert.equal(secure.alpnProtocol, "http/1.1");
  const { status, socket } = await connect(s.port, { token: s.access });
  assert.equal(status, 200);
  const h2 = tls.connect({
    socket,
    servername: HOST,
    ca: s.caPem,
    ALPNProtocols: ["h2"],
  });
  t.after(() => h2.destroy());
  const [error] = await once(h2, "error");
  assert.match(error.code, /ALPN|APPLICATION_PROTOCOL/);
});

test("busy answers 503, an unknown record 401 with a plain-text reason", async (t) => {
  const busyLimits = {
    ...forwarderLimits,
    kinds: { github: { ...forwarderLimits.kinds.github, maxRequests: 0 } },
  };
  const busy = await setup(t, { limits: busyLimits });
  const missing = await setup(t, { missing: true });
  for (const [s, status] of [
    [busy, 503],
    [missing, 401],
  ]) {
    const answer = await send(await tunnel(t, s), { path: "/echo" });
    assert.equal(answer.status, status);
    assert.match(answer.headers["content-type"], /^text\/plain/);
    assert.equal(answer.headers["agentpier-vault-error"], undefined);
    assert.match(answer.body, /^[^\n]+\n$/);
    assert.ok(!answer.body.includes(HOST));
    for (const ref of Object.values(s.refs)) assert.ok(!answer.body.includes(ref));
    assert.equal(s.fake.requests.length, 0);
    assert.equal(s.routes.rejected("c1"), false);
  }
  assert.deepEqual(
    Object.fromEntries(
      ["busy", "unknown-token", "timeout", "too-large", "bad-request"].map((code) => [
        code,
        vaultAnswer(code).status,
      ]),
    ),
    {
      busy: 503,
      "unknown-token": 401,
      timeout: 504,
      "too-large": 413,
      "bad-request": 400,
    },
  );
  for (const code of ["unreachable", "tls", "reflected"])
    assert.equal(vaultAnswer(code).status, 502);
});

test(
  "a 401 for info/refs marks the connection, is repeated without the token and the clone of a public repository succeeds",
  { skip: gitMissing },
  async (t) => {
    const s = await setup(t, { token: "ghp_bad" });
    await seedRepositories(s.reposRoot, s.home);
    await gitOk(s, ["clone", "-q", `https://${HOST}/o/pub.git`, "pub"]);
    assert.equal(fs.readFileSync(path.join(s.home, "pub", "p.txt"), "utf8"), "public\n");
    assert.equal(s.routes.rejected("c1"), true);
    assert.ok(s.direct.requests.length >= 2);
    assert.equal(s.direct.requests[0].headers.authorization, undefined);
    assert.match(s.direct.requests[0].path, /\/info\/refs\?service=git-upload-pack$/);
    assert.equal(s.direct.requests[0].hostname, HOST);
    assert.equal(s.forwarder.requestsAfterMark, 0);
    assert.equal(s.forwarder.relay.requests, 1);
    // The private repository answers as GitHub answers anonymous requests.
    const denied = await git(s, ["clone", "-q", `https://${HOST}/o/r.git`, "r"]);
    assert.notEqual(denied.code, 0);
    assert.equal(s.forwarder.requestsAfterMark, 0);
    assert.ok(
      s.fake.requests.slice(1).every((request) => request.authorization === undefined),
    );
  },
);

test("a 401 for a POST is passed on and not repeated", async (t) => {
  const s = await setup(t);
  s.fake.rejectPost = true;
  const answer = await send(await tunnel(t, s), {
    method: "POST",
    path: "/o/r.git/git-upload-pack",
    headers: { "content-type": "application/x-git-upload-pack-request" },
    body: "0000",
  });
  assert.equal(answer.status, 401);
  assert.equal(answer.body, "Bad credentials\n");
  assert.equal(answer.headers.connection, "close");
  assert.equal(s.fake.requests.length, 1);
  assert.equal(s.forwarder.relay.requests, 1);
  assert.deepEqual(s.direct.requests, []);
  assert.equal(s.routes.rejected("c1"), true);
});

test("a vault refusal of a request with a body ends the tunnel instead of reading the rest", async (t) => {
  const busyLimits = {
    ...forwarderLimits,
    kinds: { github: { ...forwarderLimits.kinds.github, maxRequests: 0 } },
  };
  const s = await setup(t, { limits: busyLimits });
  const secure = await tunnel(t, s);
  const closed = once(secure, "close");
  const answered = new Promise((resolve, reject) => {
    const req = http.request(
      {
        createConnection: () => secure,
        method: "POST",
        path: "/o/r.git/git-receive-pack",
        headers: { host: HOST, "content-length": "1000000" },
      },
      (res) => {
        res.resume();
        resolve(res);
      },
    );
    req.on("error", reject);
    // Most of the body never comes.
    req.write("0000");
  });
  const res = await answered;
  assert.equal(res.statusCode, 503);
  assert.equal(res.headers.connection, "close");
  await closed;
});

test("CONNECT to a host whose token is a file answers 403", async (t) => {
  const s = await setup(t, { own: true });
  assert.equal(s.routes.route(s.access, HOST).mode, "own");
  const answer = await connect(s.port, { token: s.access });
  answer.socket.destroy();
  assert.equal(answer.status, 403);
});

test("a tunnel without a TLS handshake or without a request head in time is closed", async (t) => {
  const s = await setup(t, { doorLimits: { handshakeMs: 500, headMs: 500 } });
  const silent = await connect(s.port, { token: s.access });
  assert.equal(silent.status, 200);
  t.after(() => silent.socket.destroy());
  await once(silent.socket, "close");
  // Part of a head, then nothing: a 408, then the end.
  const secure = await tunnel(t, s);
  const answer = await rawUntilClose(
    secure,
    `GET /echo HTTP/1.1\r\nHost: ${HOST}\r\nX-Slow: `,
  );
  assert.match(answer, /^(HTTP\/1\.1 408 |$)/);
  // A tunnel that never sends a head is closed as well.
  const silentTls = await tunnel(t, s);
  assert.match(await rawUntilClose(silentTls, ""), /^(HTTP\/1\.1 408 |$)/);
});

test("a kept-alive tunnel waits keepAliveMs for its next request, a slow head headMs", async (t) => {
  assert.equal(gitDoorLimits.keepAliveMs, 120_000);
  const s = await setup(t, { doorLimits: { headMs: 400, keepAliveMs: 2500 } });
  const secure = await tunnel(t, s);
  const keep = { connection: "keep-alive" };
  assert.equal((await send(secure, { path: "/echo", headers: keep })).status, 200);
  // Longer than the head deadline (and its check interval) before the next request.
  await new Promise((resolve) => setTimeout(resolve, 1200));
  assert.equal(secure.destroyed, false);
  const second = await send(secure, { path: "/echo", headers: keep });
  assert.equal(second.status, 200);
  assert.equal(second.body, "echo\n");
  // A next head that starts and never ends is closed long before keepAliveMs.
  const started = Date.now();
  await rawUntilClose(secure, `GET /echo HTTP/1.1\r\nHost: ${HOST}\r\nX-Slow: `);
  assert.ok(Date.now() - started < 2000, `closed after ${Date.now() - started} ms`);
  // A kept-alive tunnel nobody uses closes after keepAliveMs.
  const idle = await tunnel(t, s);
  assert.equal((await send(idle, { path: "/echo", headers: keep })).status, 200);
  const idleSince = Date.now();
  await once(idle, "close");
  assert.ok(Date.now() - idleSince >= 2000, `closed after ${Date.now() - idleSince} ms`);
});

test("a second request on a kept-alive tunnel for another host is refused and reaches nothing", async (t) => {
  const s = await setup(t);
  const secure = await tunnel(t, s);
  const keep = { connection: "keep-alive" };
  assert.equal((await send(secure, { path: "/echo", headers: keep })).status, 200);
  const before = { fake: s.fake.requests.length, relay: s.forwarder.relay.requests };
  const other = `Proxy-Authorization: Basic ${Buffer.from(`x:${s.access}`).toString("base64")}`;
  const answer = await rawUntilClose(
    secure,
    `GET /echo HTTP/1.1\r\nHost: other.example\r\n${other}\r\n\r\n`,
  );
  assert.match(answer, /^HTTP\/1\.1 421 /);
  assert.equal(s.fake.requests.length, before.fake);
  assert.equal(s.forwarder.relay.requests, before.relay);
  assert.deepEqual(s.direct.requests, []);
});

test("a request hidden behind a Content-Length and Transfer-Encoding conflict is never forwarded", async (t) => {
  const s = await setup(t);
  const secure = await tunnel(t, s);
  const keep = { connection: "keep-alive" };
  assert.equal((await send(secure, { path: "/echo", headers: keep })).status, 200);
  const before = { fake: s.fake.requests.length, relay: s.forwarder.relay.requests };
  const hidden = "GET /o/r.git/info/refs HTTP/1.1\r\nHost: other.example\r\n\r\n";
  const body = `0\r\n\r\n${hidden}`;
  const answer = await rawUntilClose(
    secure,
    `POST /echo HTTP/1.1\r\nHost: ${HOST}\r\nContent-Length: ${body.length}\r\n` +
      `Transfer-Encoding: chunked\r\n\r\n${body}`,
  );
  assert.match(answer, /^HTTP\/1\.1 400 /);
  assert.equal((answer.match(/HTTP\/1\.1 /g) ?? []).length, 1);
  assert.equal(s.fake.requests.length, before.fake);
  assert.equal(s.forwarder.relay.requests, before.relay);
  assert.deepEqual(s.direct.requests, []);
});

test("a holder has at most maxTunnels tunnels open; a further CONNECT answers 503", async (t) => {
  const s = await setup(t, { doorLimits: { maxTunnels: 2 } });
  const first = await connect(s.port, { token: s.access });
  const second = await connect(s.port, { token: s.access });
  t.after(() => [first, second].forEach((answer) => answer.socket.destroy()));
  assert.deepEqual([first.status, second.status], [200, 200]);
  const refused = await connect(s.port, { token: s.access });
  refused.socket.destroy();
  assert.equal(refused.status, 503);
  assert.equal(refused.headers.connection, "close");
  assert.match(refused.headers["content-type"], /^text\/plain/);
  // Another holder is not counted with this one.
  const { token: other } = await s.broker.issue("session:s2", {
    hosts: { [HOST]: "c1" },
    sandboxed: false,
  });
  const theirs = await connect(s.port, { token: other });
  theirs.socket.destroy();
  assert.equal(theirs.status, 200);
  // A closed tunnel frees its place once the broker saw it close.
  first.socket.destroy();
  let again;
  do {
    again?.socket.destroy();
    await new Promise((resolve) => setImmediate(resolve));
    again = await connect(s.port, { token: s.access });
  } while (again.status === 503);
  again.socket.destroy();
  assert.equal(again.status, 200);
});

test("a client that goes away ends the forwarder request", async (t) => {
  const oneAtOnce = {
    ...forwarderLimits,
    kinds: { github: { ...forwarderLimits.kinds.github, maxRequests: 1 } },
  };
  const s = await setup(t, { limits: oneAtOnce });
  const secure = await tunnel(t, s);
  const held = once(s.fake, "held");
  const pending = send(secure, { path: "/hold" }).catch(() => null);
  const [entry] = await held;
  const upstreamClosed = once(entry.req.socket, "close");
  secure.destroy();
  await upstreamClosed;
  await pending;
  // The forwarder's slot is free again (it is freed before the forwarder closes its
  // upstream connection): the next request is not refused as busy.
  const answer = await send(await tunnel(t, s), { path: "/echo" });
  assert.equal(answer.status, 200);
  assert.equal(answer.body, "echo\n");
});

test("the vault cutting the connection after the head ends the client connection", async (t) => {
  const s = await setup(t);
  const secure = await tunnel(t, s);
  const closed = once(secure, "close");
  const answer = await send(secure, { path: "/cut" });
  assert.equal(answer.status, 200);
  assert.equal(answer.complete, false);
  await closed;
});

test(
  "no log line holds the access token, the token or the Basic value",
  { skip: gitMissing },
  async (t) => {
    const s = await setup(t, { token: "ghp_bad" });
    await seedRepositories(s.reposRoot, s.home);
    await gitOk(s, ["clone", "-q", `https://${HOST}/o/pub.git`, "pub"]);
    (await connect(s.port, { token: "wrong" })).socket.destroy();
    const missing = await setup(t, { missing: true });
    await send(await tunnel(t, missing), { path: "/echo" });
    const lines = [...s.log.lines, ...missing.log.lines];
    assert.ok(lines.length >= 2, lines.join("\n"));
    const secrets = [
      s.access,
      missing.access,
      "ghp_bad",
      TOKEN,
      basicSecret("ghp_bad"),
      basicSecret(TOKEN),
      Buffer.from(`x:${s.access}`).toString("base64"),
      ...Object.values(s.refs),
      ...Object.values(missing.refs),
    ];
    for (const line of lines)
      for (const secret of secrets) assert.ok(!line.includes(secret), line);
    assert.ok(lines.some((line) => line.includes(HOST) && line.includes("session")));
  },
);

test("the port is kept across a restart and replaced when taken", async (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "ap-gport-"));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const ghHome = fs.mkdtempSync("/tmp/apgh-");
  t.after(() => fs.rmSync(ghHome, { recursive: true, force: true }));
  const log = collector();
  const make = () => {
    const accessTokens = new AccessTokens({
      file: path.join(dir, "github-broker", "access.json"),
      log,
    });
    const routes = new BrokerRoutes({
      accessTokens,
      githubTokens: { refs: () => null },
      repositories: { credential: () => null, secret: () => null },
    });
    const broker = new GithubBroker({
      dataDir: dir,
      routes,
      accessTokens,
      forwarderSocket: null,
      log,
      home: ghHome,
    });
    t.after(() => broker.close());
    return broker;
  };
  const first = make();
  const { port } = await first.start();
  assert.ok(port > 0);
  assert.equal(first.port, port);
  const { token } = await first.issue("session:s1", { hosts: {}, sandboxed: false });
  await first.close();
  const second = make();
  assert.equal((await second.start()).port, port);
  // Access tokens survive the restart.
  assert.equal(
    (await second.issue("session:s1", { hosts: {}, sandboxed: false })).token,
    token,
  );
  await second.close();
  const taker = net.createServer();
  await new Promise((resolve) => taker.listen(port, "127.0.0.1", resolve));
  t.after(() => new Promise((resolve) => taker.close(resolve)));
  const third = make();
  const moved = (await third.start()).port;
  assert.notEqual(moved, port);
  assert.equal(log.lines.length, 1);
  assert.match(log.lines[0], /EADDRINUSE/);
  assert.ok(!log.lines[0].includes(token));
  const state = JSON.parse(
    fs.readFileSync(path.join(dir, "github-broker", "state.json"), "utf8"),
  );
  assert.equal(state.port, moved);
  // The broker listens on loopback only.
  const listening = await new Promise((resolve) => {
    const probe = net.connect(moved, "127.0.0.1", () => {
      probe.destroy();
      resolve(true);
    });
    probe.on("error", () => resolve(false));
  });
  assert.equal(listening, true);
});

test("the wiring builds and starts the broker in vault mode only, before the move", async (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "ap-gwire-"));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const repositories = new RepositoryStore({ dataDir: dir, home: dir });
  t.after(() => repositories.close());
  const services = (mode) => ({
    config: { dataDir: dir },
    repositories,
    sshVault: {
      tokenBackend: { mode, fileReasonFor: () => null, probe: async () => ({}) },
    },
    sshManagement: { store: { keyBackend: { agentSocket: "/tmp/apv-x/a.sock" } } },
  });
  const files = services("file");
  wireGithubVault(files, { log: collector() });
  assert.equal(files.githubBroker, undefined);
  const vault = services("vault");
  // A short home keeps the gh sockets in a test folder; the broker sends nothing itself.
  const home = fs.mkdtempSync("/tmp/apgh-");
  t.after(() => fs.rmSync(home, { recursive: true, force: true }));
  const { move } = wireGithubVault(vault, {
    log: collector(),
    brokerSeams: {
      home,
      directRequest: () => {
        throw new Error("the GitHub broker sends no request in this test");
      },
    },
  });
  const broker = vault.githubBroker;
  assert.ok(broker instanceof GithubBroker);
  t.after(() => broker.close());
  assert.equal(broker.port, null);
  assert.deepEqual(await move(), { moved: 0, left: 0 });
  assert.ok(broker.port > 0);
  assert.ok(fs.existsSync(path.join(dir, "github-broker", "ca.pem")));
});

test("a broker that could not start is tried again a bounded number of times", async (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "ap-gretry-"));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const repositories = new RepositoryStore({ dataDir: dir, home: dir });
  t.after(() => repositories.close());
  const home = fs.mkdtempSync("/tmp/apgh-");
  t.after(() => fs.rmSync(home, { recursive: true, force: true }));
  const wire = (startRetryMs, github) => {
    const services = {
      config: { dataDir: dir },
      repositories,
      github,
      sshVault: {
        tokenBackend: {
          mode: "vault",
          fileReasonFor: () => null,
          probe: async () => ({}),
        },
      },
      sshManagement: { store: { keyBackend: { agentSocket: "/tmp/apv-x/a.sock" } } },
    };
    const log = collector();
    const { move } = wireGithubVault(services, {
      log,
      startRetryMs,
      brokerSeams: {
        home,
        directRequest: () => {
          throw new Error("the GitHub broker sends no request in this test");
        },
      },
    });
    const broker = services.githubBroker;
    t.after(() => broker.close());
    return { move, broker, log };
  };
  const failing = (broker, times) => {
    const start = broker.start.bind(broker);
    let calls = 0;
    broker.start = () => {
      calls += 1;
      if (calls <= times)
        return Promise.reject(Object.assign(new Error("no"), { code: "EMFILE" }));
      return start();
    };
    return () => calls;
  };
  // Fails at the server's start and at the first retry, listens at the second; the
  // folders are then written again to name it.
  const github = { directory: path.join(dir, "github-sessions") };
  const synced = new Promise((resolve) => {
    let count = 0;
    github.sync = async () => {
      count += 1;
      if (count === 2) resolve();
    };
  });
  const late = wire([5, 5, 5], github);
  const calls = failing(late.broker, 2);
  await late.move();
  assert.equal(late.broker.port, null);
  await synced;
  assert.equal(calls(), 3);
  assert.ok(late.broker.port > 0);
  assert.equal(late.log.lines.filter((line) => /could not start/.test(line)).length, 2);
  // A broker that never starts is tried as often as there are delays, then no more.
  const never = wire([5, 5], {
    directory: path.join(dir, "github-sessions"),
    sync: async () => {},
  });
  const tries = failing(never.broker, Infinity);
  const third = new Promise((resolve) => {
    const start = never.broker.start;
    never.broker.start = () => {
      const answer = start();
      if (tries() === 3) setTimeout(resolve, 50);
      return answer;
    };
  });
  await never.move();
  await third;
  assert.equal(tries(), 3);
  assert.equal(never.broker.port, null);
  // A closed broker is not started again.
  await never.broker.close();
  await assert.rejects(GithubBroker.prototype.start.call(never.broker), {
    code: "GITHUB_BROKER_CLOSED",
  });
});

// git as a session runs it: the configuration vaultGitConfig builds for the session, a
// global configuration (a temporary file, never the user's) whose credential helper logs
// every call, and a GIT_ASKPASS that records being asked. No terminal-prompt switch: a
// prompt git would show in the agent's pane reaches the askpass script instead.
function sessionGit(t, s, args) {
  const spy = fs.mkdtempSync(path.join(s.dir, "spy-"));
  const helperLog = path.join(spy, "helper.log");
  const askpassLog = path.join(spy, "askpass.log");
  const helper = path.join(spy, "helper.sh");
  const askpass = path.join(spy, "askpass.sh");
  fs.writeFileSync(
    helper,
    `#!/bin/sh\n{ echo "op=$1"; cat; echo ---; } >> '${helperLog}'\n`,
    {
      mode: 0o700,
    },
  );
  fs.writeFileSync(askpass, `#!/bin/sh\necho asked >> '${askpassLog}'\necho nobody\n`, {
    mode: 0o700,
  });
  const globalConfig = path.join(spy, "gitconfig");
  fs.writeFileSync(globalConfig, `[credential]\n\thelper = ${helper}\n`);
  const entries = vaultGitConfig([HOST], {
    port: s.port,
    token: s.access,
    caFile: s.broker.caFile,
  });
  const env = gitEnv(s.home, {
    GIT_CONFIG_GLOBAL: globalConfig,
    GIT_ASKPASS: askpass,
    GIT_CONFIG_COUNT: String(entries.length),
  });
  delete env.GIT_TERMINAL_PROMPT;
  entries.forEach(([key, value], index) => {
    env[`GIT_CONFIG_KEY_${index}`] = key;
    env[`GIT_CONFIG_VALUE_${index}`] = value;
  });
  const read = (file) => (fs.existsSync(file) ? fs.readFileSync(file, "utf8") : "");
  return run("git", args, { cwd: s.home, env }).then((result) => ({
    ...result,
    helperLog: read(helperLog),
    asked: read(askpassLog),
  }));
}

test(
  "a session's git never hands the access token to the owner's credential helper",
  { skip: gitMissing },
  async (t) => {
    const s = await setup(t);
    await seedRepositories(s.reposRoot, s.home);
    const result = await sessionGit(t, s, ["ls-remote", `https://${HOST}/o/r.git`]);
    assert.equal(result.code, 0, result.stderr);
    assert.match(result.stdout, /refs\/heads\/main/);
    // Neither `store` nor `get` for the proxy (or anything else) reached the helper.
    assert.equal(result.helperLog, "");
    assert.equal(result.asked, "");
  },
);

test(
  "a 401 through the door ends a session's git at once with the quit helper",
  { skip: gitMissing },
  async (t) => {
    const s = await setup(t, { token: "ghp_bad" });
    await seedRepositories(s.reposRoot, s.home);
    const result = await sessionGit(t, s, ["ls-remote", `https://${HOST}/o/r.git`]);
    assert.notEqual(result.code, 0);
    assert.match(result.stderr, /told us to quit/);
    assert.equal(result.asked, "", "git asked for a user name");
    assert.equal(result.helperLog, "");
    assert.ok(!result.stderr.includes(s.access));
  },
);

test(
  "under a rejected mark a session's git still reads a public repository",
  { skip: gitMissing },
  async (t) => {
    const s = await setup(t, { token: "ghp_bad" });
    await seedRepositories(s.reposRoot, s.home);
    const result = await sessionGit(t, s, ["ls-remote", `https://${HOST}/o/pub.git`]);
    assert.equal(result.code, 0, result.stderr);
    assert.match(result.stdout, /refs\/heads\/main/);
    assert.equal(s.routes.rejected("c1"), true);
    assert.equal(result.asked, "");
    assert.equal(result.helperLog, "");
  },
);
