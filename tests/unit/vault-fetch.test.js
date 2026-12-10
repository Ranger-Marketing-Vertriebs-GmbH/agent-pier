import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import fs from "node:fs";
import http from "node:http";
import net from "node:net";
import path from "node:path";
import { ssh as enSsh } from "../../server/lib/i18n/en/ssh.js";
import test from "node:test";
import { forwardExchange } from "../../server/features/github-broker/vault-exchange.js";
import { createVaultFetch } from "../../server/features/ssh/vault-fetch.js";
import { VAULT_TOKEN_PLACEHOLDER } from "../../server/features/ssh/vault-token-wire.js";
import {
  scriptedAccess,
  startDestination,
  startForwarder,
} from "../helpers/vault-forwarder-fixture.js";

const SECRET = `made-up-token-${randomUUID()}`;
const PATH_SECRET = `made-up-path-${randomUUID()}`;

// A forwarder holding one header record for the destination's origin.
async function setUp(t, handler) {
  const d = await startDestination(t, handler);
  const f = await startForwarder(t);
  const ref = randomUUID();
  f.tokens.put({
    ref,
    kind: "plane",
    origin: d.origin,
    placement: { in: "header", name: "x-api-key", prefix: "" },
    secret: SECRET,
  });
  const observed = [];
  const fetchImpl = createVaultFetch({
    socket: f.socket,
    ref,
    origin: () => d.origin,
    onReachability: (reachable) => observed.push(reachable),
  });
  return { d, f, ref, fetchImpl, observed };
}

// Every text an error carries: message, stack and its own fields.
const errorText = (error) =>
  [
    String(error?.message),
    String(error?.stack),
    JSON.stringify(error, Object.getOwnPropertyNames(error ?? {})),
  ].join("\n");

async function rejection(promise) {
  try {
    await promise;
  } catch (error) {
    return error;
  }
  assert.fail("expected a rejection");
}

test("a JSON POST arrives with its body, content type and the token", async (t) => {
  const { d, fetchImpl, observed } = await setUp(t, (_req, res) =>
    res.end('{"answer":2}'),
  );
  const response = await fetchImpl(`${d.origin}/api?x=1`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: '{"a":1}',
  });
  assert.equal(response.ok, true);
  assert.equal(response.status, 200);
  assert.deepEqual(await response.json(), { answer: 2 });
  assert.equal(d.requests.length, 1);
  const [seen] = d.requests;
  assert.equal(seen.method, "POST");
  assert.equal(seen.url, "/api?x=1");
  assert.equal(seen.body.toString(), '{"a":1}');
  assert.equal(seen.headers["content-type"], "application/json");
  assert.equal(seen.headers["x-api-key"], SECRET);
  assert.equal(seen.headers["agentpier-vault-token"], undefined);
  assert.deepEqual(observed, [true]);
});

test("a FormData body arrives as multipart with its boundary", async (t) => {
  const { d, fetchImpl } = await setUp(t);
  const form = new FormData();
  form.append("model", "whisper-1");
  form.append("file", new Blob(["RIFF-audio"], { type: "audio/wav" }), "a.wav");
  const response = await fetchImpl(`${d.origin}/upload`, { method: "POST", body: form });
  assert.equal(response.status, 200);
  await response.arrayBuffer();
  const [seen] = d.requests;
  const match = /^multipart\/form-data; boundary=(.+)$/.exec(
    seen.headers["content-type"],
  );
  assert.ok(match, "multipart content type with a boundary");
  const body = seen.body.toString();
  assert.ok(body.includes(`--${match[1]}`));
  assert.ok(body.includes('name="model"'));
  assert.ok(body.includes("whisper-1"));
  assert.ok(body.includes('filename="a.wav"'));
  assert.ok(body.includes("RIFF-audio"));
  assert.equal(Number(seen.headers["content-length"]), seen.body.length);
});

test("the response body streams", async (t) => {
  let finish;
  const released = new Promise((resolve) => {
    finish = resolve;
  });
  const { d, fetchImpl } = await setUp(t, (_req, res) => {
    res.writeHead(200, { "Content-Type": "text/plain" });
    res.write("first");
    released.then(() => res.end("last"));
  });
  const response = await fetchImpl(`${d.origin}/stream`);
  const reader = response.body.getReader();
  const first = await reader.read();
  assert.equal(Buffer.from(first.value).toString(), "first");
  finish();
  let rest = "";
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    rest += Buffer.from(value).toString();
  }
  assert.equal(rest, "last");
});

