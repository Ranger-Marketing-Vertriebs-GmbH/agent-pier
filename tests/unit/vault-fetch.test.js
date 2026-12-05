import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import fs from "node:fs";
import net from "node:net";
import path from "node:path";
import test from "node:test";
import { createVaultFetch } from "../../server/features/ssh/vault-fetch.js";
import { VAULT_TOKEN_PLACEHOLDER } from "../../server/features/ssh/vault-token-wire.js";
import { startDestination, startForwarder } from "../helpers/vault-forwarder-fixture.js";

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
