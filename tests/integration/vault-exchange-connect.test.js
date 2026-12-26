// The connect of a broker door to the vault's forwarder socket (vault-exchange.js): a
// Unix socket refuses a connect while its accept queue is full, which a burst of
// requests reaches before the vault accepts, so a refused connect is tried again within
// a bound. A socket file nobody listens on refuses the same way and stands in for the
// full queue here.
import assert from "node:assert/strict";
import fs from "node:fs";
import http from "node:http";
import net from "node:net";
import path from "node:path";
import test from "node:test";
import {
  forwardExchange,
  forwarderConnectLimits,
} from "../../server/features/github-broker/vault-exchange.js";
import { VAULT_TOKEN_HEADER } from "../../server/features/ssh/vault-token-wire.js";

const listening = (server, ...where) =>
  new Promise((resolve) => server.listen(...where, resolve));
const closed = (server) =>
  new Promise((resolve) => {
    server.closeAllConnections?.();
    server.close(resolve);
  });

// A socket file without a listener: connects to it are refused.
async function refusingSocket(t) {
  const dir = fs.mkdtempSync("/tmp/apvx-");
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const bound = path.join(dir, "bound.sock");
  const file = path.join(dir, "f.sock");
  const server = net.createServer();
  await listening(server, bound);
  // The listener's close removes the path it bound, not the file's new name.
  fs.renameSync(bound, file);
  await closed(server);
  return file;
}

// A forwarder on `file` that answers with the request's body and control header.
async function forwarder(t, file) {
  fs.rmSync(file, { force: true });
  const server = http.createServer(async (req, res) => {
    let body = "";
    for await (const chunk of req.setEncoding("utf8")) body += chunk;
    res.end(
      JSON.stringify({
        body,
        ref: req.headers[VAULT_TOKEN_HEADER.toLowerCase()] ?? null,
      }),
    );
  });
  await listening(server, file);
  t.after(() => closed(server));
}

/**
 * A door that sends every request through `socket`. `tries` lists the outcome of each
 * connect to it ("pending", "connected" or the error's code); `sent` resolves with what
 * forwardExchange answered for the request.
 */
async function door(t, socket, connectLimits) {
  const tries = [];
  const connect = net.connect;
  t.mock.method(net, "connect", (...args) => {
    const connection = connect.apply(net, args);
    if (args[0] !== socket) return connection;
    const index = tries.push("pending") - 1;
    connection.once("connect", () => (tries[index] = "connected"));
    connection.once("error", (error) => (tries[index] = error.code));
    return connection;
  });
  let settle;
  const sent = new Promise((resolve) => (settle = resolve));
  const server = http.createServer((req, res) => {
    forwardExchange({ socket, ref: "r1", req, res, access: null, connectLimits }).then(
      settle,
    );
  });
  await listening(server, 0, "127.0.0.1");
  t.after(() => closed(server));
  const request = (body) => {
    const req = http.request({
      host: "127.0.0.1",
      port: server.address().port,
      method: "POST",
      path: "/x",
      agent: false,
    });
    const answer = new Promise((resolve, reject) => {
      req.once("error", reject);
      req.once("response", async (res) => {
        let text = "";
        for await (const chunk of res.setEncoding("utf8")) text += chunk;
        resolve({ status: res.statusCode, text });
      });
    });
    req.end(body);
    return { req, answer };
  };
  return { tries, sent, request };
}

const refusedOnce = (tries) =>
  new Promise((resolve) => {
    const check = () =>
      tries.includes("ECONNREFUSED") ? resolve() : setImmediate(check);
    check();
  });

test("the bound of the connect is three seconds", () => {
  assert.deepEqual(forwarderConnectLimits, {
    waitMs: 3000,
    firstDelayMs: 5,
    maxDelayMs: 200,
  });
});

test("a connect the forwarder socket refuses is tried again and the request arrives whole", async (t) => {
  const file = await refusingSocket(t);
  // A bound far beyond the test: only a listener ends the tries.
  const d = await door(t, file, { waitMs: 600_000 });
  const { answer } = d.request('{"n":1}');
  await refusedOnce(d.tries);
  await forwarder(t, file);
  const got = await answer;
  assert.equal(got.status, 200);
  assert.deepEqual(JSON.parse(got.text), { body: '{"n":1}', ref: "r1" });
  assert.deepEqual(await d.sent, { status: 200, vaultError: null });
  assert.equal(d.tries.at(-1), "connected");
  assert.ok(d.tries.slice(0, -1).every((outcome) => outcome === "ECONNREFUSED"));
});

test("a socket nobody listens on answers 502 once the bound is over, a socket that is gone at once", async (t) => {
  const file = await refusingSocket(t);
  const refusing = await door(t, file, { waitMs: 1000, firstDelayMs: 5, maxDelayMs: 20 });
  const refused = await refusing.request("{}").answer;
  assert.equal(refused.status, 502);
  assert.equal(refused.text, "The key vault is not reachable.\n");
  assert.deepEqual(await refusing.sent, { status: null, vaultError: null });
  assert.ok(refusing.tries.length > 1);
  assert.ok(refusing.tries.every((outcome) => outcome === "ECONNREFUSED"));

  // No file: nothing to wait for, whatever the bound.
  const missing = path.join(path.dirname(file), "missing.sock");
  const gone = await door(t, missing, { waitMs: 600_000 });
  const answer = await gone.request("{}").answer;
  assert.equal(answer.status, 502);
  assert.deepEqual(gone.tries, ["ENOENT"]);
});

test("a client that goes away while the connect is tried again ends the tries", async (t) => {
  const file = await refusingSocket(t);
  // A bound far beyond the test: only the client's going ends the tries.
  const d = await door(t, file, { waitMs: 600_000, firstDelayMs: 5, maxDelayMs: 5 });
  const { req, answer } = d.request("{}");
  answer.catch(() => {});
  await refusedOnce(d.tries);
  req.destroy();
  assert.deepEqual(await d.sent, { status: null, vaultError: null });
  const tried = d.tries.length;
  // Several of the 5 ms waits later no further connect was made.
  await new Promise((resolve) => setTimeout(resolve, 100));
  assert.equal(d.tries.length, tried);
});
