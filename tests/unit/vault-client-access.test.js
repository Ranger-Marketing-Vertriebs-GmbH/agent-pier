import assert from "node:assert/strict";
import { randomBytes } from "node:crypto";
import fs from "node:fs";
import net from "node:net";
import path from "node:path";
import test, { after } from "node:test";
import ssh2 from "ssh2";
import {
  AgentFrameReader,
  agentMessage,
  agentReply,
  WireReader,
  wireString,
} from "../../server/features/ssh/ssh-agent-protocol.js";
import { accessDigest } from "../../server/features/ssh/vault-access-wire.js";
import { accessForSocket, VaultAccess } from "../../server/features/ssh/vault-access.js";
import { VaultClient } from "../../server/features/ssh/vault-client.js";
import { createVaultDaemonFixture } from "../helpers/vault-daemon-fixture.js";

const { layout, start, cleanup } = createVaultDaemonFixture();
after(cleanup);

const quiet = { warn() {} };

async function daemon(t, { digest } = {}) {
  const l = layout([{ instanceId: "a", ...(digest ? { accessDigest: digest } : {}) }]);
  const d = start(l);
  t.after(async () => {
    if (d.child.exitCode === null) d.child.kill("SIGTERM");
    await d.exited;
  });
  await d.ready;
  const socket = l.entries[0].socket;
  return { l, d, socket, auditFile: path.join(l.state, "audit.log") };
}

const auditActions = (file) =>
  fs.existsSync(file)
    ? fs
        .readFileSync(file, "utf8")
        .trim()
        .split("\n")
        .filter(Boolean)
        .map((line) => JSON.parse(line).action)
    : [];

test("identities and signatures work keyed against the daemon", async (t) => {
  const { socket, l } = await daemon(t);
  const access = accessForSocket(socket);
  const client = new VaultClient({ socket, access });
  const line = await client.generate();
  const blob = Buffer.from(line.split(" ")[1], "base64");
  assert.equal(access.protocol, 10);
  assert.equal(access.digestKnown, true);
  assert.ok((await client.identities()).some((listed) => listed.equals(blob)));
  const data = Buffer.from("signed through the key");
  const reply = new WireReader(await client.sign(blob, data));
  assert.equal(reply.text(), "ssh-ed25519");
  assert.equal(ssh2.utils.parseKey(line).verify(data, reply.string()), true);
  // Without the access the same client is refused.
  await assert.rejects(new VaultClient({ socket }).identities(), {
    code: "SSH_VAULT_ACCESS_DENIED",
  });
  assert.equal(l.accessKey.length, 43);
});

test("a cached protocol 9 against a protocol 10 daemon is refused once, re-probes and succeeds", async (t) => {
  const { socket, auditFile } = await daemon(t);
  const access = accessForSocket(socket);
  access.observe({ version: 9 });
  const client = new VaultClient({ socket, access });
  assert.deepEqual(await client.identities(), []);
  assert.equal(access.protocol, 10);
  assert.equal(access.refused, false);
  // The first, unkeyed try was refused (and audited).
  assert.deepEqual(auditActions(auditFile), ["access-denied"]);
});

// A vault of protocol 9: FAILURE to unknown extensions, version 9, an empty listing.
async function protocol9Agent(t) {
  const dir = fs.mkdtempSync("/tmp/apv-");
  const socket = path.join(dir, "a.sock");
  const received = [];
  const server = net.createServer((connection) => {
    const reader = new AgentFrameReader();
    connection.on("error", () => {});
    connection.on("data", (chunk) => {
      for (const frame of reader.push(chunk)) {
        received.push(frame);
        const name =
          frame[0] === agentMessage.EXTENSION ? new WireReader(frame, 1).text() : null;
        if (name === "version@agentpier.dev")
          connection.write(agentReply.extensionResponse(u32(9)));
        else if (frame[0] === agentMessage.REQUEST_IDENTITIES)
          connection.write(agentReply.identities([]));
        else connection.write(agentReply.failure());
      }
    });
  });
  await new Promise((resolve) => server.listen(socket, resolve));
  t.after(() => {
    server.close();
    fs.rmSync(dir, { recursive: true, force: true });
  });
  return { dir, socket, received };
}

function u32(value) {
  const buffer = Buffer.alloc(4);
  buffer.writeUInt32BE(value);
  return buffer;
}

