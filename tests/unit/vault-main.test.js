import assert from "node:assert/strict";
import { EventEmitter } from "node:events";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { randomBytes } from "node:crypto";
import { accessDigest } from "../../server/features/ssh/vault-access-wire.js";
import { validInstances } from "../../vault/instances.mjs";
import { ensureRelayHostKey, release } from "../../vault/main.mjs";

function scratch(t) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "apv-main-"));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  return dir;
}

test("a hanging ssh-keygen is ended after the timeout and leaves no key behind", async (t) => {
  const dir = scratch(t);
  const keygen = path.join(dir, "keygen");
  fs.writeFileSync(keygen, "#!/bin/sh\nexec sleep 30\n", { mode: 0o755 });
  const folder = path.join(dir, "relay");
  const started = Date.now();
  await assert.rejects(ensureRelayHostKey(folder, { keygen, timeoutMs: 200 }));
  assert.ok(Date.now() - started < 5000, `took ${Date.now() - started} ms`);
  assert.deepEqual(fs.readdirSync(folder), []);
});

test("a new relay host key appears under its final name only once it is complete", async (t) => {
  const dir = scratch(t);
  const folder = path.join(dir, "relay");
  const seen = [];
  const key = await ensureRelayHostKey(folder, {
    keygen: "/usr/bin/ssh-keygen",
    onGenerate: (file) => seen.push(path.basename(file)),
  });
  assert.deepEqual(seen, ["host_ed25519.new"]);
  assert.ok(key.publicLine.startsWith("ssh-ed25519 "));
  assert.deepEqual(fs.readdirSync(folder).sort(), ["host_ed25519", "host_ed25519.pub"]);
  assert.equal(fs.statSync(path.join(folder, "host_ed25519")).mode & 0o777, 0o600);
  const again = await ensureRelayHostKey(folder);
  assert.equal(again.publicLine, key.publicLine);
});

test("connections queued before serving are cut to the server's connection limit", () => {
  const server = new EventEmitter();
  server.maxConnections = 16;
  const served = [];
  server.on("connection", (client) => served.push(client));
  const waiting = Array.from({ length: 20 }, (_, index) => ({
    index,
    destroyed: false,
    resumed: false,
    destroy() {
      this.destroyed = true;
    },
    resume() {
      this.resumed = true;
    },
  }));
  const clients = [...waiting];
  release(server, waiting);
  assert.equal(waiting.length, 0);
  assert.deepEqual(
    served.map((client) => client.index),
    clients.slice(0, 16).map((client) => client.index),
  );
  assert.ok(clients.slice(16).every((client) => client.destroyed && !client.resumed));
  assert.ok(clients.slice(0, 16).every((client) => client.resumed && !client.destroyed));
});

test("an instance carries its valid access digest and null for a missing or bad one", () => {
  const runDir = "/run/apv";
  const digest = accessDigest(randomBytes(32).toString("base64url"));
  const entry = (instanceId, extra) => ({
    uid: 501,
    instanceId,
    socket: `${runDir}/501-${instanceId}.sock`,
    ...extra,
  });
  const lines = [];
  const instances = validInstances(
    [
      entry("a", { accessDigest: digest }),
      entry("b"),
      entry("c", { accessDigest: digest.toUpperCase() }),
      entry("d", { accessDigest: digest.slice(1) }),
      entry("e", { accessDigest: 7 }),
    ],
    runDir,
    (line) => lines.push(line),
  );
  assert.deepEqual(
    instances.map((i) => [i.instanceId, i.accessDigest]),
    [
      ["a", digest],
      ["b", null],
      ["c", null],
      ["d", null],
      ["e", null],
    ],
  );
  assert.equal(instances[0].relaySocket, `${runDir}/501-a.relay.sock`);
  assert.deepEqual(lines, []);
});
