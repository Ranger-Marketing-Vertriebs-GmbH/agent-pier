// The gh door of the GitHub broker: plain HTTP/1.1 over the holder's Unix socket, as gh
// sends it with `http_unix_socket`, through the real vault forwarder to a loopback fake
// GitHub. Hosts the server would reach itself go to the same fake through the
// `directRequest` seam; nothing leaves the machine.
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { randomUUID } from "node:crypto";
import { once } from "node:events";
import fs from "node:fs";
import http from "node:http";
import net from "node:net";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { AccessTokens } from "../../server/features/github-broker/access-tokens.js";
import { BrokerRoutes } from "../../server/features/github-broker/broker-routes.js";
import { GITHUB_DOWNLOAD_HOSTS } from "../../server/features/github-broker/gh-door.js";
import { GithubBroker } from "../../server/features/github-broker/github-broker.js";
import {
  basicSecret,
  GITHUB_KIND,
  GITHUB_PLACEMENT,
  githubOrigins,
} from "../../server/features/repositories/github-token-vault.js";
import { ghSocketLocation } from "../../server/features/repositories/github-vault-launch.js";
import { startForwarder } from "../helpers/vault-forwarder-fixture.js";

const TOKEN = "ghp_abc";
const FILE_TOKEN = "ghp_file";
const GRANTS = { hosts: { "github.com": "c1" }, sandboxed: false };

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

// A fake GitHub that records every request. `/redirect` answers 302, `/unauth` 401,
// `/hang` never answers, `/stall` stops after part of its answer, `/upload` answers once
// the body has ended.
async function fakeGithub(t) {
  const fake = { requests: [] };
  const server = http.createServer((req, res) => {
    req.resume();
    const entry = { method: req.method, url: req.url, headers: req.headers };
    fake.requests.push(entry);
    if (req.url === "/hang") return;
    if (req.url === "/stall") {
      res.writeHead(200, { "content-length": "100" });
      return res.write("partial");
    }
    if (req.url === "/upload") return req.on("end", () => res.end("uploaded\n"));
    if (req.url === "/redirect") {
      res.writeHead(302, {
        location: "https://release-assets.githubusercontent.com/asset?sig=x",
      });
      return res.end();
    }
    if (req.url === "/unauth") {
      res.writeHead(401, { "content-type": "application/json" });
      return res.end('{"message":"Bad credentials"}\n');
    }
    res.writeHead(200, { "content-type": "application/json" });
    res.end('{"login":"octo"}\n');
  });
  const close = tracked(server);
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  t.after(close);
  fake.port = server.address().port;
  fake.origin = `http://127.0.0.1:${fake.port}`;
  // Requests that came through the vault (the forwarder adds the Basic value).
  fake.forwarded = () => fake.requests.filter((r) => !r.headers["x-test-direct"]);
  return fake;
}

/**
 * A broker with connection c1 to github.com (records in the vault, or a file token with
 * `own`); `issued` holders get their sockets. Home and data dir are temp folders.
 */
async function setup(t, { own = false, dataDir, home, ghLimits, missingOrigin } = {}) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "ap-ghdoor-"));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  // A short home keeps the sockets inside a test folder (not the /tmp fallback).
  home ??= fs.mkdtempSync("/tmp/apgh-");
  t.after(() => fs.rmSync(home, { recursive: true, force: true }));
  dataDir ??= path.join(dir, "data");
  const fake = await fakeGithub(t);
  const forwarder = await startForwarder(t);
  const refs = {};
  for (const origin of githubOrigins("https://github.com")) {
    refs[origin] = randomUUID();
    forwarder.tokens.put({
      ref: refs[origin],
      kind: GITHUB_KIND,
      origin: fake.origin,
      placement: GITHUB_PLACEMENT,
      secret: basicSecret(TOKEN),
    });
  }
  const repositories = {
    credential: (id) => {
      if (id !== "c1") throw new Error("not found");
      return { id, host: "https://github.com" };
    },
    secret: (id) =>
      id !== "c1" ? null : own ? { token: FILE_TOKEN } : { vaultRefs: refs },
  };
  const direct = { requests: [] };
  const directRequest = (options, callback) => {
    direct.requests.push({
      hostname: options.hostname,
      port: options.port,
      path: options.path,
      headers: { ...options.headers },
    });
    return http.request(
      {
        ...options,
        protocol: "http:",
        hostname: "127.0.0.1",
        port: fake.port,
        headers: { ...options.headers, "x-test-direct": "1" },
      },
      callback,
    );
  };
  const log = collector();
  const make = () => {
    const accessTokens = new AccessTokens({
      file: path.join(dataDir, "github-broker", "access.json"),
      log,
    });
    const routes = new BrokerRoutes({
      accessTokens,
      githubTokens: {
        refs: (id) => {
          if (id !== "c1" || own) return null;
          const kept = { ...refs };
          delete kept[missingOrigin];
          return kept;
        },
      },
      repositories,
    });
    const broker = new GithubBroker({
      dataDir,
      routes,
      accessTokens,
      forwarderSocket: forwarder.socket,
      directRequest,
      log,
      home,
      ghLimits,
    });
    t.after(() => broker.close());
    return { broker, routes };
  };
  const { broker, routes } = make();
  await broker.start();
  const { token, socket } = await broker.issue("session:s1", GRANTS);
  return { dir, home, dataDir, fake, direct, log, make, broker, routes, token, socket };
}