test("against a protocol 9 agent with a cached protocol 10 the call succeeds and the access learns 9", async (t) => {
  const agent = await protocol9Agent(t);
  const access = new VaultAccess({
    dataDir: agent.dir,
    socket: agent.socket,
    log: quiet,
  });
  access.observe({ version: 10 });
  const client = new VaultClient({ socket: agent.socket, access });
  assert.deepEqual(await client.identities(), []);
  // The access frame went first on the same connection.
  assert.equal(new WireReader(agent.received[0], 1).text(), "access@agentpier.dev");
  await access.refresh();
  assert.equal(access.protocol, 9);
  assert.equal(access.digestKnown, null);
  // From now on the request goes unkeyed.
  const before = agent.received.length;
  assert.deepEqual(await client.identities(), []);
  assert.deepEqual(
    agent.received.slice(before).map((frame) => frame[0]),
    [agentMessage.REQUEST_IDENTITIES],
  );
});

test("a daemon that knows another key's digest refuses: SSH_VAULT_ACCESS_DENIED, refused, no key in the error", async (t) => {
  const other = randomBytes(32).toString("base64url");
  // Enrolled with another key's digest: the access's key does not match it.
  const { socket, l } = await daemon(t, { digest: accessDigest(other) });
  const access = accessForSocket(socket);
  const client = new VaultClient({ socket, access });
  const error = await client.identities().then(
    () => assert.fail("served"),
    (failure) => failure,
  );
  assert.equal(error.code, "SSH_VAULT_ACCESS_DENIED");
  assert.equal(access.refused, true);
  assert.equal(access.digestKnown, true);
  for (const text of [String(error), error.stack, JSON.stringify(error)]) {
    assert.equal(text.includes(l.accessKey), false);
    assert.equal(text.includes(other), false);
  }
});

test("without a usable key the request is not sent, the denial is reported, a repaired folder works", async (t) => {
  const dir = fs.mkdtempSync("/tmp/apv-");
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  // A key folder others can read is unusable.
  fs.mkdirSync(path.join(dir, "vault-access"), { mode: 0o755 });
  fs.chmodSync(path.join(dir, "vault-access"), 0o755);
  const socket = path.join(dir, "a.sock");
  const received = [];
  const server = net.createServer((connection) => {
    const reader = new AgentFrameReader();
    connection.on("error", () => {});
    connection.on("data", (chunk) => {
      for (const frame of reader.push(chunk)) {
        received.push(frame);
        if (new WireReader(frame, 1).text() === "version@agentpier.dev")
          connection.write(
            agentReply.extensionResponse(
              Buffer.concat([
                u32(10),
                ...["", ""].map(wireString),
                u32(0),
                wireString(""),
                u32(0),
                wireString(""),
                u32(0),
                u32(1),
              ]),
            ),
          );
        // Stands in for a vault that knows the repaired key.
        else if (new WireReader(frame, 1).text() === "access@agentpier.dev")
          connection.write(agentReply.success());
        else if (frame[0] === agentMessage.REQUEST_IDENTITIES)
          connection.write(agentReply.identities([]));
        else
          connection.end(
            Buffer.concat([
              u32(1 + 4 + 13),
              Buffer.from([agentMessage.EXTENSION_FAILURE]),
              wireString("access-denied"),
            ]),
          );
      }
    });
  });
  await new Promise((resolve) => server.listen(socket, resolve));
  t.after(() => server.close());
  const access = new VaultAccess({ dataDir: dir, socket, log: quiet });
  assert.equal(access.problem, "folder-mode");
  const client = new VaultClient({ socket, access });
  await assert.rejects(client.identities(), { code: "SSH_VAULT_ACCESS_DENIED" });
  assert.equal(access.refused, true);
  assert.equal(access.problem, "folder-mode");
  // Only version probes reached the vault: the request itself was never sent.
  assert.ok(received.length > 0);
  for (const frame of received) {
    const name =
      frame[0] === agentMessage.EXTENSION ? new WireReader(frame, 1).text() : null;
    assert.equal(name, "version@agentpier.dev");
    assert.equal(frame.includes(Buffer.from("null")), false);
  }
  // A repaired folder: the re-probe of the next call reads the key, and it works.
  fs.chmodSync(path.join(dir, "vault-access"), 0o700);
  assert.deepEqual(await client.identities(), []);
  assert.equal(access.problem, null);
  assert.equal(access.refused, false);
  assert.ok(
    received.some(
      (frame) =>
        frame[0] === agentMessage.EXTENSION &&
        new WireReader(frame, 1).text() === "access@agentpier.dev",
    ),
  );
});