test("a body cancelled mid-stream closes the connection", async (t) => {
  let closed;
  const upstreamClosed = new Promise((resolve) => {
    closed = resolve;
  });
  const { d, fetchImpl } = await setUp(t, (req, res) => {
    req.socket.once("close", closed);
    res.writeHead(200);
    res.write("first");
  });
  const response = await fetchImpl(`${d.origin}/stream`);
  const reader = response.body.getReader();
  assert.equal(Buffer.from((await reader.read()).value).toString(), "first");
  await reader.cancel();
  // The forwarder ends the upstream request once its client has gone.
  await upstreamClosed;
});

test("an abort after the answer errors the streaming body", async (t) => {
  const { d, fetchImpl } = await setUp(t, (_req, res) => {
    res.writeHead(200);
    res.write("first");
  });
  const controller = new AbortController();
  const reason = new Error("stop now");
  const response = await fetchImpl(`${d.origin}/stream`, { signal: controller.signal });
  const reader = response.body.getReader();
  await reader.read();
  controller.abort(reason);
  await assert.rejects(reader.read(), (error) => error === reason);
});

test("a HEAD answer has no body", async (t) => {
  const { d, fetchImpl } = await setUp(t);
  const response = await fetchImpl(`${d.origin}/x`, { method: "HEAD" });
  assert.equal(response.status, 200);
  assert.equal(response.body, null);
  assert.equal(d.requests[0].method, "HEAD");
});

test("an invalid request is refused without its URL", async () => {
  const fetchImpl = createVaultFetch({ socket: "/tmp/apv-none.sock", ref: randomUUID() });
  for (const input of [
    "https://u:made-up-pass@api.example/x",
    "not a url made-up-path",
  ]) {
    const error = await rejection(fetchImpl(input));
    assert.ok(error instanceof TypeError);
    assert.equal(error.message, "Invalid request");
    assert.ok(!errorText(error).includes("made-up"));
  }
});

test("a socket that answers no HTTP rejects as unreachable", async (t) => {
  const folder = fs.mkdtempSync("/tmp/apv-");
  const socket = path.join(folder, "junk.sock");
  const server = net.createServer((connection) => {
    connection.on("error", () => {});
    connection.end("not http at all\r\n\r\n");
  });
  await new Promise((resolve) => server.listen(socket, resolve));
  t.after(() => {
    server.close();
    fs.rmSync(folder, { recursive: true, force: true });
  });
  const observed = [];
  const fetchImpl = createVaultFetch({
    socket,
    ref: randomUUID(),
    onReachability: (reachable) => observed.push(reachable),
  });
  await assert.rejects(fetchImpl("http://127.0.0.1:9/x"), {
    code: "SSH_VAULT_UNREACHABLE",
  });
  assert.deepEqual(observed, [false]);
});

test("a URL of another origin is rejected before anything is sent", async (t) => {
  const { d, fetchImpl, observed } = await setUp(t);
  const error = await rejection(fetchImpl("https://evil.example/x"));
  assert.ok(error instanceof TypeError);
  assert.equal(error.code, "VAULT_FETCH_ORIGIN");
  assert.equal(d.requests.length, 0);
  assert.deepEqual(observed, []);
});

test("a 3xx rejects like redirect: error", async (t) => {
  const { d, fetchImpl, observed } = await setUp(t, (_req, res) => {
    res.writeHead(302, { Location: `${d.origin}/elsewhere` });
    res.end("moved");
  });
  await assert.rejects(fetchImpl(`${d.origin}/old`), TypeError);
  assert.equal(d.requests.length, 1);
  assert.deepEqual(observed, [true]);
});

test("a 204 answers without a body", async (t) => {
  const { d, fetchImpl } = await setUp(t, (_req, res) => {
    res.writeHead(204);
    res.end();
  });
  const response = await fetchImpl(`${d.origin}/empty`, { method: "DELETE" });
  assert.equal(response.status, 204);
  assert.equal(response.body, null);
});