/** One request over the Unix socket as gh sends it; `{ status, headers, body }`. */
function overSocket(socket, { method = "GET", host, path: target, headers = {} }) {
  return new Promise((resolve, reject) => {
    const req = http.request(
      { socketPath: socket, method, path: target, headers: { host, ...headers } },
      (res) => {
        const chunks = [];
        res.on("data", (chunk) => chunks.push(chunk));
        res.on("end", () =>
          resolve({
            status: res.statusCode,
            headers: res.headers,
            body: Buffer.concat(chunks).toString("utf8"),
          }),
        );
      },
    );
    req.on("error", reject);
    req.end();
  });
}

/** Raw bytes over the socket; resolves `{ text, ms }` when the server closed it. */
function untilClosed(socket, bytes = "") {
  return new Promise((resolve) => {
    const started = Date.now();
    const client = net.connect(socket, () => bytes && client.write(bytes));
    let text = "";
    client.on("data", (chunk) => (text += chunk));
    client.on("error", () => {});
    client.on("close", () => resolve({ text, ms: Date.now() - started, client }));
  });
}

function assertNoSecrets(s, answers = []) {
  for (const text of [...s.log.lines, ...answers.map((a) => a.body)]) {
    for (const secret of [s.token, TOKEN, basicSecret(TOKEN)])
      assert.ok(!text.includes(secret), "no token in a log line or an answer");
  }
}

test("a granted host goes through the forwarder with the record of its origin", async (t) => {
  const s = await setup(t);
  const answer = await overSocket(s.socket, {
    host: "api.github.com",
    path: "/user",
    headers: { authorization: `token ${s.token}`, cookie: "a=b" },
  });
  assert.equal(answer.status, 200);
  assert.match(answer.body, /octo/);
  const [seen] = s.fake.forwarded();
  assert.equal(seen.url, "/user");
  assert.equal(seen.headers.authorization, `Basic ${basicSecret(TOKEN)}`);
  assert.equal(seen.headers.cookie, undefined);
  assert.equal(s.direct.requests.length, 0);
  assertNoSecrets(s, [answer]);
});

test("a 302 of a granted host is passed on with its Location", async (t) => {
  const s = await setup(t);
  const answer = await overSocket(s.socket, {
    host: "api.github.com",
    path: "/redirect",
    headers: { authorization: `token ${s.token}` },
  });
  assert.equal(answer.status, 302);
  assert.equal(
    answer.headers.location,
    "https://release-assets.githubusercontent.com/asset?sig=x",
  );
});

test("another host is passed on without Authorization or Cookie", async (t) => {
  const s = await setup(t);
  const answer = await overSocket(s.socket, {
    host: "release-assets.githubusercontent.com",
    path: "/asset?sig=x",
    headers: { authorization: `token ${s.token}`, cookie: "session=1" },
  });
  assert.equal(answer.status, 200);
  assert.equal(s.direct.requests.length, 1);
  const [sent] = s.direct.requests;
  assert.equal(sent.hostname, "release-assets.githubusercontent.com");
  assert.equal(sent.port, 443);
  assert.equal(sent.path, "/asset?sig=x");
  assert.equal(sent.headers.authorization, undefined);
  assert.equal(sent.headers.cookie, undefined);
  assert.equal(s.fake.forwarded().length, 0);
  // A holder that is not sandboxed reaches any host.
  const other = await overSocket(s.socket, { host: "example.com:443", path: "/" });
  assert.equal(other.status, 200);
  assert.equal(s.direct.requests[1].hostname, "example.com");
});

