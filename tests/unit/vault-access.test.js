import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import test from "node:test";
import { createKeyBackend } from "../../server/features/ssh/key-backend.js";
import {
  accessForSocket,
  forgetVaultAccess,
  VaultAccess,
  vaultAccessFor,
} from "../../server/features/ssh/vault-access.js";
import { readAccessKey } from "../../server/features/ssh/vault-access-key.js";

function dataDir(t) {
  const dir = fs.mkdtempSync("/tmp/apv-");
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  return dir;
}

// A client whose versionInfo answers the given protocols in turn.
function stubClient(versions) {
  const calls = [];
  const client = () => ({
    async versionInfo() {
      const version = versions[Math.min(calls.length, versions.length - 1)];
      calls.push(version);
      return { version, digestKnown: version >= 10 ? true : undefined };
    },
  });
  return { client, calls };
}

const denied = () =>
  Object.assign(new Error("The SSH key vault refused access"), {
    code: "SSH_VAULT_ACCESS_DENIED",
  });

function access(t, versions) {
  const dir = dataDir(t);
  const stub = stubClient(versions);
  const instance = new VaultAccess({
    dataDir: dir,
    socket: path.join(dir, "a.sock"),
    client: stub.client,
  });
  return { instance, stub, key: readAccessKey(dir) };
}

test("a new VaultAccess reads or makes the key and knows no protocol yet", (t) => {
  const { instance, key } = access(t, [9]);
  assert.ok(key);
  assert.equal(instance.protocol, null);
  assert.equal(instance.digestKnown, null);
  assert.equal(instance.refused, false);
  assert.equal(instance.key(), null);
});

test("key() is null for protocol 9 and the key for protocol 10", async (t) => {
  const { instance, key } = access(t, [9, 10]);
  assert.equal((await instance.refresh()).version, 9);
  assert.equal(instance.protocol, 9);
  assert.equal(instance.digestKnown, null);
  assert.equal(instance.key(), null);
  await instance.refresh();
  assert.equal(instance.protocol, 10);
  assert.equal(instance.digestKnown, true);
  assert.equal(instance.key(), key);
  instance.observe({ version: 11, digestKnown: false });
  assert.equal(instance.key(), key);
  assert.equal(instance.digestKnown, false);
});

test("run retries once after an access denial and then succeeds", async (t) => {
  const { instance, stub, key } = access(t, [10]);
  instance.observe({ version: 9 });
  const seen = [];
  const result = await instance.run(async (k) => {
    seen.push(k);
    if (seen.length === 1) throw denied();
    return "done";
  });
  assert.equal(result, "done");
  assert.deepEqual(seen, [null, key]);
  assert.deepEqual(stub.calls, [10]);
  assert.equal(instance.refused, false);
});

test("a second denial sets refused and rethrows; a later success clears it", async (t) => {
  const { instance, stub, key } = access(t, [10]);
  instance.observe({ version: 10 });
  let attempts = 0;
  await assert.rejects(
    instance.run(async () => {
      attempts += 1;
      throw denied();
    }),
    (error) => {
      assert.equal(error.code, "SSH_VAULT_ACCESS_DENIED");
      assert.ok(!String(error).includes(key));
      assert.ok(!String(error.stack).includes(key));
      return true;
    },
  );
  assert.equal(attempts, 2);
  assert.equal(stub.calls.length, 1);
  assert.equal(instance.refused, true);
  assert.equal(await instance.run(async () => "ok"), "ok");
  assert.equal(instance.refused, false);
});

test("run does not retry other errors and honours a custom access test", async (t) => {
  const { instance, stub } = access(t, [10]);
  let attempts = 0;
  await assert.rejects(
    instance.run(async () => {
      attempts += 1;
      throw Object.assign(new Error("down"), { code: "SSH_VAULT_UNREACHABLE" });
    }),
    { code: "SSH_VAULT_UNREACHABLE" },
  );
  assert.equal(attempts, 1);
  assert.equal(stub.calls.length, 0);
  attempts = 0;
  await assert.rejects(
    instance.run(
      async () => {
        attempts += 1;
        throw Object.assign(new Error("closed"), { code: "OTHER" });
      },
      { isAccessProblem: (error) => error.code === "OTHER" },
    ),
    { code: "OTHER" },
  );
  assert.equal(attempts, 2);
  assert.equal(instance.refused, true);
});

test("the registry holds one instance per agent socket and maps its sibling sockets", (t) => {
  const dir = dataDir(t);
  const socket = path.join(dir, "inst.sock");
  t.after(() => forgetVaultAccess(socket));
  assert.equal(accessForSocket(socket), null);
  assert.throws(() => vaultAccessFor(socket), TypeError);
  const first = vaultAccessFor(socket, { dataDir: dir });
  assert.equal(vaultAccessFor(socket), first);
  assert.equal(vaultAccessFor(socket, { dataDir: dir }), first);
  for (const sibling of [
    "inst.sock",
    "inst.relay.sock",
    "inst.http.sock",
    "inst.mail.sock",
  ])
    assert.equal(accessForSocket(path.join(dir, sibling)), first, sibling);
  assert.equal(accessForSocket(path.join(dir, "other.sock")), null);
  assert.equal(accessForSocket(path.join(dir, "inst.other.sock")), null);
  assert.equal(accessForSocket(null), null);
  forgetVaultAccess(socket);
  assert.equal(accessForSocket(socket), null);
});

test("createKeyBackend sets access in vault mode only", (t) => {
  const dir = dataDir(t);
  const socket = path.join(dir, "kb.sock");
  t.after(() => forgetVaultAccess(socket));
  const vault = createKeyBackend({ dataDir: dir, enrollment: { socket } });
  assert.equal(vault.access, vaultAccessFor(socket));
  assert.equal(accessForSocket(socket), vault.access);
  const fileDir = dataDir(t);
  const file = createKeyBackend({ dataDir: fileDir, enrollment: null });
  assert.equal(file.access, undefined);
  assert.equal(fs.existsSync(path.join(fileDir, "vault-access")), false);
});
