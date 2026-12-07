// The MCP door of the GitHub broker: plain HTTP on the broker's loopback listener, as
// github-mcp-server sends it with `GITHUB_HOST=http://127.0.0.1:<port>` (GHES-shaped
// paths), through the real vault forwarder to a loopback fake GitHub. Nothing leaves
// the machine.
import assert from "node:assert/strict";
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
import { GithubBroker } from "../../server/features/github-broker/github-broker.js";
import { mcpTarget } from "../../server/features/github-broker/mcp-door.js";
import {
  basicSecret,
  GITHUB_KIND,
  GITHUB_PLACEMENT,
  githubOrigins,
} from "../../server/features/repositories/github-token-vault.js";
import { startForwarder } from "../helpers/vault-forwarder-fixture.js";

const FILE_TOKEN = "ghp_file";
const HOLDER = "mcp:c1:read";

// A distinct GitHub token per origin's record, so the fake sees which record was used.
const tokenFor = (origin) => `ghp_${new URL(origin).hostname.replaceAll(".", "_")}`;

test("GHES-shaped paths map to the API and uploads hosts", () => {
  const dotcom = "https://github.com";
  assert.deepEqual(mcpTarget(dotcom, "/api/v3/repos/o/r/issues?state=open"), {
    origin: "https://api.github.com",
    path: "/repos/o/r/issues?state=open",
  });
  assert.deepEqual(mcpTarget(dotcom, "/api/graphql"), {
    origin: "https://api.github.com",
    path: "/graphql",
  });
  assert.deepEqual(mcpTarget(dotcom, "/api/uploads/repos/o/r/releases/1/assets?name=a"), {
    origin: "https://uploads.github.com",
    path: "/repos/o/r/releases/1/assets?name=a",
  });
  assert.deepEqual(mcpTarget("https://acme.ghe.com", "/api/v3/user"), {
    origin: "https://api.acme.ghe.com",
    path: "/user",
  });
  assert.deepEqual(mcpTarget("https://acme.ghe.com", "/api/uploads/x"), {
    origin: "https://uploads.acme.ghe.com",
    path: "/x",
  });
  assert.deepEqual(mcpTarget("https://git.corp.example", "/api/v3/user"), {
    origin: "https://git.corp.example",
    path: "/api/v3/user",
  });
  assert.deepEqual(mcpTarget("https://git.corp.example", "/api/graphql"), {
    origin: "https://git.corp.example",
    path: "/api/graphql",
  });
  assert.deepEqual(mcpTarget("https://git.corp.example", "/api/uploads/x?name=a"), {
    origin: "https://git.corp.example",
    path: "/api/uploads/x?name=a",
  });
  for (const url of [
    "/",
    "/api/v3",
    "/api/v3/../x",
    "//api/v3/user",
    "/raw/o/r/main/f",
    "http://x/api/v3/user",
    "/api/uploads",
    "/api/graphqlx",
    "/api/graphql/x",
    "/api/v3/user#x",
    "/api/v3/repos/%2e%2e/x",
    "/api/v3/repos/%2E./x",
    "/api/v3/./user",
    "/api/v3//evil.example/x",
    "/api/v3/user\\x",
    "api/v3/user",
    "",
    undefined,
  ])
    assert.equal(mcpTarget(dotcom, url), null, String(url));
});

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

// A fake GitHub that records every request. `/unauth` answers 401, `/upload` answers
// once the body has ended; anything else answers 200 with JSON.
async function fakeGithub(t) {
  const fake = { requests: [] };
  const server = http.createServer((req, res) => {
    req.resume();
    fake.requests.push({ method: req.method, url: req.url, headers: req.headers });
    if (req.url === "/upload") return req.on("end", () => res.end("uploaded\n"));
    if (req.url.endsWith("/unauth")) {
      res.writeHead(401, { "content-type": "application/json" });
      return res.end('{"message":"Bad credentials"}\n');
    }
    res.writeHead(200, { "content-type": "application/json" });
    res.end('{"login":"octo"}\n');
  });
  const close = tracked(server);
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  t.after(close);
  fake.origin = `http://127.0.0.1:${server.address().port}`;
  return fake;
}

/**
 * A started broker with connection c1 to `host` (records in the vault, or a file token
 * with `own`) and the MCP holder's access token. Data dir and home are temp folders.
 */