test("a wrong or missing access token answers 401 for a granted host and is still dropped for other hosts", async (t) => {
  const s = await setup(t);
  // Another holder's valid token does not open this holder's socket either.
  const { token: foreign } = await s.broker.issue("agent:a1", GRANTS);
  const answers = [];
  for (const headers of [
    {},
    { authorization: "token wrong" },
    { authorization: `token ${foreign}` },
    { authorization: `Basic ${basicSecret(s.token)}` },
  ]) {
    const answer = await overSocket(s.socket, {
      host: "api.github.com",
      path: "/user",
      headers,
    });
    assert.equal(answer.status, 401);
    answers.push(answer);
  }
  assert.equal(s.fake.requests.length, 0);
  const other = await overSocket(s.socket, {
    host: "codeload.github.com",
    path: "/x.tar.gz",
    headers: { authorization: "token wrong" },
  });
  assert.equal(other.status, 200);
  assert.equal(s.direct.requests[0].headers.authorization, undefined);
  assertNoSecrets(s, answers);
});

test("a sandboxed holder reaches granted hosts and GITHUB_DOWNLOAD_HOSTS only; anything else answers 403", async (t) => {
  const s = await setup(t);
  const { token, socket } = await s.broker.issue("session:sandboxed", {
    ...GRANTS,
    sandboxed: true,
  });
  const granted = await overSocket(socket, {
    host: "api.github.com",
    path: "/user",
    headers: { authorization: `token ${token}` },
  });
  assert.equal(granted.status, 200);
  for (const host of GITHUB_DOWNLOAD_HOSTS) {
    const answer = await overSocket(socket, { host, path: "/x" });
    assert.equal(answer.status, 200, host);
  }
  const refused = await overSocket(socket, { host: "example.com", path: "/" });
  assert.equal(refused.status, 403);
  assert.deepEqual(
    s.direct.requests.map((r) => r.hostname),
    GITHUB_DOWNLOAD_HOSTS,
  );
});

test("a Host that is an IP literal, localhost, another port or no DNS name answers 403", async (t) => {
  const s = await setup(t);
  for (const host of [
    "127.0.0.1",
    "127.1",
    "0x7f.0.0.1",
    "2130706433",
    "[::1]",
    "localhost",
    "api.localhost",
    "api.github.com:8443",
    "example.com:80",
    "intranet",
    "user@example.com",
  ]) {
    const answer = await overSocket(s.socket, {
      host,
      path: "/",
      headers: { authorization: `token ${s.token}` },
    });
    assert.equal(answer.status, 403, host);
  }
  assert.equal(s.direct.requests.length, 0);
  assert.equal(s.fake.requests.length, 0);
});

test("a host whose connection is a file keeps the caller's Authorization only and goes direct", async (t) => {
  const s = await setup(t, { own: true });
  const answer = await overSocket(s.socket, {
    host: "api.github.com",
    path: "/user",
    headers: { authorization: `token ${FILE_TOKEN}`, cookie: "a=b" },
  });
  assert.equal(answer.status, 200);
  assert.equal(s.direct.requests.length, 1);
  assert.equal(s.direct.requests[0].hostname, "api.github.com");
  assert.equal(s.direct.requests[0].headers.authorization, `token ${FILE_TOKEN}`);
  assert.equal(s.direct.requests[0].headers.cookie, undefined);
  assert.equal(s.fake.forwarded().length, 0);
  // A sandboxed holder is served on its granted host as well.
  const sandboxed = await s.broker.issue("agent:sandboxed", {
    ...GRANTS,
    sandboxed: true,
  });
  const again = await overSocket(sandboxed.socket, {
    host: "api.github.com",
    path: "/user",
    headers: { authorization: `token ${FILE_TOKEN}` },
  });
  assert.equal(again.status, 200);
  assert.equal(s.direct.requests[1].headers.authorization, `token ${FILE_TOKEN}`);
});