test("a status the Fetch API does not know rejects as fetch failed", async (t) => {
  const { d, fetchImpl } = await setUp(t, (_req, res) => {
    res.writeHead(999);
    res.end("odd");
  });
  await assert.rejects(fetchImpl(`${d.origin}/odd`), TypeError);
});

test("a vault failure rejects with its reason", async (t) => {
  const { d, f, fetchImpl, observed } = await setUp(t);
  const unknown = createVaultFetch({ socket: f.socket, ref: randomUUID() });
  const error = await rejection(unknown(`${d.origin}/x`));
  assert.equal(error.code, "VAULT_FORWARD_FAILED");
  assert.equal(error.reason, "unknown-token");
  assert.equal(d.requests.length, 0);
  // A response the destination sends keeps its status: only the vault's header fails.
  const ok = await fetchImpl(`${d.origin}/y`);
  assert.equal(ok.status, 200);
  await ok.text();
  assert.deepEqual(observed, [true]);
});

test("an aborted signal ends the request and rejects with its reason", async (t) => {
  let closed;
  const upstreamClosed = new Promise((resolve) => {
    closed = resolve;
  });
  const { d, fetchImpl } = await setUp(t, (req) => {
    // Never answers; notices when the forwarder ends the upstream request.
    req.socket.once("close", closed);
  });
  const controller = new AbortController();
  const reason = new Error("stop now");
  const pending = fetchImpl(`${d.origin}/slow`, {
    method: "POST",
    body: "x",
    signal: controller.signal,
  });
  while (d.requests.length === 0 || d.requests[0].body === null)
    await new Promise((resolve) => setTimeout(resolve, 5));
  controller.abort(reason);
  await assert.rejects(pending, (error) => error === reason);
  await upstreamClosed;

  const early = new AbortController();
  early.abort(reason);
  await assert.rejects(
    fetchImpl(`${d.origin}/never`, { signal: early.signal }),
    (error) => error === reason,
  );
  assert.equal(d.requests.length, 1);
});

test("a socket nobody serves rejects as unreachable and reports it", async (t) => {
  const folder = fs.mkdtempSync("/tmp/apv-");
  t.after(() => fs.rmSync(folder, { recursive: true, force: true }));
  const observed = [];
  const fetchImpl = createVaultFetch({
    socket: path.join(folder, "none.http.sock"),
    ref: randomUUID(),
    onReachability: (reachable) => observed.push(reachable),
  });
  await assert.rejects(fetchImpl("http://127.0.0.1:9/x"), {
    code: "SSH_VAULT_UNREACHABLE",
  });
  assert.deepEqual(observed, [false]);
});

test("no rejection carries the URL", async (t) => {
  const d = await startDestination(t, (_req, res) => {
    res.writeHead(301, { Location: "/moved" });
    res.end();
  });
  const f = await startForwarder(t);
  const ref = randomUUID();
  f.tokens.put({
    ref,
    kind: "telegram-channel",
    origin: d.origin,
    placement: { in: "path", prefix: "bot" },
    secret: PATH_SECRET,
  });
  const target = `${d.origin}/bot${VAULT_TOKEN_PLACEHOLDER}/secret-path`;
  const folder = fs.mkdtempSync("/tmp/apv-");
  t.after(() => fs.rmSync(folder, { recursive: true, force: true }));
  const errors = [
    // The destination's 301.
    await rejection(createVaultFetch({ socket: f.socket, ref })(target)),
    // Another origin than the record's.
    await rejection(
      createVaultFetch({ socket: f.socket, ref, origin: () => "https://api.example" })(
        target,
      ),
    ),
    // A ref the vault lacks.
    await rejection(createVaultFetch({ socket: f.socket, ref: randomUUID() })(target)),
    // No vault.
    await rejection(
      createVaultFetch({ socket: path.join(folder, "none.sock"), ref })(target),
    ),
  ];
  assert.ok(errors[0] instanceof TypeError);
  assert.deepEqual(
    errors.slice(1).map((error) => error.code),
    ["VAULT_FETCH_ORIGIN", "VAULT_FORWARD_FAILED", "SSH_VAULT_UNREACHABLE"],
  );
  for (const error of errors) {
    const text = errorText(error);
    assert.ok(!text.includes("secret-path"), text);
    assert.ok(!text.includes(VAULT_TOKEN_PLACEHOLDER), text);
    assert.ok(!text.includes(d.origin), text);
    assert.ok(!text.includes(PATH_SECRET), text);
  }
  assert.equal(d.requests.length, 1);
  assert.ok(!d.requests[0].url.includes(VAULT_TOKEN_PLACEHOLDER));
  assert.equal(d.requests[0].url, `/bot${PATH_SECRET}/secret-path`);
});

