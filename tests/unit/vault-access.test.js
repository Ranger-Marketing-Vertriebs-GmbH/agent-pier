import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import test from "node:test";
import { createKeyBackend } from "../../server/features/ssh/key-backend.js";
import {
  accessForSocket,
  forgetVaultAccess,
  forwardAccessProblem,
  sendWithAccess,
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

test("a client that throws at once does not leave its failed probe behind", async (t) => {
  const dir = dataDir(t);
  let calls = 0;
  const instance = new VaultAccess({
    dataDir: dir,
    socket: path.join(dir, "s.sock"),
    client: () => {
      calls += 1;
      if (calls === 1) throw new Error("no client");
      return { versionInfo: async () => ({ version: 10, digestKnown: true }) };
    },
  });
  await assert.rejects(instance.refresh(), { message: "no client" });
  assert.equal((await instance.refresh()).version, 10);
  assert.equal(calls, 2);
});

test("a rejected refresh reaches the caller and changes no state", async (t) => {
  const dir = dataDir(t);
  const unreachable = () =>
    Object.assign(new Error("The SSH key vault is not reachable"), {
      code: "SSH_VAULT_UNREACHABLE",
    });
  const instance = new VaultAccess({
    dataDir: dir,
    socket: path.join(dir, "r.sock"),
    client: () => ({
      versionInfo: async () => {
        throw unreachable();
      },
    }),
  });
  instance.observe({ version: 10, digestKnown: true });
  instance.refused = true;
  let attempts = 0;
  await assert.rejects(
    instance.run(async () => {
      attempts += 1;
      throw denied();
    }),
    { code: "SSH_VAULT_UNREACHABLE" },
  );
  assert.equal(attempts, 1);
  assert.equal(instance.refused, true);
  assert.equal(instance.protocol, 10);
  assert.equal(instance.digestKnown, true);
});

test("ten runs refused at once share one version probe", async (t) => {
  const dir = dataDir(t);
  let probes = 0;
  let open;
  const gate = new Promise((resolve) => (open = resolve));
  const instance = new VaultAccess({
    dataDir: dir,
    socket: path.join(dir, "c.sock"),
    client: () => ({
      versionInfo: async () => {
        probes += 1;
        await gate;
        return { version: 10, digestKnown: true };
      },
    }),
  });
  const firsts = new Set();
  const runs = Array.from({ length: 10 }, (_, i) =>
    instance.run(async (k) => {
      if (!firsts.has(i)) {
        firsts.add(i);
        throw denied();
      }
      return k;
    }),
  );
  await new Promise((resolve) => setImmediate(resolve));
  open();
  const keys = await Promise.all(runs);
  assert.equal(probes, 1);
  assert.deepEqual(new Set(keys), new Set([readAccessKey(dir)]));
});

// Breaks the key folder of `dir` in one of three ways.
const breakages = {
  "folder-mode": (dir) => fs.mkdirSync(path.join(dir, "vault-access"), { mode: 0o755 }),
  "file-mode": (dir) => {
    fs.mkdirSync(path.join(dir, "vault-access"), { mode: 0o700 });
    fs.writeFileSync(path.join(dir, "vault-access", "key"), "A".repeat(43), {
      mode: 0o640,
    });
    fs.chmodSync(path.join(dir, "vault-access", "key"), 0o640);
  },
  "file-type": (dir) => {
    fs.mkdirSync(path.join(dir, "vault-access"), { mode: 0o700 });
    execFileSync("mkfifo", ["-m", "600", path.join(dir, "vault-access", "key")]);
  },
};

for (const [reason, breakIt] of Object.entries(breakages))
  test(`an unusable key folder (${reason}) still builds the vault backend`, async (t) => {
    const dir = dataDir(t);
    fs.chmodSync(dir, 0o700);
    breakIt(dir);
    fs.chmodSync(
      path.join(dir, "vault-access"),
      reason === "folder-mode" ? 0o755 : 0o700,
    );
    const socket = path.join(dir, `u-${reason}.sock`);
    t.after(() => forgetVaultAccess(socket));
    const lines = [];
    const log = { warn: (line) => lines.push(line), info() {}, error() {} };
    const backend = createKeyBackend({ dataDir: dir, enrollment: { socket }, log });
    assert.equal(backend.mode, "vault");
    const { access } = backend;
    assert.equal(access.problem, reason);
    access.observe({ version: 10, digestKnown: true });
    assert.equal(access.key(), null);
    assert.equal(lines.length, 1);
    assert.ok(lines[0].includes(path.join(dir, "vault-access")));
    assert.ok(lines[0].includes(reason));
  });

test("a repaired key folder recovers on the next refresh", async (t) => {
  const dir = dataDir(t);
  fs.mkdirSync(path.join(dir, "vault-access"), { mode: 0o700 });
  fs.chmodSync(path.join(dir, "vault-access"), 0o755);
  const lines = [];
  const instance = new VaultAccess({
    dataDir: dir,
    socket: path.join(dir, "fix.sock"),
    client: stubClient([10]).client,
    log: { warn: (line) => lines.push(line) },
  });
  assert.equal(instance.problem, "folder-mode");
  await instance.refresh();
  assert.equal(instance.key(), null);
  assert.equal(lines.length, 1, "the same reason is logged once");
  fs.chmodSync(path.join(dir, "vault-access"), 0o700);
  await instance.refresh();
  assert.equal(instance.problem, null);
  assert.equal(instance.key(), readAccessKey(dir));
});

test("sendWithAccess marks refused only when the last answer is a denial", async (t) => {
  for (const [answers, refused] of [
    [["bad-request", "bad-request"], false],
    [["access-denied", "access-denied"], true],
    [["access-denied", "bad-request"], false],
  ]) {
    const { instance } = access(t, [10]);
    instance.observe({ version: 10, digestKnown: true });
    const queue = [...answers];
    const answer = await sendWithAccess(
      instance,
      async () => ({ error: queue.shift() }),
      {
        problem: (reply, keyed) => forwardAccessProblem(reply.error, keyed),
      },
    );
    assert.equal(answer.error, answers[1]);
    assert.equal(instance.refused, refused, answers.join(","));
    assert.equal(instance.standing(), refused ? "key-refused" : null);
  }
});

test("standing names the access problem and onChange hears each change once", async (t) => {
  const { instance } = access(t, [10]);
  const heard = [];
  instance.onChange = () => heard.push(instance.standing());
  assert.equal(instance.standing(), null);
  instance.observe({ version: 9 });
  assert.equal(instance.standing(), null);
  instance.observe({ version: 10, digestKnown: false });
  instance.observe({ version: 10, digestKnown: false });
  assert.equal(instance.standing(), "key-unknown");
  instance.observe({ version: 10, digestKnown: true });
  await assert.rejects(
    instance.run(async () => {
      throw denied();
    }),
    { code: "SSH_VAULT_ACCESS_DENIED" },
  );
  assert.equal(instance.standing(), "key-refused");
  await instance.run(async () => "ok");
  await instance.run(async () => "ok");
  assert.deepEqual(heard, [null, "key-unknown", null, "key-refused", null]);
  // A listener that throws never fails a request.
  instance.onChange = () => {
    throw new Error("listener");
  };
  instance.observe({ version: 9 });
  assert.equal(instance.protocol, 9);
});

test("an unusable key file stands before every other answer", (t) => {
  const dir = dataDir(t);
  fs.mkdirSync(path.join(dir, "vault-access"));
  fs.chmodSync(path.join(dir, "vault-access"), 0o755);
  const instance = new VaultAccess({
    dataDir: dir,
    socket: path.join(dir, "u.sock"),
    log: { warn: () => {} },
    client: stubClient([9]).client,
  });
  assert.equal(instance.standing(), "key-unusable");
  instance.observe({ version: 10, digestKnown: false });
  assert.equal(instance.standing(), "key-unusable");
});