test("GitHub's 401 is passed on and sets no mark", async (t) => {
  const s = await setup(t);
  const request = () =>
    overSocket(s.socket, {
      host: "api.github.com",
      path: "/unauth",
      headers: { authorization: `token ${s.token}` },
    });
  const answer = await request();
  assert.equal(answer.status, 401);
  assert.match(answer.body, /Bad credentials/);
  assert.equal(s.routes.rejected("c1"), false);
  // A mark the git door set does not make gh go anonymous: it still uses the vault.
  s.routes.markRejected("c1");
  assert.equal((await request()).status, 401);
  assert.equal(s.fake.forwarded().length, 2);
  assert.equal(s.direct.requests.length, 0);
  assert.equal(s.fake.requests[1].headers.authorization, `Basic ${basicSecret(TOKEN)}`);
});

test("sockets are 0600 in 0700 folders; revoke closes and unlinks the socket", async (t) => {
  const s = await setup(t);
  assert.equal(s.socket, ghSocketLocation(s.dataDir, "session:s1", { home: s.home }));
  assert.ok(s.socket.startsWith(path.join(s.home, ".agentpier-gh") + path.sep));
  assert.equal(fs.statSync(s.socket).mode & 0o777, 0o600);
  for (const folder of [path.dirname(s.socket), path.dirname(path.dirname(s.socket))])
    assert.equal(fs.statSync(folder).mode & 0o777, 0o700);
  // Holders other than sessions and agents get no socket.
  assert.equal((await s.broker.issue("server", GRANTS)).socket, null);
  assert.equal(await s.broker.revoke("session:s1"), true);
  assert.equal(fs.existsSync(s.socket), false);
  const kept = await s.broker.issue("agent:keep", GRANTS);
  const dropped = await s.broker.issue("agent:drop", GRANTS);
  assert.equal(await s.broker.retain((holder) => holder !== "agent:drop"), 1);
  assert.equal(fs.existsSync(dropped.socket), false);
  assert.equal(fs.existsSync(kept.socket), true);
});

test("after a restart the same socket path answers again", async (t) => {
  const s = await setup(t);
  await s.broker.close();
  assert.equal(fs.existsSync(s.socket), false);
  // A socket file left by a process that died while listening is replaced.
  const child = spawn(process.execPath, [
    "-e",
    "require('net').createServer().listen(process.argv[1], () => process.kill(process.pid, 'SIGKILL'))",
    s.socket,
  ]);
  await once(child, "exit");
  assert.equal(fs.lstatSync(s.socket).isSocket(), true);
  const { broker } = s.make();
  await broker.start();
  const answer = await overSocket(s.socket, {
    host: "api.github.com",
    path: "/user",
    headers: { authorization: `token ${s.token}` },
  });
  assert.equal(answer.status, 200);
  assert.equal(fs.statSync(s.socket).mode & 0o777, 0o600);
});

test("the socket path stays under 104 bytes for a long data directory", async (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "ap-ghlong-"));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const dataDir = path.join(dir, "a".repeat(120), "b".repeat(120));
  const longHome = path.join(dir, "home-".repeat(10));
  fs.mkdirSync(longHome, { recursive: true });
  const location = ghSocketLocation(dataDir, "session:s1", { home: longHome });
  assert.ok(Buffer.byteLength(location) < 104, location);
  assert.match(location, /^\/tmp\/agentpier-gh-[^/]+-[0-9a-f]{20}\/[0-9a-f]{16}\.sock$/);
  t.after(() => fs.rmSync(path.dirname(location), { recursive: true, force: true }));
  // A short home keeps the home layout, whatever the data directory's length.
  const short = ghSocketLocation(dataDir, "session:s1", { home: "/h" });
  assert.match(short, /^\/h\/\.agentpier-gh\/[0-9a-f]{8}\/[0-9a-f]{16}\.sock$/);
  // The broker listens at the fallback path.
  const s = await setup(t, { dataDir, home: longHome });
  assert.equal(s.socket, location);
  const answer = await overSocket(s.socket, {
    host: "api.github.com",
    path: "/user",
    headers: { authorization: `token ${s.token}` },
  });
  assert.equal(answer.status, 200);
  assert.equal(fs.statSync(path.dirname(location)).mode & 0o777, 0o700);
});

