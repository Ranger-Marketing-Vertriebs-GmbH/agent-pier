import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import fs from "node:fs";
import http from "node:http";
import path from "node:path";
import test from "node:test";
import { setTimeout as delay } from "node:timers/promises";
import { WebSocketServer } from "ws";
import { createVaultWebSocket } from "../../server/features/ssh/vault-websocket.js";
import { scriptedAccess } from "../helpers/vault-forwarder-fixture.js";

// A WebSocket server on a temporary Unix socket in place of the vault's forwarder; it
// records every connection and every handshake.
async function startSocketServer(t) {
  const folder = fs.mkdtempSync("/tmp/apv-");
  const socket = path.join(folder, "f.sock");
  const connections = [];
  const handshakes = [];
  const server = http.createServer();
  server.on("connection", (raw) => connections.push(raw));
  const wss = new WebSocketServer({ noServer: true, perMessageDeflate: false });
  server.on("upgrade", (req, raw, head) => {
    handshakes.push({ url: req.url, headers: req.headers });
    wss.handleUpgrade(req, raw, head, (ws) => ws.on("error", () => {}));
  });
  await new Promise((resolve) => server.listen(socket, resolve));
  t.after(async () => {
    for (const ws of wss.clients) ws.terminate();
    for (const raw of connections) raw.destroy();
    await new Promise((resolve) => server.close(resolve));
    fs.rmSync(folder, { recursive: true, force: true });
  });
  return { socket, connections, handshakes };
}

function opened(ws) {
  return new Promise((resolve, reject) => {
    ws.once("open", resolve);
    ws.once("error", reject);
  });
}

test("connect refuses another origin before anything is sent", async (t) => {
  const s = await startSocketServer(t);
  const connect = createVaultWebSocket({
    socket: s.socket,
    ref: randomUUID(),
    origin: () => "https://api.deepgram.com",
  });
  for (const url of [
    "wss://other.example/v1/listen",
    // ws: counts as http:, not https:.
    "ws://api.deepgram.com/v1/listen",
    "wss://api.deepgram.com:8443/v1/listen",
  ]) {
    let refused = null;
    try {
      await connect(url);
    } catch (error) {
      refused = error;
    }
    assert.ok(refused instanceof TypeError);
    assert.equal(refused.code, "VAULT_FETCH_ORIGIN");
    assert.equal(refused.message, "The request leaves the token's origin");
  }
  await delay(50);
  assert.equal(s.connections.length, 0);
});

test("wss counts as https and the path and query travel", async (t) => {
  const s = await startSocketServer(t);
  const secure = createVaultWebSocket({
    socket: s.socket,
    ref: randomUUID(),
    origin: () => "https://api.deepgram.com",
  });
  const one = await secure(
    "wss://api.deepgram.com/v1/listen?model=nova-3&keyterm=AgentPier",
  );
  await opened(one);
  one.terminate();
  // A URL object works as well; ws: counts as http:.
  const plain = createVaultWebSocket({
    socket: s.socket,
    ref: randomUUID(),
    origin: () => "http://127.0.0.1:9",
  });
  const two = await plain(new URL("ws://127.0.0.1:9/v1/listen?language=de"));
  await opened(two);
  two.terminate();
  // Without a held origin nothing is checked.
  const unknown = createVaultWebSocket({ socket: s.socket, ref: randomUUID() });
  const three = await unknown("wss://api.deepgram.com/v2/listen");
  await opened(three);
  three.terminate();
  assert.deepEqual(
    s.handshakes.map((handshake) => handshake.url),
    ["/v1/listen?model=nova-3&keyterm=AgentPier", "/v1/listen?language=de", "/v2/listen"],
  );
});

test("the control header names the ref and no Authorization is sent", async (t) => {
  const s = await startSocketServer(t);
  const ref = randomUUID();
  const connect = createVaultWebSocket({
    socket: s.socket,
    ref,
    origin: () => "https://api.deepgram.com",
  });
  const ws = await connect("wss://api.deepgram.com/v1/listen");
  await opened(ws);
  ws.terminate();
  const [{ headers }] = s.handshakes;
  assert.equal(headers["agentpier-vault-token"], ref);
  assert.equal(headers.authorization, undefined);
  // No compression is offered.
  assert.equal(headers["sec-websocket-extensions"], undefined);
});

test("the control header carries the key first only for a protocol-10 vault", async (t) => {
  const s = await startSocketServer(t);
  const ref = randomUUID();
  for (const protocol of [9, 10]) {
    const { access, key } = scriptedAccess(t, { protocol });
    const ws = await createVaultWebSocket({ socket: s.socket, ref, access })(
      "wss://api.deepgram.com/v1/listen",
    );
    await opened(ws);
    ws.terminate();
    const { headers } = s.handshakes.at(-1);
    assert.equal(
      headers["agentpier-vault-token"],
      protocol === 10 ? `${key},${ref}` : ref,
    );
    if (protocol === 9) assert.equal(JSON.stringify(headers).includes(key), false);
  }
});

test("a handshake the vault refuses for the key is not repeated; the access is probed", async (t) => {
  const folder = fs.mkdtempSync("/tmp/apv-");
  const socket = path.join(folder, "f.sock");
  let handshakes = 0;
  const server = http.createServer();
  server.on("upgrade", (_req, raw) => {
    handshakes += 1;
    raw.end(
      "HTTP/1.1 403 Forbidden\r\nAgentPier-Vault-Error: access-denied\r\n" +
        "Content-Length: 0\r\nConnection: close\r\n\r\n",
    );
  });
  await new Promise((resolve) => server.listen(socket, resolve));
  t.after(async () => {
    server.closeAllConnections();
    await new Promise((resolve) => server.close(resolve));
    fs.rmSync(folder, { recursive: true, force: true });
  });
  const { access, vault } = scriptedAccess(t, { protocol: 9, version: 10 });
  const ws = await createVaultWebSocket({ socket, ref: randomUUID(), access })(
    "wss://api.deepgram.com/v1/listen",
  );
  const errors = [];
  ws.on("error", (error) => errors.push(error));
  await new Promise((resolve) => ws.once("close", resolve));
  assert.equal(errors.length, 1);
  assert.equal(handshakes, 1);
  // The probe's answer lands a tick after the probe itself.
  for (let i = 0; i < 100 && access.protocol !== 10; i++) await delay(10);
  assert.equal(vault.probes, 1);
  assert.equal(access.protocol, 10);
});