// A stand-in forwarder on a Unix socket: records each request's control header and
// body, and answers with the next of `answers` ("ok", or a vault failure code).
async function stubForwarder(t, answers) {
  const folder = fs.mkdtempSync("/tmp/apv-");
  const socket = path.join(folder, "f.sock");
  const seen = [];
  const server = http.createServer((req, res) => {
    const chunks = [];
    req.on("data", (chunk) => chunks.push(chunk));
    req.on("end", () => {
      seen.push({
        control: req.headers["agentpier-vault-token"],
        headers: JSON.stringify(req.rawHeaders),
        body: Buffer.concat(chunks).toString(),
      });
      const answer = answers.shift() ?? "ok";
      if (answer === "ok") return res.end("fine");
      const status = { "access-denied": 403, "bad-request": 400 }[answer] ?? 502;
      res.writeHead(status, { "AgentPier-Vault-Error": answer, "Content-Length": 0 });
      res.end();
    });
  });
  await new Promise((resolve) => server.listen(socket, resolve));
  t.after(async () => {
    server.closeAllConnections();
    await new Promise((resolve) => server.close(resolve));
    fs.rmSync(folder, { recursive: true, force: true });
  });
  return { socket, seen };
}

test("against a protocol-9 vault no request carries the key", async (t) => {
  const { access, key, vault } = scriptedAccess(t, { protocol: 9 });
  const stub = await stubForwarder(t, []);
  const ref = randomUUID();
  const fetchImpl = createVaultFetch({ socket: stub.socket, ref, access });
  for (const init of [undefined, { method: "POST", body: "x" }])
    assert.equal((await fetchImpl("https://api.example/a", init)).status, 200);
  assert.deepEqual(
    stub.seen.map((entry) => entry.control),
    [ref, ref],
  );
  for (const entry of stub.seen) assert.equal(entry.headers.includes(key), false);
  assert.equal(vault.probes, 0);
});

test("against a protocol-10 vault every request carries the key first", async (t) => {
  const { access, key } = scriptedAccess(t, { protocol: 10 });
  const stub = await stubForwarder(t, []);
  const ref = randomUUID();
  const fetchImpl = createVaultFetch({ socket: stub.socket, ref, access });
  for (let i = 0; i < 3; i++) await (await fetchImpl("https://api.example/a")).text();
  assert.deepEqual(
    stub.seen.map((entry) => entry.control),
    [`${key},${ref}`, `${key},${ref}`, `${key},${ref}`],
  );
});

test("nothing probed yet: the first request waits for the probe and goes keyed", async (t) => {
  const { access, key, vault } = scriptedAccess(t, { protocol: null, version: 10 });
  const stub = await stubForwarder(t, []);
  const ref = randomUUID();
  await createVaultFetch({ socket: stub.socket, ref, access })("https://api.example/a");
  assert.equal(vault.probes, 1);
  assert.deepEqual(
    stub.seen.map((entry) => entry.control),
    [`${key},${ref}`],
  );
});

test("an access denial re-probes once and sends the request again", async (t) => {
  const { access, key, vault } = scriptedAccess(t, { protocol: 9, version: 10 });
  const stub = await stubForwarder(t, ["access-denied"]);
  const ref = randomUUID();
  const fetchImpl = createVaultFetch({ socket: stub.socket, ref, access });
  const response = await fetchImpl("https://api.example/a", {
    method: "POST",
    body: "b",
  });
  assert.equal(await response.text(), "fine");
  assert.equal(vault.probes, 1);
  assert.deepEqual(
    stub.seen.map(({ control, body }) => [control, body]),
    [
      [ref, "b"],
      [`${key},${ref}`, "b"],
    ],
  );
  assert.equal(access.refused, false);
});