async function setup(
  t,
  {
    host = "https://github.com",
    own = false,
    missingOrigin,
    mcpLimits,
    forwarderSocket,
  } = {},
) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "ap-mcpdoor-"));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  // Short: the gh socket must fit below the temporary home (os.tmpdir() is too long on
  // macOS, and the /tmp fallback would leave its folder behind).
  const home = fs.mkdtempSync("/tmp/apgh-");
  t.after(() => fs.rmSync(home, { recursive: true, force: true }));
  const fake = await fakeGithub(t);
  const forwarder = await startForwarder(t);
  const refs = {};
  const secrets = [];
  for (const origin of githubOrigins(host)) {
    refs[origin] = randomUUID();
    secrets.push(tokenFor(origin), basicSecret(tokenFor(origin)));
    forwarder.tokens.put({
      ref: refs[origin],
      kind: GITHUB_KIND,
      origin: fake.origin,
      placement: GITHUB_PLACEMENT,
      secret: basicSecret(tokenFor(origin)),
    });
  }
  const repositories = {
    credential: (id) => {
      if (id !== "c1") throw new Error("not found");
      return { id, host };
    },
    secret: (id) =>
      id !== "c1" ? null : own ? { token: FILE_TOKEN } : { vaultRefs: refs },
  };
  const log = collector();
  const accessTokens = new AccessTokens({
    file: path.join(dir, "data", "github-broker", "access.json"),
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
    dataDir: path.join(dir, "data"),
    routes,
    accessTokens,
    forwarderSocket: forwarderSocket ?? forwarder.socket,
    directRequest: () => {
      throw new Error("the MCP door never sends a request itself");
    },
    log,
    home,
    mcpLimits,
  });
  t.after(() => broker.close());
  await broker.start();
  const grants = { hosts: { [new URL(host).hostname]: "c1" }, sandboxed: false };
  const { token } = await broker.issue(HOLDER, grants);
  return { fake, log, broker, routes, token, grants, secrets: [...secrets, token] };
}

