import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import fs from "node:fs";
import net from "node:net";
import http from "node:http";
import path from "node:path";
import test from "node:test";
import { keyedTokenPath } from "../../server/features/ssh/vault-access-wire.js";
import {
  VAULT_TOKEN_HEADER,
  VAULT_TOKEN_PLACEHOLDER,
} from "../../server/features/ssh/vault-token-wire.js";
import { forwarderLimits } from "../../vault/forwarder.mjs";
import {
  forwarderRequest,
  startDestination,
  startForwarder,
} from "../helpers/vault-forwarder-fixture.js";

const SECRET = `tok-${randomUUID()}`;
const P = VAULT_TOKEN_PLACEHOLDER;
const bearer = { in: "header", name: "authorization", prefix: "Bearer " };
const telegram = { in: "path", prefix: "bot" };

function put(f, record) {
  const ref = randomUUID();
  f.tokens.put({ ref, kind: "plane", secret: SECRET, ...record });
  return ref;
}

const vaultError = (res) => res.headers["agentpier-vault-error"];

// Sends `text` as it is and returns everything the forwarder answers until it closes.
function rawRequest(socket, text) {
  return new Promise((resolve, reject) => {
    const client = net.connect(socket);
    let answer = "";
    client.on("data", (chunk) => (answer += chunk));
    client.on("error", reject);
    client.on("close", () => resolve(answer));
    client.write(text);
  });
}

const json = (res) => JSON.parse(res.body.toString());