test("Proxy-Authorization never reaches an upstream on any path", async (t) => {
  const vault = await setup(t);
  const own = await setup(t, { own: true });
  const proxy = { "proxy-authorization": "Basic eDp5" };
  for (const [s, host, authorization] of [
    [vault, "api.github.com", `token ${vault.token}`],
    [vault, "codeload.github.com", undefined],
    [own, "api.github.com", `token ${FILE_TOKEN}`],
  ]) {
    const answer = await overSocket(s.socket, {
      host,
      path: "/user",
      headers: { ...proxy, ...(authorization ? { authorization } : {}) },
    });
    assert.equal(answer.status, 200, host);
  }
  for (const s of [vault, own]) {
    assert.ok(s.fake.requests.length > 0);
    for (const seen of s.fake.requests)
      assert.equal(seen.headers["proxy-authorization"], undefined);
  }
});

test("an absolute-form target or a Host with a trailing dot is refused and nothing is sent", async (t) => {
  const s = await setup(t);
  const absolute = await overSocket(s.socket, {
    host: "other.example",
    path: "https://other.example/x",
  });
  assert.equal(absolute.status, 405);
  for (const host of ["api.github.com.", "example.com."]) {
    const answer = await overSocket(s.socket, {
      host,
      path: "/user",
      headers: { authorization: `token ${s.token}` },
    });
    assert.equal(answer.status, 403, host);
  }
  assert.equal(s.fake.requests.length, 0);
  assert.equal(s.direct.requests.length, 0);
});

test("a granted host without a usable record answers 502 and sends nothing", async (t) => {
  const s = await setup(t, { missingOrigin: "https://api.github.com" });
  const answer = await overSocket(s.socket, {
    host: "api.github.com",
    path: "/user",
    headers: { authorization: `token ${s.token}` },
  });
  assert.equal(answer.status, 502);
  assert.doesNotMatch(answer.body, /github/);
  assert.equal(s.fake.requests.length, 0);
  assert.equal(s.direct.requests.length, 0);
  // The connection's other hosts still go through the vault.
  const other = await overSocket(s.socket, {
    host: "github.com",
    path: "/user",
    headers: { authorization: `token ${s.token}` },
  });
  assert.equal(other.status, 200);
  // A sandboxed holder gets the same answer.
  const sandboxed = await s.broker.issue("agent:sandboxed", {
    ...GRANTS,
    sandboxed: true,
  });
  const refused = await overSocket(sandboxed.socket, {
    host: "api.github.com",
    path: "/user",
    headers: { authorization: `token ${sandboxed.token}` },
  });
  assert.equal(refused.status, 502);
  assert.equal(s.direct.requests.length, 0);
});

test("a gh socket takes at most maxConnections connections", async (t) => {
  const s = await setup(t, { ghLimits: { maxConnections: 2 } });
  const open = [net.connect(s.socket), net.connect(s.socket)];
  await Promise.all(open.map((client) => once(client, "connect")));
  t.after(() => open.forEach((client) => client.destroy()));
  const third = await untilClosed(s.socket);
  assert.equal(third.text, "");
  assert.ok(open.every((client) => !client.destroyed));
  for (const client of open) client.destroy();
  await Promise.all(open.map((client) => once(client, "close")));
  // Freed places are taken again.
  const answer = await overSocket(s.socket, { host: "codeload.github.com", path: "/x" });
  assert.equal(answer.status, 200);
});

test("a request head must be complete in time, and an idle connection is closed", async (t) => {
  const s = await setup(t, {
    ghLimits: { headMs: 100, idleMs: 300, direct: { headMs: 5000, idleMs: 5000 } },
  });
  const silent = await untilClosed(s.socket);
  assert.match(silent.text, /^HTTP\/1\.1 408/);
  const partial = await untilClosed(s.socket, "GET /x HTTP/1.1\r\nHost: example.com\r\n");
  assert.match(partial.text, /^HTTP\/1\.1 408/);
  assert.equal(s.direct.requests.length, 0);
  // A body that stops arriving: the connection is closed after idleMs and the upstream
  // request ends with it.
  const stalled = await untilClosed(
    s.socket,
    "POST /upload HTTP/1.1\r\nHost: example.com\r\nContent-Length: 10\r\n\r\nx",
  );
  assert.equal(stalled.text, "");
  assert.ok(stalled.ms >= 250, `closed after ${stalled.ms} ms`);
  assert.equal(s.direct.requests.length, 1);
});