/** One request to the broker's listener as the MCP server sends it. */
function request(s, { method = "GET", path: target, headers = {}, agent = false }) {
  return new Promise((resolve, reject) => {
    const req = http.request(
      {
        host: "127.0.0.1",
        port: s.broker.port,
        method,
        path: target,
        headers,
        agent,
      },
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

/** Raw bytes to the listener; resolves `{ text, ms }` when the server closed it. */
function untilClosed(port, bytes = "") {
  return new Promise((resolve) => {
    const started = Date.now();
    const client = net.connect(port, "127.0.0.1", () => bytes && client.write(bytes));
    let text = "";
    client.on("data", (chunk) => (text += chunk));
    client.on("error", () => {});
    client.on("close", () => resolve({ text, ms: Date.now() - started }));
  });
}

function assertNoSecrets(s, answers = []) {
  for (const text of [...s.log.lines, ...answers.map((a) => a.body)]) {
    for (const secret of s.secrets)
      assert.ok(!text.includes(secret), "no token in a log line or an answer");
  }
}

const bearer = (token) => ({ authorization: `Bearer ${token}` });

test("a request with the holder's Bearer token is forwarded with the record of the mapped origin", async (t) => {
  const s = await setup(t);
  const api = await request(s, {
    path: "/api/v3/repos/o/r/issues?state=open",
    headers: {
      ...bearer(s.token),
      cookie: "a=b",
      "proxy-authorization": "Basic eDp5",
      "agentpier-vault-token": "forged",
      "agentpier-vault-error": "forged",
      "x-github-api-version": "2022-11-28",
    },
  });
  assert.equal(api.status, 200);
  assert.match(api.body, /octo/);
  const graphql = await request(s, {
    method: "POST",
    path: "/api/graphql",
    headers: { authorization: `token ${s.token}` },
  });
  assert.equal(graphql.status, 200);
  const upload = await request(s, {
    method: "POST",
    path: "/api/uploads/repos/o/r/releases/1/assets?name=a",
    headers: bearer(s.token),
  });
  assert.equal(upload.status, 200);
  const seen = s.fake.requests;
  assert.deepEqual(
    seen.map((r) => [r.method, r.url]),
    [
      ["GET", "/repos/o/r/issues?state=open"],
      ["POST", "/graphql"],
      ["POST", "/repos/o/r/releases/1/assets?name=a"],
    ],
  );
  const api_ = `Basic ${basicSecret(tokenFor("https://api.github.com"))}`;
  const uploads = `Basic ${basicSecret(tokenFor("https://uploads.github.com"))}`;
  assert.deepEqual(
    seen.map((r) => r.headers.authorization),
    [api_, api_, uploads],
  );
  for (const r of seen) {
    assert.equal(r.headers.cookie, undefined);
    assert.equal(r.headers["proxy-authorization"], undefined);
    assert.equal(r.headers["agentpier-vault-token"], undefined);
    assert.equal(r.headers["agentpier-vault-error"], undefined);
  }
  assert.equal(seen[0].headers["x-github-api-version"], "2022-11-28");
  assert.equal(seen[0].headers.host, new URL(s.fake.origin).host);
  assertNoSecrets(s, [api, graphql, upload]);
});

test("a GHES connection keeps the GHES paths on its own origin", async (t) => {
  const s = await setup(t, { host: "https://git.corp.example" });
  for (const target of ["/api/v3/user", "/api/graphql", "/api/uploads/x?name=a"])
    assert.equal(
      (await request(s, { path: target, headers: bearer(s.token) })).status,
      200,
    );
  assert.deepEqual(
    s.fake.requests.map((r) => r.url),
    ["/api/v3/user", "/api/graphql", "/api/uploads/x?name=a"],
  );
  const own = `Basic ${basicSecret(tokenFor("https://git.corp.example"))}`;
  assert.ok(s.fake.requests.every((r) => r.headers.authorization === own));
});

test("without the token, with a session's token or with a path outside the three prefixes nothing is forwarded (401, 401, 404)", async (t) => {
  const s = await setup(t);
  const { token: session } = await s.broker.issue("session:s1", s.grants);
  const { token: server } = await s.broker.issue("server:c1", s.grants);
  s.secrets.push(session, server);
  const answers = [
    await request(s, { path: "/api/v3/user" }),
    await request(s, { path: "/api/v3/user", headers: bearer(session) }),
    await request(s, { path: "/raw/o/r/main/f", headers: bearer(s.token) }),
  ];
  assert.deepEqual(
    answers.map((a) => a.status),
    [401, 401, 404],
  );
  const refused = [
    await request(s, { path: "/api/v3/user", headers: bearer(server) }),
    await request(s, { path: "/api/v3/user", headers: bearer("not-a-token") }),
    await request(s, { path: "/api/v3/user", headers: bearer(`${s.token}x`) }),
    await request(s, {
      path: "/api/v3/user",
      headers: {
        authorization: `Basic ${Buffer.from(`x:${s.token}`).toString("base64")}`,
      },
    }),
    await request(s, {
      path: "/api/v3/user",
      headers: { "proxy-authorization": `Bearer ${s.token}` },
    }),
  ];
  assert.ok(refused.every((a) => a.status === 401));
  const outside = [
    await request(s, { path: "/", headers: bearer(s.token) }),
    await request(s, { path: "/api/v3/../user", headers: bearer(s.token) }),
    await request(s, { path: "/api/v3/%2e%2e/user", headers: bearer(s.token) }),
    await request(s, {
      path: "http://api.github.com/api/v3/user",
      headers: bearer(s.token),
    }),
  ];
  assert.ok(outside.every((a) => a.status === 404));
  const traced = await request(s, {
    method: "TRACE",
    path: "/api/v3/user",
    headers: bearer(s.token),
  });
  assert.equal(traced.status, 405);
  assert.equal(s.fake.requests.length, 0);
  assertNoSecrets(s, [...answers, ...refused, ...outside, traced]);
});

test("GitHub's 401 is passed on and sets no mark", async (t) => {
  const s = await setup(t);
  const unauth = () => request(s, { path: "/api/v3/unauth", headers: bearer(s.token) });
  const answer = await unauth();
  assert.equal(answer.status, 401);
  assert.match(answer.body, /Bad credentials/);
  assert.equal(s.routes.rejected("c1"), false);
  // A mark the git door set does not stop the MCP door: it still uses the vault.
  s.routes.markRejected("c1");
  assert.equal((await unauth()).status, 401);
  assert.equal(
    (await request(s, { path: "/api/v3/user", headers: bearer(s.token) })).status,
    200,
  );
  assert.equal(s.fake.requests.length, 3);
  const api = `Basic ${basicSecret(tokenFor("https://api.github.com"))}`;
  assert.ok(s.fake.requests.every((r) => r.headers.authorization === api));
  assert.equal(s.routes.rejected("c1"), true);
});

test("a connection whose token is a file answers 403 and sends nothing", async (t) => {
  const s = await setup(t, { own: true });
  s.secrets.push(FILE_TOKEN);
  const answer = await request(s, { path: "/api/v3/user", headers: bearer(s.token) });
  assert.equal(answer.status, 403);
  assert.equal(s.fake.requests.length, 0);
  assertNoSecrets(s, [answer]);
});

test("a granted host without a usable record answers 502 and sends nothing", async (t) => {
  const s = await setup(t, { missingOrigin: "https://uploads.github.com" });
  const answer = await request(s, {
    method: "POST",
    path: "/api/uploads/repos/o/r/releases/1/assets?name=a",
    headers: bearer(s.token),
  });
  assert.equal(answer.status, 502);
  assert.equal(answer.headers["content-type"], "text/plain; charset=utf-8");
  assert.ok(!answer.body.includes("uploads.github.com"));
  assert.equal(s.fake.requests.length, 0);
  // The connection's other origins still go through the vault.
  assert.equal(
    (await request(s, { path: "/api/v3/user", headers: bearer(s.token) })).status,
    200,
  );
});

test("an MCP holder with more or less than one granted connection answers 403", async (t) => {
  const s = await setup(t);
  const { token: two } = await s.broker.issue("mcp:c2:read", {
    hosts: { "github.com": "c1", "acme.ghe.com": "c2" },
    sandboxed: false,
  });
  const { token: none } = await s.broker.issue("mcp:c3:read", {
    hosts: {},
    sandboxed: false,
  });
  s.secrets.push(two, none);
  const answers = [
    await request(s, { path: "/api/v3/user", headers: bearer(two) }),
    await request(s, { path: "/api/v3/user", headers: bearer(none) }),
  ];
  assert.deepEqual(
    answers.map((a) => a.status),
    [403, 403],
  );
  assert.equal(s.fake.requests.length, 0);
  assertNoSecrets(s, answers);
});

test("a revoked access token answers 401", async (t) => {
  const s = await setup(t);
  await s.broker.revoke(HOLDER);
  const answer = await request(s, { path: "/api/v3/user", headers: bearer(s.token) });
  assert.equal(answer.status, 401);
  assert.equal(s.fake.requests.length, 0);
});

test("a key vault that does not answer gives 502 and a log line without secrets", async (t) => {
  const s = await setup(t, { forwarderSocket: "/tmp/apv-missing-mcp-door.sock" });
  const answer = await request(s, { path: "/api/v3/user", headers: bearer(s.token) });
  assert.equal(answer.status, 502);
  assert.match(answer.body, /key vault is not reachable/);
  assert.ok(
    s.log.lines.some((line) =>
      /did not answer an MCP request for api\.github\.com/.test(line),
    ),
  );
  assertNoSecrets(s, [answer]);
});

test("an MCP holder takes at most maxConnections connections", async (t) => {
  const s = await setup(t, { mcpLimits: { maxConnections: 2 } });
  const agents = [1, 2, 3].map(() => new http.Agent({ keepAlive: true, maxSockets: 1 }));
  t.after(() => agents.forEach((agent) => agent.destroy()));
  const via = (agent) =>
    request(s, { path: "/api/v3/user", headers: bearer(s.token), agent });
  assert.equal((await via(agents[0])).status, 200);
  assert.equal((await via(agents[1])).status, 200);
  // The same kept-alive connection is not counted twice.
  assert.equal((await via(agents[0])).status, 200);
  const third = await via(agents[2]);
  assert.equal(third.status, 503);
  assert.equal(third.headers.connection, "close");
  assert.equal(s.fake.requests.length, 3);
  // Another holder has its own count.
  const { token: other } = await s.broker.issue("mcp:c9:write", s.grants);
  assert.equal(
    (await request(s, { path: "/api/v3/user", headers: bearer(other) })).status,
    200,
  );
  // A closed connection frees its place.
  agents[0].destroy();
  let status;
  for (let attempt = 0; attempt < 50 && status !== 200; attempt += 1)
    status = (await via(agents[2])).status;
  assert.equal(status, 200);
});

test("a request head must be complete in time, and an idle connection is closed", async (t) => {
  const s = await setup(t, { mcpLimits: { headMs: 100, idleMs: 300 } });
  const silent = await untilClosed(s.broker.port);
  assert.match(silent.text, /^HTTP\/1\.1 408/);
  const partial = await untilClosed(
    s.broker.port,
    `GET /api/v3/user HTTP/1.1\r\nHost: 127.0.0.1\r\nAuthorization: Bearer ${s.token}\r\n`,
  );
  assert.match(partial.text, /^HTTP\/1\.1 408/);
  assert.equal(s.fake.requests.length, 0);
  // A body that stops arriving: the connection is closed after idleMs.
  const stalled = await untilClosed(
    s.broker.port,
    `POST /api/uploads/upload HTTP/1.1\r\nHost: 127.0.0.1\r\nAuthorization: Bearer ${s.token}\r\nContent-Length: 10\r\n\r\nx`,
  );
  assert.equal(stalled.text, "");
  assert.ok(stalled.ms >= 250, `closed after ${stalled.ms} ms`);
});

// One request on a raw connection that stays open; how long the connection lived
// after its answer ended.
function idleAfterAnswer(client, bytes, done) {
  return new Promise((resolve) => {
    let text = "";
    let answeredAt = null;
    client.on("error", () => {});
    client.on("data", (chunk) => {
      text += chunk;
      if (answeredAt === null && done.test(text)) answeredAt = Date.now();
    });
    client.on("close", () => resolve({ text, ms: Date.now() - answeredAt }));
    client.write(bytes);
  });
}

test("a kept-alive connection outlives the head deadline and closes after keepAliveMs", async (t) => {
  const s = await setup(t, { mcpLimits: { headMs: 500, keepAliveMs: 1500 } });
  const client = net.connect(s.broker.port, "127.0.0.1");
  t.after(() => client.destroy());
  const { text, ms } = await idleAfterAnswer(
    client,
    `GET /api/v3/user HTTP/1.1\r\nHost: 127.0.0.1\r\nAuthorization: Bearer ${s.token}\r\n\r\n`,
    /octo/,
  );
  assert.match(text, /^HTTP\/1\.1 200/);
  assert.doesNotMatch(text, /408/);
  // Far past the head deadline, well before Node's own 5 s keep-alive.
  assert.ok(ms >= 1400 && ms < 4500, `closed ${ms} ms after the answer`);
});

test("the listener takes at most maxListenerConnections connections of any caller", async (t) => {
  const s = await setup(t, { mcpLimits: { maxListenerConnections: 2 } });
  const open = [1, 2].map(() => net.connect(s.broker.port, "127.0.0.1"));
  t.after(() => open.forEach((client) => client.destroy()));
  open.forEach((client) => client.on("error", () => {}));
  await Promise.all(open.map((client) => once(client, "connect")));
  const third = await untilClosed(s.broker.port);
  assert.equal(third.text, "");
  assert.ok(open.every((client) => !client.destroyed));
  for (const client of open) client.destroy();
  await Promise.all(open.map((client) => once(client, "close")));
  // Freed places are taken again.
  let status;
  for (let attempt = 0; attempt < 50 && status !== 200; attempt += 1)
    status = (await request(s, { path: "/api/v3/user", headers: bearer(s.token) }))
      .status;
  assert.equal(status, 200);
});

test("the listener answers on 127.0.0.1 only", async (t) => {
  const s = await setup(t);
  const reaches = (address) =>
    new Promise((resolve) => {
      const client = net.connect(s.broker.port, address);
      client.once("connect", () => {
        client.destroy();
        resolve(true);
      });
      client.once("error", () => resolve(false));
    });
  assert.equal(await reaches("127.0.0.1"), true);
  assert.equal(await reaches("::1"), false);
});

test("issueToken gives an MCP or server holder its token at once, the one issue keeps; a session or agent holder is refused", async (t) => {
  const s = await setup(t);
  // The MCP holder setup issued: the same token, its grants replaced, persisted.
  const other = { hosts: { "acme.ghe.com": "c2" }, sandboxed: false };
  assert.equal(s.broker.issueToken(HOLDER, other), s.token);
  assert.deepEqual(s.routes.granted(s.token).grants, other);
  const server = s.broker.issueToken("server:clone", s.grants);
  assert.equal(s.broker.token("server:clone"), server);
  assert.equal((await s.broker.issue("server:clone", s.grants)).token, server);
  const saved = JSON.parse(
    fs.readFileSync(path.join(path.dirname(s.broker.caFile), "access.json"), "utf8"),
  );
  assert.equal(saved.holders["server:clone"].token, server);
  // Holders with a gh socket go through issue, which opens it.
  for (const holder of ["session:s1", "agent:a1", "agent:", "other:x", "mcp"])
    assert.throws(() => s.broker.issueToken(holder, s.grants), /issue/, holder);
  assert.equal(s.broker.token("agent:a1"), null);
  assert.equal(s.broker.socket("agent:a1"), null);
});