function management(f, method, ref, body) {
  return forwarderRequest(f.socket, {
    method,
    path: ref === undefined ? "/.vault/tokens" : `/.vault/tokens/${ref}`,
    headers: body === undefined ? {} : { "content-type": "application/json" },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
}

test("header placement: the destination receives prefix + secret and the path as sent", async (t) => {
  const f = await startForwarder(t);
  const d = await startDestination(t);
  const ref = put(f, { origin: d.origin, placement: bearer });
  const res = await forwarderRequest(f.socket, {
    path: "/v1/x?y=1",
    headers: {
      [VAULT_TOKEN_HEADER]: f.control(ref),
      authorization: "mine",
      "x-keep": "1",
    },
  });
  assert.equal(res.status, 200);
  assert.equal(res.body.toString(), "ok");
  assert.equal(res.headers.connection, "close");
  assert.equal(d.requests.length, 1);
  const [seen] = d.requests;
  assert.equal(seen.url, "/v1/x?y=1");
  assert.equal(seen.headers.authorization, `Bearer ${SECRET}`);
  assert.equal(seen.headers["x-keep"], "1");
  assert.equal(seen.headers["accept-encoding"], "identity");
  assert.equal(seen.headers.host, `127.0.0.1:${d.port}`);
  assert.equal(seen.headers["agentpier-vault-token"], undefined);
  // The client's own authorization header is replaced, not sent beside the token.
  assert.equal(
    seen.rawHeaders.filter((h) => h.toLowerCase() === "authorization").length,
    1,
  );
  assert.ok(!res.body.toString().includes(SECRET));
});

test("path placement: the one placeholder segment is replaced", async (t) => {
  const f = await startForwarder(t);
  const d = await startDestination(t);
  const ref = put(f, { kind: "telegram-channel", origin: d.origin, placement: telegram });
  const res = await forwarderRequest(f.socket, {
    path: `/bot${P}/getMe?x=1`,
    headers: { [VAULT_TOKEN_HEADER]: f.control(ref) },
  });
  assert.equal(res.status, 200);
  assert.equal(d.requests[0].url, `/bot${SECRET}/getMe?x=1`);
});

test("path placement refuses a missing, doubled, embedded, query or encoded placeholder", async (t) => {
  const f = await startForwarder(t);
  const d = await startDestination(t);
  const ref = put(f, { kind: "telegram-channel", origin: d.origin, placement: telegram });
  for (const target of [
    "/getMe",
    `/bot${P}/x/bot${P}`,
    `/xbot${P}/getMe`,
    `/bot${P}x/getMe`,
    `/bot${P}/getMe?t=${P}`,
    "/botAGENTPIER%5FVAULT_TOKEN/getMe",
    `/${P}/getMe`,
  ]) {
    const res = await forwarderRequest(f.socket, {
      path: target,
      headers: { [VAULT_TOKEN_HEADER]: f.control(ref) },
    });
    assert.equal(res.status, 400, target);
    assert.equal(vaultError(res), "bad-request", target);
    assert.equal(res.body.length, 0);
  }
  assert.equal(d.requests.length, 0);
});

test("the destination is the record's origin whatever the request says", async (t) => {
  const f = await startForwarder(t);
  const a = await startDestination(t);
  const b = await startDestination(t);
  const ref = put(f, { origin: a.origin, placement: bearer });

  const viaHost = await forwarderRequest(f.socket, {
    path: "/x",
    headers: { [VAULT_TOKEN_HEADER]: f.control(ref), host: `127.0.0.1:${b.port}` },
  });
  assert.equal(viaHost.status, 200);
  assert.equal(a.requests.length, 1);
  assert.equal(a.requests[0].headers.host, `127.0.0.1:${a.port}`);

  const absolute = await rawRequest(
    f.socket,
    `GET http://127.0.0.1:${b.port}/x HTTP/1.1\r\nHost: 127.0.0.1:${b.port}\r\n` +
      `${VAULT_TOKEN_HEADER}: ${f.control(ref)}\r\n\r\n`,
  );
  assert.match(absolute, /^HTTP\/1\.1 400 /);
  assert.match(absolute, /agentpier-vault-error: bad-request/i);

  const slashes = await forwarderRequest(f.socket, {
    path: `//127.0.0.1:${b.port}/x`,
    headers: { [VAULT_TOKEN_HEADER]: f.control(ref) },
  });
  assert.equal(slashes.status, 200);
  assert.equal(a.requests.length, 2);
  assert.ok(a.requests[1].url.startsWith("//"));
  assert.equal(b.requests.length, 0);
});

test("CONNECT and Upgrade requests answer bad-request", async (t) => {
  const f = await startForwarder(t);
  const d = await startDestination(t);
  const ref = put(f, { origin: d.origin, placement: bearer });
  const connect = await rawRequest(
    f.socket,
    `CONNECT 127.0.0.1:${d.port} HTTP/1.1\r\nHost: 127.0.0.1:${d.port}\r\n` +
      `${VAULT_TOKEN_HEADER}: ${f.control(ref)}\r\n\r\n`,
  );
  assert.match(connect, /^HTTP\/1\.1 400 /);
  assert.match(connect, /agentpier-vault-error: bad-request/i);
  const upgrade = await rawRequest(
    f.socket,
    `GET /ws HTTP/1.1\r\nHost: x\r\nConnection: Upgrade\r\nUpgrade: websocket\r\n` +
      `${VAULT_TOKEN_HEADER}: ${f.control(ref)}\r\n\r\n`,
  );
  assert.match(upgrade, /^HTTP\/1\.1 400 /);
  assert.match(upgrade, /agentpier-vault-error: bad-request/i);
  assert.equal(d.requests.length, 0);
});

test("a second request on the same connection is not forwarded", async (t) => {
  const f = await startForwarder(t);
  const d = await startDestination(t);
  const ref = put(f, { origin: d.origin, placement: bearer });
  const head = `Host: x\r\n${VAULT_TOKEN_HEADER}: ${f.control(ref)}\r\n\r\n`;
  const answer = await rawRequest(
    f.socket,
    `GET /a HTTP/1.1\r\n${head}GET /b HTTP/1.1\r\n${head}`,
  );
  assert.match(answer, /^HTTP\/1\.1 200 /);
  assert.deepEqual(
    d.requests.map((r) => r.url),
    ["/a"],
  );
});

test("an unknown or malformed ref answers unknown-token", async (t) => {
  const f = await startForwarder(t);
  for (const ref of [randomUUID(), "not-a-ref", SECRET]) {
    const res = await forwarderRequest(f.socket, {
      path: "/x",
      headers: { [VAULT_TOKEN_HEADER]: f.control(ref) },
    });
    assert.equal(res.status, 404);
    assert.equal(vaultError(res), "unknown-token");
    assert.equal(res.body.length, 0);
  }
  assert.ok(!f.logLines.join("\n").includes(SECRET));
});

test("a 3xx goes back as it is and is not followed", async (t) => {
  const f = await startForwarder(t);
  const b = await startDestination(t);
  const a = await startDestination(t, (_req, res) => {
    res.writeHead(302, { location: `${b.origin}/next` });
    res.end("moved");
  });
  const ref = put(f, { origin: a.origin, placement: bearer });
  const res = await forwarderRequest(f.socket, {
    path: "/x",
    headers: { [VAULT_TOKEN_HEADER]: f.control(ref) },
  });
  assert.equal(res.status, 302);
  assert.equal(res.headers.location, `${b.origin}/next`);
  assert.equal(res.body.toString(), "moved");
  assert.equal(b.requests.length, 0);
});

test("a forged AgentPier-Vault-Error of the destination is stripped", async (t) => {
  const f = await startForwarder(t);
  const d = await startDestination(t, (_req, res) => {
    res.writeHead(200, { "AgentPier-Vault-Error": "busy" });
    res.end("fine");
  });
  const ref = put(f, { origin: d.origin, placement: bearer });
  const res = await forwarderRequest(f.socket, {
    path: "/x",
    headers: { [VAULT_TOKEN_HEADER]: f.control(ref) },
  });
  assert.equal(res.status, 200);
  assert.equal(vaultError(res), undefined);
  assert.equal(res.body.toString(), "fine");
});

test("a secret reflected in a response header answers reflected", async (t) => {
  const f = await startForwarder(t);
  const answers = [
    (req) => ["x-echo", req.headers.authorization],
    // In the second of two headers of the same name.
    (req) => [
      "set-cookie",
      "a=1",
      "set-cookie",
      `b=${req.headers.authorization.slice(7)}`,
    ],
    // In a header name.
    () => [`x-${SECRET}`, "1"],
    // In another letter case.
    () => ["x-echo", SECRET.toUpperCase()],
  ];
  for (const answer of answers) {
    const d = await startDestination(t, (req, res) => {
      res.writeHead(200, answer(req));
      res.end(`body ${SECRET}`);
    });
    const ref = put(f, { origin: d.origin, placement: bearer });
    const res = await forwarderRequest(f.socket, {
      path: "/x",
      headers: { [VAULT_TOKEN_HEADER]: f.control(ref) },
    });
    assert.equal(res.status, 502);
    assert.equal(vaultError(res), "reflected");
    assert.ok(!JSON.stringify(res.headers).includes(SECRET));
    assert.equal(res.body.length, 0);
  }
});

test("a path secret reflected in a redirect Location answers reflected", async (t) => {
  const f = await startForwarder(t);
  const d = await startDestination(t, (req, res) => {
    res.writeHead(301, { location: `https://elsewhere.example${req.url}` });
    res.end();
  });
  const ref = put(f, { kind: "telegram-channel", origin: d.origin, placement: telegram });
  const res = await forwarderRequest(f.socket, {
    path: `/bot${P}/getMe`,
    headers: { [VAULT_TOKEN_HEADER]: f.control(ref) },
  });
  assert.equal(res.status, 502);
  assert.equal(vaultError(res), "reflected");
  assert.equal(res.headers.location, undefined);
  assert.ok(!JSON.stringify(res.headers).includes(SECRET));

  // A secret with a colon, as a Telegram token has, reflected percent-encoded.
  const colon = `123456:${SECRET}`;
  const e = await startDestination(t, (_req, out) => {
    out.writeHead(302, {
      location: `https://elsewhere.example/bot${encodeURIComponent(colon)}`,
    });
    out.end();
  });
  const encodedRef = randomUUID();
  f.tokens.put({
    ref: encodedRef,
    kind: "telegram-channel",
    origin: e.origin,
    placement: telegram,
    secret: colon,
  });
  const encoded = await forwarderRequest(f.socket, {
    path: `/bot${P}/getMe`,
    headers: { [VAULT_TOKEN_HEADER]: f.control(encodedRef) },
  });
  assert.equal(e.requests[0].url, `/bot${colon}/getMe`);
  assert.equal(encoded.status, 502);
  assert.equal(vaultError(encoded), "reflected");
  assert.equal(encoded.headers.location, undefined);
});

test("hop-by-hop headers are dropped in both directions", async (t) => {
  const f = await startForwarder(t);
  const d = await startDestination(t, (_req, res) => {
    res.writeHead(200, [
      "Keep-Alive",
      "timeout=5",
      "Connection",
      "x-gone",
      "x-gone",
      "1",
      "Set-Cookie",
      "a=1",
      "Set-Cookie",
      "b=2",
    ]);
    res.end("ok");
  });
  const ref = put(f, { origin: d.origin, placement: bearer });
  const res = await forwarderRequest(f.socket, {
    path: "/x",
    headers: {
      [VAULT_TOKEN_HEADER]: f.control(ref),
      connection: "x-drop",
      "x-drop": "1",
      te: "trailers",
      "proxy-authorization": "Basic x",
      "accept-encoding": "gzip",
    },
  });
  assert.equal(res.status, 200);
  const seen = d.requests[0].headers;
  assert.equal(seen["x-drop"], undefined);
  assert.equal(seen.te, undefined);
  assert.equal(seen["proxy-authorization"], undefined);
  assert.equal(seen["accept-encoding"], "identity");
  assert.equal(res.headers["keep-alive"], undefined);
  assert.equal(res.headers["x-gone"], undefined);
  assert.equal(res.headers.connection, "close");
  assert.deepEqual(res.headers["set-cookie"], ["a=1", "b=2"]);
});

test("request and response bodies stream through unchanged", async (t) => {
  const f = await startForwarder(t);
  let destinationEnded = false;
  let clientSawFirst;
  const firstSeen = new Promise((resolve) => (clientSawFirst = resolve));
  const d = await startDestination(t, async (_req, res) => {
    res.writeHead(200, { "content-type": "text/plain" });
    res.write("one,");
    await Promise.race([firstSeen, new Promise((r) => setTimeout(r, 2000))]);
    res.write("two,");
    await new Promise((r) => setTimeout(r, 50));
    destinationEnded = true;
    res.end("three");
  });
  const ref = put(f, { origin: d.origin, placement: bearer });
  const result = await new Promise((resolve, reject) => {
    const req = http.request(
      {
        socketPath: f.socket,
        method: "POST",
        path: "/up",
        headers: { [VAULT_TOKEN_HEADER]: f.control(ref) },
        agent: false,
      },
      (res) => {
        let body = "";
        let firstBeforeEnd = null;
        res.on("data", (chunk) => {
          if (firstBeforeEnd === null) {
            firstBeforeEnd = !destinationEnded;
            clientSawFirst();
          }
          body += chunk;
        });
        res.on("end", () => resolve({ body, firstBeforeEnd }));
        res.on("error", reject);
      },
    );
    req.on("error", reject);
    req.write("alpha-");
    setTimeout(() => req.write("beta-"), 20);
    setTimeout(() => req.end("gamma"), 40);
  });
  assert.equal(d.requests[0].headers["transfer-encoding"], "chunked");
  assert.equal(d.requests[0].body.toString(), "alpha-beta-gamma");
  assert.equal(result.body, "one,two,three");
  assert.equal(result.firstBeforeEnd, true);
});

test("management: put, same, conflict, invalid, list, remove", async (t) => {
  const f = await startForwarder(t);
  const ref = randomUUID();
  const record = {
    kind: "plane",
    origin: "https://plane.example",
    placement: { in: "header", name: "x-api-key", prefix: "" },
    secret: SECRET,
  };
  const stored = await management(f, "PUT", ref, record);
  assert.equal(stored.status, 201);
  assert.deepEqual(json(stored), { result: "stored" });

  const same = await management(f, "PUT", ref, { ...record, secret: "other-secret" });
  assert.equal(same.status, 200);
  assert.deepEqual(json(same), { result: "same" });
  assert.equal(f.tokens.get(ref).secret, SECRET);

  const conflict = await management(f, "PUT", ref, {
    ...record,
    origin: "https://other.example",
  });
  assert.equal(conflict.status, 409);
  assert.deepEqual(json(conflict), { error: "conflict" });

  for (const [target, body] of [
    [randomUUID(), { ...record, secret: "ä" }],
    [randomUUID(), { ...record, origin: "http://plane.example" }],
    ["not-a-ref", record],
  ]) {
    const invalid = await management(f, "PUT", target, body);
    assert.equal(invalid.status, 400);
    assert.deepEqual(json(invalid), { error: "invalid" });
  }
  const notJson = await forwarderRequest(f.socket, {
    method: "PUT",
    path: `/.vault/tokens/${randomUUID()}`,
    body: "{",
  });
  assert.equal(notJson.status, 400);
  assert.deepEqual(json(notJson), { error: "invalid" });

  const listed = await management(f, "GET");
  assert.equal(listed.status, 200);
  assert.deepEqual(json(listed), {
    tokens: [
      { ref, kind: record.kind, origin: record.origin, placement: record.placement },
    ],
  });
  assert.ok(!listed.body.toString().includes(SECRET));

  const removed = await management(f, "DELETE", ref);
  assert.equal(removed.status, 204);
  assert.equal((await management(f, "DELETE", ref)).status, 204);
  const badDelete = await management(f, "DELETE", "not-a-ref");
  assert.equal(badDelete.status, 400);
  assert.deepEqual(json(badDelete), { error: "invalid" });
  assert.deepEqual(json(await management(f, "GET")), { tokens: [] });
});

test("management: the limit answers 507", async (t) => {
  const f = await startForwarder(t, { maxTokens: 1 });
  const record = {
    kind: "plane",
    origin: "https://plane.example",
    placement: { in: "header", name: "x-api-key", prefix: "" },
    secret: SECRET,
  };
  assert.equal((await management(f, "PUT", randomUUID(), record)).status, 201);
  const full = await management(f, "PUT", randomUUID(), record);
  assert.equal(full.status, 507);
  assert.deepEqual(json(full), { error: "limit" });
  assert.equal(f.tokens.list().length, 1);
});

test("management: an oversized body answers 413 and stores nothing", async (t) => {
  const f = await startForwarder(t, {
    limits: { ...forwarderLimits, maxManagementBytes: 1024 },
  });
  const record = {
    kind: "plane",
    origin: "https://plane.example",
    placement: { in: "header", name: "x-api-key", prefix: "" },
    secret: "x".repeat(2000),
  };
  const declared = await management(f, "PUT", randomUUID(), record);
  assert.equal(declared.status, 413);
  assert.deepEqual(json(declared), { error: "invalid" });

  // Without a declared length the body is cut when it grows past the limit.
  const chunked = await new Promise((resolve, reject) => {
    const req = http.request(
      {
        socketPath: f.socket,
        method: "PUT",
        path: keyedTokenPath(f.accessKey, `/.vault/tokens/${randomUUID()}`),
        agent: false,
      },
      (res) => {
        let body = "";
        res.on("data", (chunk) => (body += chunk));
        res.on("end", () => resolve({ status: res.statusCode, body }));
      },
    );
    req.on("error", reject);
    req.write(JSON.stringify(record).slice(0, 1000));
    req.end(JSON.stringify(record).slice(1000));
  });
  assert.equal(chunked.status, 413);
  assert.deepEqual(JSON.parse(chunked.body), { error: "invalid" });
  assert.deepEqual(f.tokens.list(), []);
});

test("a management path with the control header is forwarded, not managed", async (t) => {
  const f = await startForwarder(t);
  const d = await startDestination(t);
  const ref = put(f, { origin: d.origin, placement: bearer });
  for (const method of ["GET", "DELETE"]) {
    const res = await forwarderRequest(f.socket, {
      method,
      path: method === "GET" ? "/.vault/tokens" : `/.vault/tokens/${ref}`,
      headers: { [VAULT_TOKEN_HEADER]: f.control(ref) },
    });
    assert.equal(res.status, 200);
    assert.equal(res.body.toString(), "ok");
  }
  assert.deepEqual(
    d.requests.map((r) => [r.method, r.url]),
    [
      ["GET", "/.vault/tokens"],
      ["DELETE", `/.vault/tokens/${ref}`],
    ],
  );
  assert.ok(f.tokens.get(ref));
});

test("other keyed management paths answer bad-request", async (t) => {
  const f = await startForwarder(t);
  const ref = randomUUID();
  for (const [method, target] of [
    ["POST", "/.vault/tokens"],
    ["PUT", "/.vault/tokens"],
    ["GET", `/.vault/tokens/${ref}`],
    ["GET", "/.vault/tokens/"],
    ["PUT", `/.vault/tokens/${ref}/x`],
    ["DELETE", "/.vault/tokens"],
  ]) {
    const res = await forwarderRequest(f.socket, { method, path: target });
    assert.equal(res.status, 400, `${method} ${target}`);
    assert.equal(vaultError(res), "bad-request", `${method} ${target}`);
    assert.equal(res.body.length, 0);
  }
});

test("a path without the control header or the keyed management prefix is access-denied", async (t) => {
  const f = await startForwarder(t);
  const keyedList = keyedTokenPath(f.accessKey, "/.vault/tokens");
  for (const [method, target] of [
    ["GET", "/"],
    ["GET", "/x"],
    ["GET", "/.vault/tokens"],
    ["PUT", `/.vault/tokens/${randomUUID()}`],
    ["GET", "/.vault/tokens?x=1"],
    // The keyed prefix followed by anything but the end or a slash.
    ["GET", `${keyedList}?x=1`],
    ["GET", `${keyedList}x`],
  ]) {
    const res = await forwarderRequest(f.socket, { method, path: target, keyed: false });
    assert.equal(res.status, 403, `${method} ${target}`);
    assert.equal(vaultError(res), "access-denied", `${method} ${target}`);
    assert.equal(res.body.length, 0);
  }
});

test("audit: puts stored and refused and removals, never a forwarded request or a secret", async (t) => {
  const f = await startForwarder(t);
  const d = await startDestination(t);
  const ref = randomUUID();
  const record = { kind: "plane", origin: d.origin, placement: bearer, secret: SECRET };
  assert.equal((await management(f, "PUT", ref, record)).status, 201);
  const refused = await management(f, "PUT", ref, {
    ...record,
    origin: "http://127.0.0.1:1",
  });
  assert.equal(refused.status, 409);
  assert.equal((await management(f, "PUT", ref, record)).status, 200);
  const forwarded = await forwarderRequest(f.socket, {
    path: "/x",
    headers: { [VAULT_TOKEN_HEADER]: f.control(ref) },
  });
  assert.equal(forwarded.status, 200);
  assert.equal((await management(f, "DELETE", ref)).status, 204);
  // An unknown ref removes nothing and is not audited.
  assert.equal((await management(f, "DELETE", randomUUID())).status, 204);

  const lines = f.auditLines();
  assert.deepEqual(
    lines.map((l) => [l.action, l.outcome]),
    [
      ["token-put", "stored"],
      ["token-put", "refused"],
      ["token-remove", undefined],
    ],
  );
  for (const line of lines) {
    assert.equal(line.ref, ref);
    assert.equal(line.host, "127.0.0.1");
    assert.equal(line.uid, 501);
    assert.ok(line.instanceId);
  }
  assert.ok(!JSON.stringify(lines).includes(SECRET));

  // A refused put names neither a ref that is no ref nor a host that is no origin.
  const bad = await management(f, "PUT", "not-a-ref", { ...record, origin: "nope" });
  assert.equal(bad.status, 400);
  const last = f.auditLines().at(-1);
  assert.deepEqual(
    [last.action, last.outcome, "ref" in last, "host" in last],
    ["token-put", "refused", false, false],
  );
});

test("no log line carries the secret or the request path", async (t) => {
  const f = await startForwarder(t, {
    limits: { ...forwarderLimits, headersMs: 300, maxRequests: 1, maxBodyBytes: 1024 },
  });
  const d = await startDestination(t, (req, res) => {
    if (req.url.includes("/hold")) return;
    res.writeHead(200, { "x-echo": req.url });
    res.end();
  });
  const closed = net.createServer();
  await new Promise((resolve) => closed.listen(0, "127.0.0.1", resolve));
  const closedPort = closed.address().port;
  await new Promise((resolve) => closed.close(resolve));

  const bind = (origin) =>
    put(f, { kind: "telegram-channel", origin, placement: telegram });
  const live = bind(d.origin);
  const send = (ref, target = `/bot${P}/getMe`, extra = {}) =>
    forwarderRequest(f.socket, {
      path: target,
      headers: { [VAULT_TOKEN_HEADER]: f.control(ref) },
      ...extra,
    });

  const codes = [];
  const note = (res) => codes.push(vaultError(res));
  note(await send(randomUUID()));
  note(await send(live, "/getMe"));
  note(await send(bind(`http://127.0.0.1:${closedPort}`)));
  note(await send(bind(`https://127.0.0.1:${d.port}`)));
  const held = send(live, `/bot${P}/getMe/hold`);
  while (d.requests.length === 0) await new Promise((r) => setTimeout(r, 10));
  note(await send(live));
  note(await held);
  note(
    await send(live, undefined, {
      method: "POST",
      headers: { [VAULT_TOKEN_HEADER]: f.control(live), "content-length": "2000" },
      body: "x".repeat(2000),
    }),
  );
  note(await send(live));

  assert.deepEqual(codes, [
    "unknown-token",
    "bad-request",
    "unreachable",
    "tls",
    "busy",
    "timeout",
    "too-large",
    "reflected",
  ]);
  const text = f.logLines.join("\n");
  for (const code of codes) assert.ok(text.includes(code), code);
  assert.ok(!text.includes(SECRET));
  assert.ok(!text.includes("getMe"));
});

test("the body's framing comes from the parsed request, never from Connection", async (t) => {
  const f = await startForwarder(t);
  const d = await startDestination(t, (_req, res) => {
    res.writeHead(200, ["Connection", "content-length", "Content-Length", "5"]);
    res.end("hello");
  });
  const ref = put(f, { origin: d.origin, placement: bearer });
  const smuggled = "GET /smuggled HTTP/1.1\r\nHost: x\r\n\r\n";
  for (const method of ["GET", "DELETE", "POST"]) {
    const answer = await rawRequest(
      f.socket,
      `${method} /x HTTP/1.1\r\nHost: x\r\n${VAULT_TOKEN_HEADER}: ${f.control(ref)}\r\n` +
        `Connection: content-length\r\nContent-Length: ${smuggled.length}\r\n\r\n${smuggled}`,
    );
    assert.match(answer, /^HTTP\/1\.1 200 /);
    assert.match(answer, /\r\ncontent-length: 5\r\n/i);
    assert.ok(answer.endsWith("\r\n\r\nhello"));
  }
  await new Promise((resolve) => setTimeout(resolve, 100));
  assert.deepEqual(
    d.requests.map((r) => [
      r.method,
      r.url,
      r.headers["content-length"],
      r.body.toString(),
    ]),
    ["GET", "DELETE", "POST"].map((method) => [
      method,
      "/x",
      String(smuggled.length),
      smuggled,
    ]),
  );
});

test("a request target with a fragment answers bad-request", async (t) => {
  const f = await startForwarder(t);
  const d = await startDestination(t);
  const header = put(f, { origin: d.origin, placement: bearer });
  const path = put(f, {
    kind: "telegram-channel",
    origin: d.origin,
    placement: telegram,
  });
  for (const [ref, target] of [
    [header, "/x#frag"],
    [path, `/bot${P}/getMe#${P}`],
    [path, `/getMe#/bot${P}`],
  ]) {
    const answer = await rawRequest(
      f.socket,
      `GET ${target} HTTP/1.1\r\nHost: x\r\n${VAULT_TOKEN_HEADER}: ${f.control(ref)}\r\n\r\n`,
    );
    assert.match(answer, /^HTTP\/1\.1 400 /, target);
    assert.match(answer, /agentpier-vault-error: bad-request/i, target);
  }
  assert.equal(d.requests.length, 0);
});

test("TRACE, CONNECT, OPTIONS and other methods are refused and reach no destination", async (t) => {
  const f = await startForwarder(t, { limits: { ...forwarderLimits, maxRequests: 1 } });
  const held = [];
  const d = await startDestination(t, (req, res) => {
    if (req.url === "/hold") held.push(res);
    else res.end("ok");
  });
  const ref = put(f, { origin: d.origin, placement: bearer });
  // One request holds the only place: a refused method must not need one.
  const kept = forwarderRequest(f.socket, {
    path: "/hold",
    headers: { [VAULT_TOKEN_HEADER]: f.control(ref) },
  });
  while (held.length === 0) await new Promise((resolve) => setTimeout(resolve, 10));
  for (const method of ["TRACE", "OPTIONS", "PROPFIND", "PURGE"]) {
    const res = await forwarderRequest(f.socket, {
      method,
      path: "/x",
      headers: { [VAULT_TOKEN_HEADER]: f.control(ref) },
    });
    assert.equal(res.status, 400, method);
    assert.equal(vaultError(res), "bad-request", method);
    assert.equal(res.body.length, 0, method);
  }
  for (const method of ["CONNECT", "FROBNICATE"]) {
    const answer = await rawRequest(
      f.socket,
      `${method} /x HTTP/1.1\r\nHost: x\r\n${VAULT_TOKEN_HEADER}: ${f.control(ref)}\r\n\r\n`,
    );
    assert.match(answer, /^HTTP\/1\.1 400 /, method);
    assert.match(answer, /agentpier-vault-error: bad-request/i, method);
  }
  assert.deepEqual(
    d.requests.map((r) => r.method),
    ["GET"],
  );
  held[0].end("done");
  assert.equal((await kept).status, 200);
  for (const method of ["GET", "HEAD", "POST", "PUT", "PATCH", "DELETE"]) {
    const res = await forwarderRequest(f.socket, {
      method,
      path: "/x",
      headers: { [VAULT_TOKEN_HEADER]: f.control(ref) },
    });
    assert.equal(res.status, 200, method);
  }
});

test("a record that cannot be read is no unknown token and the forwarder stays up", async (t) => {
  const f = await startForwarder(t);
  const d = await startDestination(t);
  const ref = put(f, { origin: d.origin, placement: bearer });
  const broken = randomUUID();
  fs.mkdirSync(path.join(f.tokens.root, `${broken}.json`));
  await assert.rejects(
    forwarderRequest(f.socket, {
      path: "/x",
      headers: { [VAULT_TOKEN_HEADER]: f.control(broken) },
    }),
  );
  const listed = await management(f, "GET");
  assert.equal(listed.status, 200);
  assert.deepEqual(
    json(listed).tokens.map((entry) => entry.ref),
    [ref],
  );
  const res = await forwarderRequest(f.socket, {
    path: "/x",
    headers: { [VAULT_TOKEN_HEADER]: f.control(ref) },
  });
  assert.equal(res.status, 200);
  assert.equal(d.requests.length, 1);
});

const firstAccess = "plain-words-first-access";
const firstRenewal = "plain-words-first-renewal";
const nextRenewal = "plain-words-next-renewal";
const loginFor = (origin) => ({
  kind: "oauth",
  origin,
  tokenEndpoint: `${origin}/oauth/token`,
  clientId: "agentpier-client",
  access: firstAccess,
  refresh: firstRenewal,
  expiresAt: 1_900_000_000_000,
});

test("management: an oauth put answers stored, same, conflict and invalid", async (t) => {
  const f = await startForwarder(t);
  const ref = randomUUID();
  const login = loginFor("https://mcp.example");
  const stored = await management(f, "PUT", ref, { ...login, generation: 5 });
  assert.equal(stored.status, 201);
  assert.deepEqual(json(stored), { result: "stored" });
  assert.equal(f.tokens.get(ref).generation, 1);
  const same = await management(f, "PUT", ref, { ...login, refresh: nextRenewal });
  assert.equal(same.status, 200);
  assert.deepEqual(json(same), { result: "same" });
  assert.equal(f.tokens.get(ref).refresh, firstRenewal);
  const conflict = await management(f, "PUT", ref, { ...login, clientId: "other" });
  assert.equal(conflict.status, 409);
  const invalid = await management(f, "PUT", randomUUID(), { ...login, access: "short" });
  assert.equal(invalid.status, 400);
});

test("management: the oauth limit answers 507", async (t) => {
  const f = await startForwarder(t, { maxTokens: 1 });
  const login = loginFor("https://mcp.example");
  assert.equal((await management(f, "PUT", randomUUID(), login)).status, 201);
  assert.equal((await management(f, "PUT", randomUUID(), login)).status, 507);
});

test("the list carries state and never a token", async (t) => {
  const f = await startForwarder(t);
  const ref = randomUUID();
  const login = loginFor("https://mcp.example");
  assert.equal((await management(f, "PUT", ref, login)).status, 201);
  const response = await management(f, "GET");
  const text = response.body.toString();
  const listed = JSON.parse(text);
  const [entry] = listed.tokens;
  assert.deepEqual(
    [entry.generation, entry.state, entry.expiresAt],
    [1, "ok", login.expiresAt],
  );
  assert.deepEqual(
    [entry.ref, entry.kind, entry.tokenEndpoint],
    [ref, "oauth", login.tokenEndpoint],
  );
  assert.ok(!text.includes(firstAccess) && !text.includes(firstRenewal));
});

test("the audit line of an oauth put names ref and host only", async (t) => {
  const f = await startForwarder(t);
  const ref = randomUUID();
  const login = loginFor("https://mcp.example");
  assert.equal((await management(f, "PUT", ref, login)).status, 201);
  assert.equal(
    (await management(f, "PUT", ref, { ...login, clientId: "other" })).status,
    409,
  );
  const lines = f.auditLines();
  assert.deepEqual(
    lines.map((line) => [line.action, line.outcome, line.ref, line.host]),
    [
      ["token-put", "stored", ref, "mcp.example"],
      ["token-put", "refused", ref, "mcp.example"],
    ],
  );
  for (const line of lines) {
    assert.equal("tokenEndpoint" in line || "clientId" in line, false);
    assert.equal("origin" in line, false);
  }
  const text = JSON.stringify(lines);
  assert.ok(!text.includes(firstAccess) && !text.includes(firstRenewal));
});