test("a keyed request a downgraded vault reads as bad-request goes again unkeyed", async (t) => {
  const { access, key, vault } = scriptedAccess(t, { protocol: 10, version: 9 });
  const stub = await stubForwarder(t, ["bad-request"]);
  const ref = randomUUID();
  await createVaultFetch({ socket: stub.socket, ref, access })("https://api.example/a");
  assert.equal(vault.probes, 1);
  assert.deepEqual(
    stub.seen.map((entry) => entry.control),
    [`${key},${ref}`, ref],
  );
});

test("a second denial rejects as access-denied and marks the access refused", async (t) => {
  const { access, key, vault } = scriptedAccess(t, { protocol: 10 });
  const stub = await stubForwarder(t, ["access-denied", "access-denied"]);
  const error = await rejection(
    createVaultFetch({ socket: stub.socket, ref: randomUUID(), access })(
      "https://api.example/a",
    ),
  );
  assert.equal(error.code, "VAULT_FORWARD_FAILED");
  assert.equal(error.reason, "access-denied");
  assert.equal(stub.seen.length, 2);
  assert.equal(vault.probes, 1);
  assert.equal(access.refused, true);
  assert.equal(errorText(error).includes(key), false);
});

test("a keyed bad request after the re-probe is not a refused key", async (t) => {
  const { access, vault } = scriptedAccess(t, { protocol: 10 });
  const stub = await stubForwarder(t, ["bad-request", "bad-request"]);
  const error = await rejection(
    createVaultFetch({ socket: stub.socket, ref: randomUUID(), access })(
      "https://api.example/a",
    ),
  );
  assert.equal(error.reason, "bad-request");
  assert.equal(stub.seen.length, 2);
  assert.equal(vault.probes, 1);
  // The vault read the request as malformed; it did not refuse this installation.
  assert.equal(access.refused, false);
  assert.equal(access.standing(), null);
});

test("with an unusable key file nothing key-like is sent and the denial stands", async (t) => {
  const { access, vault } = scriptedAccess(t, { protocol: 10, unusable: true });
  assert.equal(access.key(), null);
  assert.equal(access.problem, "folder-mode");
  const stub = await stubForwarder(t, ["access-denied", "access-denied"]);
  const ref = randomUUID();
  const error = await rejection(
    createVaultFetch({ socket: stub.socket, ref, access })("https://api.example/a"),
  );
  assert.equal(error.reason, "access-denied");
  assert.deepEqual(
    stub.seen.map((entry) => entry.control),
    [ref, ref],
  );
  assert.equal(vault.probes, 1);
});

// A broker door in front of the stub that hands every request to forwardExchange.
async function door(t, stub, access, ref) {
  const server = http.createServer((req, res) => {
    forwardExchange({ socket: stub.socket, ref, req, res, access });
  });
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  t.after(async () => {
    server.closeAllConnections();
    await new Promise((resolve) => server.close(resolve));
  });
  return `http://127.0.0.1:${server.address().port}`;
}

test("a door retries a request without a body, never one whose body streamed", async (t) => {
  const { access, key, vault } = scriptedAccess(t, { protocol: 9, version: 10 });
  const stub = await stubForwarder(t, ["access-denied", "ok", "access-denied"]);
  const ref = randomUUID();
  const origin = await door(t, stub, access, ref);
  // No body: denied once, probed, sent again keyed.
  const plain = await fetch(`${origin}/a`);
  assert.equal(await plain.text(), "fine");
  assert.deepEqual(
    stub.seen.map((entry) => entry.control),
    [ref, `${key},${ref}`],
  );
  assert.equal(vault.probes, 1);
  // A streamed body is sent once; the denial reaches the client as the vault's access
  // problem and the access is probed for the next request.
  access.protocol = 9;
  const streamed = await fetch(`${origin}/b`, { method: "POST", body: "payload" });
  assert.equal(streamed.status, 503);
  assert.equal(await streamed.text(), `${enSsh.vaultAccessDenied}\n`);
  assert.equal(stub.seen.length, 3);
  assert.deepEqual(stub.seen[2], {
    control: ref,
    headers: stub.seen[2].headers,
    body: "payload",
  });
  await until(() => vault.probes === 2);
  assert.equal(access.protocol, 10);
});

// Generous: only a condition that never comes waits this long.
async function until(check, ms = 10_000) {
  const deadline = Date.now() + ms;
  while (!check()) {
    if (Date.now() > deadline) throw new Error("condition not met in time");
    await new Promise((resolve) => setTimeout(resolve, 10));
  }
}