test("a kept-alive connection outlives the head deadline and closes after keepAliveMs", async (t) => {
  const s = await setup(t, { ghLimits: { headMs: 500, keepAliveMs: 1500 } });
  const client = net.connect(s.socket);
  t.after(() => client.destroy());
  const closed = new Promise((resolve) => {
    let text = "";
    let answeredAt = null;
    client.on("error", () => {});
    client.on("data", (chunk) => {
      text += chunk;
      if (answeredAt === null && /octo/.test(text)) answeredAt = Date.now();
    });
    client.on("close", () => resolve({ text, ms: Date.now() - answeredAt }));
  });
  client.write(
    `GET /user HTTP/1.1\r\nHost: api.github.com\r\nAuthorization: token ${s.token}\r\n\r\n`,
  );
  const { text, ms } = await closed;
  assert.match(text, /^HTTP\/1\.1 200/);
  assert.doesNotMatch(text, /408/);
  // Far past the head deadline, well before Node's own 5 s keep-alive.
  assert.ok(ms >= 1400 && ms < 4500, `closed ${ms} ms after the answer`);
});

test("each request on a kept-alive socket is routed on its own; no credential carries over", async (t) => {
  const s = await setup(t);
  const auth = `Authorization: token ${s.token}\r\n`;
  const { text } = await untilClosed(
    s.socket,
    `GET /user HTTP/1.1\r\nHost: api.github.com\r\n${auth}\r\n` +
      // Another host on the same connection: sent direct, without the Authorization.
      `GET /other HTTP/1.1\r\nHost: example.com\r\n${auth}\r\n` +
      // The granted host again without the access token: nothing is sent.
      `GET /user HTTP/1.1\r\nHost: api.github.com\r\nConnection: close\r\n\r\n`,
  );
  assert.deepEqual(
    [...text.matchAll(/^HTTP\/1\.1 (\d{3})/gm)].map((match) => match[1]),
    ["200", "200", "401"],
  );
  assert.deepEqual(
    s.fake.forwarded().map((request) => request.url),
    ["/user"],
  );
  assert.equal(s.direct.requests.length, 1);
  assert.equal(s.direct.requests[0].hostname, "example.com");
  assert.equal(s.direct.requests[0].headers.authorization, undefined);
  assertNoSecrets(s, [{ body: text }]);
});

test("a request hidden behind a Content-Length and Transfer-Encoding conflict is never sent", async (t) => {
  const s = await setup(t);
  const hidden =
    `GET /user HTTP/1.1\r\nHost: api.github.com\r\n` +
    `Authorization: token ${s.token}\r\n\r\n`;
  const body = `0\r\n\r\n${hidden}`;
  const { text } = await untilClosed(
    s.socket,
    `POST /upload HTTP/1.1\r\nHost: example.com\r\nContent-Length: ${body.length}\r\n` +
      `Transfer-Encoding: chunked\r\n\r\n${body}`,
  );
  assert.match(text, /^HTTP\/1\.1 400 /);
  assert.equal((text.match(/^HTTP\/1\.1 /gm) ?? []).length, 1);
  assert.deepEqual(s.fake.requests, []);
  assert.deepEqual(s.direct.requests, []);
});

test("a direct request whose answer is late answers 504; a stalled answer ends the connection", async (t) => {
  const s = await setup(t, { ghLimits: { direct: { headMs: 500, idleMs: 1000 } } });
  const late = await overSocket(s.socket, { host: "example.com", path: "/hang" });
  assert.equal(late.status, 504);
  assert.match(late.body, /did not answer in time/);
  const stalled = await untilClosed(
    s.socket,
    "GET /stall HTTP/1.1\r\nHost: example.com\r\n\r\n",
  );
  assert.match(stalled.text, /^HTTP\/1\.1 200/);
  assert.match(stalled.text, /partial$/);
  assert.equal(s.direct.requests.length, 2);
});

test("the answer deadline of a direct request starts once its body is sent", async (t) => {
  const s = await setup(t, { ghLimits: { direct: { headMs: 500, idleMs: 5000 } } });
  // A body that takes three times the deadline to arrive.
  const answer = await new Promise((resolve, reject) => {
    const req = http.request(
      {
        socketPath: s.socket,
        method: "POST",
        path: "/upload",
        headers: { host: "example.com", "content-length": "2" },
      },
      (res) => {
        let body = "";
        res.on("data", (chunk) => (body += chunk));
        res.on("end", () => resolve({ status: res.statusCode, body }));
      },
    );
    req.on("error", reject);
    req.write("a");
    setTimeout(() => req.end("b"), 1500);
  });
  assert.equal(answer.status, 200);
  assert.equal(answer.body, "uploaded\n");
  assert.equal(s.direct.requests.length, 1);
});
