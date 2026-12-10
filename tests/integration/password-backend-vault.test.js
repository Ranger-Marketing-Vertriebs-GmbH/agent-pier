import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test, { after } from "node:test";
import { createPasswordBackend } from "../../server/features/ssh/password-backend.js";
import { VAULT_PROTOCOL } from "../../server/features/ssh/key-backend-vault.js";
import { SshPasswordStore } from "../../server/features/ssh/ssh-password-store.js";
import { accessForSocket } from "../../server/features/ssh/vault-access.js";
import { VaultClient } from "../../server/features/ssh/vault-client.js";
import { relaySocketFor } from "../../server/features/ssh/vault-relay-wire.js";
import { createVaultDaemonFixture } from "../helpers/vault-daemon-fixture.js";

const { layout, start, cleanup } = createVaultDaemonFixture();
after(cleanup);

const HOST_KEY =
  "ssh-ed25519 AAAAC3NzaC1lZDI1NTE5AAAAIOMqqnkVzrm0SdG6UOoqKLsabgH5C9okWi0dh2l9GKJl";

async function setUp(t) {
  const l = layout([{ instanceId: "a" }]);
  const d = start(l);
  t.after(async () => {
    if (d.child.exitCode === null) d.child.kill("SIGTERM");
    await d.exited;
  });
  await d.ready;
  const socket = l.entries[0].socket;
  const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), "agentpier-password-vault-"));
  t.after(() => fs.rmSync(dataDir, { recursive: true, force: true }));
  const passwords = new SshPasswordStore({ root: path.join(dataDir, "ssh") });
  const backend = createPasswordBackend({
    dataDir,
    keyBackend: { mode: "vault", agentSocket: socket },
    passwords,
  });
  return {
    d,
    socket,
    dataDir,
    passwords,
    backend,
    client: new VaultClient({ socket, access: accessForSocket(socket) }),
  };
}

const binding = (accessId = randomUUID(), revision = randomUUID()) => ({
  accessId,
  revision,
  host: "sftp.example.test",
  port: 22,
  username: "deploy",
  hostKey: HOST_KEY,
});

const revisions = async (client, accessId) =>
  (await client.listPasswords(accessId)).map((entry) => entry.revision).sort();

test("put lands in the vault, never in a file, and has/location agree", async (t) => {
  const { socket, dataDir, backend, client } = await setUp(t);
  const entry = binding();
  assert.equal(await backend.put(entry, "vault only"), "vault");
  const folder = path.join(dataDir, "ssh", "passwords");
  const files = fs.existsSync(folder) ? fs.readdirSync(folder, { recursive: true }) : [];
  assert.deepEqual(files, []);
  assert.equal(await backend.has(entry.accessId, entry.revision), true);
  assert.equal(await backend.has(entry.accessId, randomUUID()), false);
  assert.equal(backend.location(entry.accessId, entry.revision), "vault");
  assert.equal(backend.relay.socket, relaySocketFor(socket));
  assert.match(backend.relay.hostKey, /^ssh-ed25519 /);
  assert.deepEqual(await revisions(client, entry.accessId), [entry.revision]);
  const probed = await backend.probe();
  // The daemon speaks protocol 10, which requires the access key.
  assert.equal(probed.version, 10);
  assert.ok(probed.version >= VAULT_PROTOCOL);
  assert.equal(probed.passwords, 1);
  assert.deepEqual(probed.relay, backend.relay);
  // The same binding again succeeds; another binding for the pair is refused.
  assert.equal(await backend.put(entry, "vault only"), "vault");
  await assert.rejects(backend.put({ ...entry, port: 2222 }, "vault only"), {
    code: "SSH_VAULT_REFUSED",
  });
});

test("remove with revision, keepRevision and neither", async (t) => {
  const { passwords, backend, client } = await setUp(t);
  const accessId = randomUUID();
  const [one, two, three] = [randomUUID(), randomUUID(), randomUUID()].sort();
  for (const revision of [one, two, three])
    await backend.put(binding(accessId, revision), `pw ${revision}`);
  // A file left from before the move is removed with the records.
  passwords.write(accessId, three, "left in a file");
  assert.equal(backend.location(accessId, three), "file");

  await backend.remove(accessId, { revision: one });
  assert.deepEqual(await revisions(client, accessId), [two, three]);
  await backend.remove(accessId, { keepRevision: two });
  assert.deepEqual(await revisions(client, accessId), [two]);
  assert.equal(fs.existsSync(passwords.file(accessId, three)), false);
  assert.equal(backend.location(accessId, three), "vault");
  await backend.remove(accessId);
  assert.deepEqual(await revisions(client, accessId), []);
  assert.equal(await backend.has(accessId, two), false);
  // Nothing left to remove is not an error.
  await backend.remove(accessId);
});

test("reachability is reported to onReachability", async (t) => {
  const { d, backend } = await setUp(t);
  const seen = [];
  backend.onReachability = (reachable) => seen.push(reachable);
  const entry = binding();
  await backend.put(entry, "first");
  await assert.rejects(backend.put({ ...entry, username: "other" }, "first"), {
    code: "SSH_VAULT_REFUSED",
  });
  assert.deepEqual(seen, [true, true]);
  d.child.kill("SIGTERM");
  await d.exited;
  await assert.rejects(backend.put(binding(), "second"), {
    code: "SSH_VAULT_UNREACHABLE",
  });
  await assert.rejects(backend.has(entry.accessId, entry.revision), {
    code: "SSH_VAULT_UNREACHABLE",
  });
  assert.deepEqual(seen, [true, true, false, false]);
});

test("a probe that sees another relay tells onRelayChange once", async (t) => {
  const l = layout([{ instanceId: "a" }]);
  let d = start(l);
  t.after(async () => {
    if (d.child.exitCode === null) d.child.kill("SIGTERM");
    await d.exited;
  });
  await d.ready;
  const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), "agentpier-password-relay-"));
  t.after(() => fs.rmSync(dataDir, { recursive: true, force: true }));
  const backend = createPasswordBackend({
    dataDir,
    keyBackend: { mode: "vault", agentSocket: l.entries[0].socket },
    passwords: new SshPasswordStore({ root: path.join(dataDir, "ssh") }),
  });
  const seen = [];
  backend.onRelayChange = (relay) => seen.push(relay);
  // The relay appears.
  await backend.probe();
  assert.equal(seen.length, 1);
  assert.equal(seen[0].socket, relaySocketFor(l.entries[0].socket));
  const first = seen[0].hostKey;
  // Unchanged: nothing.
  await backend.probe();
  assert.equal(seen.length, 1);
  // A vault that does not answer changes nothing either.
  d.child.kill("SIGTERM");
  await d.exited;
  await assert.rejects(backend.probe());
  assert.equal(seen.length, 1);
  // Back with the same relay: nothing; with a new relay host key: once.
  d = start(l);
  await d.ready;
  await backend.probe();
  assert.equal(seen.length, 1);
  d.child.kill("SIGTERM");
  await d.exited;
  fs.rmSync(path.join(l.state, "501", "a", "relay", "host_ed25519"));
  d = start(l);
  await d.ready;
  await backend.probe();
  assert.equal(seen.length, 2);
  assert.notEqual(seen[1].hostKey, first);
  // A listener that throws never fails the probe.
  backend.onRelayChange = () => {
    throw new Error("listener");
  };
  backend.relay = null;
  assert.ok((await backend.probe()).relay);
});
