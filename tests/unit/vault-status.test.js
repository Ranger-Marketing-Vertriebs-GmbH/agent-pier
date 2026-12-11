import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import net from "node:net";
import os from "node:os";
import path from "node:path";
import { execFileSync } from "node:child_process";
import {
  createVaultStatus,
  vaultExportCommand,
  vaultSetupAndRestartCommand,
  vaultSetupCommand,
  wireSshVault,
} from "../../server/features/ssh/vault-status.js";
import { runsAsInstalledService } from "../../server/features/operations/service-unit.js";
import {
  VAULT_PROTOCOL,
  createVaultBackend,
} from "../../server/features/ssh/key-backend-vault.js";
import { createFileKeyBackend } from "../../server/features/ssh/key-backend-file.js";
import { VaultAccess } from "../../server/features/ssh/vault-access.js";

const PUBLIC_KEY =
  "ssh-ed25519 AAAAC3NzaC1lZDI1NTE5AAAAIOMqqnkVzrm0SdG6UOoqKLsabgH5C9okWi0dh2l9GKJl";

const unreachable = () =>
  Object.assign(new Error("down"), { code: "SSH_VAULT_UNREACHABLE" });

function fakeVault({ version = VAULT_PROTOCOL, up = true } = {}) {
  const state = { version, up, probes: 0 };
  return Object.assign(state, {
    mode: "vault",
    async probe() {
      state.probes += 1;
      if (!state.up) throw unreachable();
      return state.version;
    },
  });
}

// The key store's rows; `storageOf` answers where each one is (ssh-key-store.js).
const keys = (...rows) => ({ raw: () => rows, storageOf: (row) => row.storage ?? null });

function status(options = {}) {
  const changes = [];
  let clock = 1000;
  const value = createVaultStatus({
    dataDir: os.tmpdir(),
    keyBackend: fakeVault(),
    keyStore: keys(),
    enrollment: { passwordlessSudo: false },
    onChange: () => changes.push(true),
    now: () => clock,
    ...options,
  });
  return { value, changes, advance: (ms) => (clock += ms) };
}

test("file mode: nothing to reach, nothing observed, no sudo claimed", async () => {
  const backend = createFileKeyBackend({ dataDir: os.tmpdir() });
  const { value, changes } = status({
    keyBackend: backend,
    keyStore: keys({ needsAttention: true }, {}),
    // A file-mode instance has no enrollment; even a stray one is not consulted.
    enrollment: { passwordlessSudo: true },
  });
  value.observe(false); // ignored: there is no vault to reach
  const read = await value.read();
  assert.deepEqual(
    { ...read, setupCommand: undefined, exportCommand: undefined },
    {
      mode: "file",
      reachable: true,
      updateNeeded: false,
      passwordlessSudo: false,
      setupCommand: undefined,
      setupAndRestartCommand: null,
      exportCommand: undefined,
      keysNeedingAttention: 1,
      keysInVault: 0,
      passwordsNeedingAttention: 0,
      passwordsInVault: false,
      sftpPasswordsInVault: 0,
      tokensInVault: 0,
      tokensNeedingAttention: 0,
      tokensLeftAsFiles: 0,
      tokensFileReason: null,
      mailPasswordsInVault: 0,
      vaultProtocol: null,
      accessKeyUnknown: false,
      accessKeyRefused: false,
      accessKeyUnusable: null,
    },
  );
  assert.deepEqual(changes, []);
  assert.match(read.setupCommand, /^sudo '.*' '.*scripts\/vault\.mjs' install --user /);
  assert.match(
    read.exportCommand,
    /^sudo '.*' '.*scripts\/vault\.mjs' export --data-dir '/,
  );
});

test("vault mode: reachable, current, with the enrollment's sudo and attention keys", async () => {
  const { value } = status({
    enrollment: { passwordlessSudo: true },
    keyStore: keys(
      { needsAttention: true },
      { needsAttention: true },
      { preVault: true },
    ),
  });
  const read = await value.read();
  assert.equal(read.mode, "vault");
  assert.equal(read.reachable, true);
  assert.equal(read.updateNeeded, false);
  assert.equal(read.passwordlessSudo, true);
  assert.equal(read.keysNeedingAttention, 2);
  // Taking the keys back out is offered in vault mode too.
  assert.equal(read.exportCommand, vaultExportCommand({ dataDir: os.tmpdir() }));
});

test("passwordsNeedingAttention comes from the callback and is 0 in file mode", async () => {
  let count = 3;
  const { value } = status({ passwordsNeedingAttention: () => count });
  assert.equal((await value.read()).passwordsNeedingAttention, 3);
  count = 1;
  assert.equal((await value.read()).passwordsNeedingAttention, 1);
  assert.equal((await status().value.read()).passwordsNeedingAttention, 0);
  const file = status({
    keyBackend: createFileKeyBackend({ dataDir: os.tmpdir() }),
    passwordsNeedingAttention: () => 5,
  });
  assert.equal((await file.value.read()).passwordsNeedingAttention, 0);
});

test("the line's counts: keys and SFTP passwords in the vault, 0 in file mode or when unreadable", async () => {
  const { value } = status({
    keyStore: keys(
      { needsAttention: true, storage: "file" },
      { storage: "vault" },
      // Moved, with a foreign legacy copy: in the vault all the same.
      { preVault: true, needsAttention: true, storage: "vault" },
      // Not moved because the vault was down at the start: no flag, still a file.
      { storage: "file" },
      { storage: "file" },
      { needsAttention: true, storage: "missing" },
    ),
    sftpPasswordsInVault: () => 2,
  });
  const read = await value.read();
  assert.equal(read.keysInVault, 2, "only keys whose storage is the vault count");
  assert.equal(read.sftpPasswordsInVault, 2);
  const file = status({
    keyBackend: createFileKeyBackend({ dataDir: os.tmpdir() }),
    keyStore: keys({}, {}),
    sftpPasswordsInVault: () => 4,
  });
  const fileRead = await file.value.read();
  assert.deepEqual([fileRead.keysInVault, fileRead.sftpPasswordsInVault], [0, 0]);
  const unavailable = () => {
    throw Object.assign(new Error("catalog unavailable"), { status: 503 });
  };
  const broken = await status({
    keyStore: { raw: unavailable },
    sftpPasswordsInVault: unavailable,
  }).value.read();
  assert.deepEqual([broken.keysInVault, broken.sftpPasswordsInVault], [0, 0]);
});

test("an unreadable catalog leaves the attention counts at 0 and the rest answers", async () => {
  const unavailable = () => {
    throw Object.assign(new Error("catalog unavailable"), { status: 503 });
  };
  const { value } = status({
    keyStore: { raw: unavailable },
    passwordsNeedingAttention: unavailable,
    passwordRelay: () => true,
  });
  const read = await value.read();
  assert.equal(read.mode, "vault");
  assert.equal(read.reachable, true);
  assert.equal(read.passwordsInVault, true);
  assert.equal(read.keysNeedingAttention, 0);
  assert.equal(read.passwordsNeedingAttention, 0);
});

test("an older vault protocol needs an update; an unreachable vault does not", async () => {
  const old = fakeVault({ version: VAULT_PROTOCOL - 1 });
  const first = await status({ keyBackend: old }).value.read();
  assert.deepEqual([first.reachable, first.updateNeeded], [true, true]);
  const down = fakeVault({ up: false });
  const second = await status({ keyBackend: down }).value.read();
  assert.deepEqual([second.reachable, second.updateNeeded], [false, false]);
  // Protocol 2 brings the SFTP password relay, protocol 3 the HTTP token forwarder,
  // protocol 4 the bounds for GitHub tokens, protocol 5 those for model keys, protocol 6
  // those for the service kinds, protocol 7 MCP header records, protocol 8 OAuth logins,
  // protocol 9 mail passwords, protocol 10 the access key: a vault of protocol 1 to 9
  // needs an update.
  const one = await status({ keyBackend: fakeVault({ version: 1 }) }).value.read();
  assert.equal(one.updateNeeded, true);
  const two = await status({ keyBackend: fakeVault({ version: 2 }) }).value.read();
  assert.equal(two.updateNeeded, true);
  const three = await status({ keyBackend: fakeVault({ version: 3 }) }).value.read();
  assert.equal(three.updateNeeded, true);
  const four = await status({ keyBackend: fakeVault({ version: 4 }) }).value.read();
  assert.equal(four.updateNeeded, true);
  const five = await status({ keyBackend: fakeVault({ version: 5 }) }).value.read();
  assert.equal(five.updateNeeded, true);
  const six = await status({ keyBackend: fakeVault({ version: 6 }) }).value.read();
  assert.equal(six.updateNeeded, true);
  const seven = await status({ keyBackend: fakeVault({ version: 7 }) }).value.read();
  assert.equal(seven.updateNeeded, true);
  const eight = await status({ keyBackend: fakeVault({ version: 8 }) }).value.read();
  assert.equal(eight.updateNeeded, true);
  const nine = await status({ keyBackend: fakeVault({ version: 9 }) }).value.read();
  assert.equal(nine.updateNeeded, true);
  const ten = await status({ keyBackend: fakeVault({ version: 10 }) }).value.read();
  assert.equal(ten.updateNeeded, false);
});

test("observe signals only a change of reachability", () => {
  const { value, changes } = status();
  value.observe(true); // reachable is assumed until seen otherwise
  assert.equal(changes.length, 0);
  value.observe(false);
  value.observe(false);
  assert.equal(changes.length, 1);
  value.observe(true);
  value.observe(true);
  assert.equal(changes.length, 2);
  value.observe("nope");
  assert.equal(changes.length, 2);
});

test("read caches the probe for 5 s, shares concurrent probes and reports a change once", async () => {
  const backend = fakeVault();
  const { value, changes, advance } = status({ keyBackend: backend });
  await Promise.all([value.read(), value.read(), value.read()]);
  assert.equal(backend.probes, 1);
  await value.read();
  assert.equal(backend.probes, 1);
  advance(5001);
  backend.up = false;
  assert.equal((await value.read()).reachable, false);
  assert.equal(backend.probes, 2);
  assert.equal(changes.length, 1);
  // Bad news from a sign call drops the cache: the next read asks the vault again.
  advance(5001);
  backend.up = true;
  assert.equal((await value.read()).reachable, true);
  value.observe(false);
  assert.equal((await value.read()).reachable, true);
  assert.equal(backend.probes, 4);
});

test("the setup command quotes a data directory and a node path with spaces and quotes", () => {
  const base = fs.mkdtempSync(path.join(os.tmpdir(), "vault status's dir "));
  try {
    const command = vaultSetupCommand({
      dataDir: base,
      nodePath: "/opt/no de/it's node",
      script: "/srv/agent pier/scripts/vault.mjs",
      user: "o'brien",
    });
    // The shell sees exactly the arguments, whatever they contain.
    const words = JSON.parse(
      execFileSync("sh", [
        "-c",
        `set -- ${command.replace(/^sudo /, "")}; node -e 'console.log(JSON.stringify(process.argv.slice(1)))' -- "$@"`,
      ]).toString(),
    );
    assert.deepEqual(words, [
      "/opt/no de/it's node",
      "/srv/agent pier/scripts/vault.mjs",
      "install",
      "--user",
      "o'brien",
      "--data-dir",
      fs.realpathSync(base),
    ]);
    assert.ok(command.startsWith("sudo '"));
  } finally {
    fs.rmSync(base, { recursive: true, force: true });
  }
});

test("the export command quotes a data directory and a node path with spaces and quotes", () => {
  const base = fs.mkdtempSync(path.join(os.tmpdir(), "vault export's dir "));
  try {
    const command = vaultExportCommand({
      dataDir: base,
      nodePath: "/opt/no de/it's node",
      script: "/srv/agent pier/scripts/vault.mjs",
    });
    const words = JSON.parse(
      execFileSync("sh", [
        "-c",
        `set -- ${command.replace(/^sudo /, "")}; node -e 'console.log(JSON.stringify(process.argv.slice(1)))' -- "$@"`,
      ]).toString(),
    );
    assert.deepEqual(words, [
      "/opt/no de/it's node",
      "/srv/agent pier/scripts/vault.mjs",
      "export",
      "--data-dir",
      fs.realpathSync(base),
    ]);
    assert.ok(command.startsWith("sudo '"));
  } finally {
    fs.rmSync(base, { recursive: true, force: true });
  }
});

test("the status's export command takes the setup options' node and script", async () => {
  const setupOptions = { nodePath: "/n/node", script: "/s/vault.mjs", user: "x" };
  const read = await status({ setupOptions }).value.read();
  assert.equal(
    read.exportCommand,
    `sudo '/n/node' '/s/vault.mjs' export --data-dir '${fs.realpathSync(os.tmpdir())}'`,
  );
});

test("the default command names this node, this installation's script and the user", () => {
  const command = vaultSetupCommand({ dataDir: os.tmpdir() });
  assert.ok(command.includes(`'${process.execPath}'`));
  assert.ok(command.includes(`'${path.resolve("scripts/vault.mjs")}'`));
  assert.ok(command.includes(`--user '${os.userInfo().username}'`));
  const exported = vaultExportCommand({ dataDir: os.tmpdir() });
  assert.ok(exported.includes(`'${process.execPath}'`));
  assert.ok(
    exported.includes(`'${path.resolve("scripts/vault.mjs")}' export --data-dir`),
  );
});

test("the vault backend reports reachability from its operations", async (t) => {
  const dir = fs.mkdtempSync("/tmp/apvs-");
  const socket = path.join(dir, "v.sock");
  // An agent that answers every request with FAILURE: the vault is there, it refuses.
  const server = net.createServer((client) =>
    client.on("data", () => client.write(Buffer.from([0, 0, 0, 1, 5]))),
  );
  t.after(() => {
    server.close();
    fs.rmSync(dir, { recursive: true, force: true });
  });
  const seen = [];
  const backend = createVaultBackend({
    socket,
    timeoutMs: 500,
    onReachability: (reachable) => seen.push(reachable),
  });
  await assert.rejects(backend.has({ id: "x", publicKey: PUBLIC_KEY }), {
    code: "SSH_VAULT_UNREACHABLE",
  });
  await new Promise((resolve) => server.listen(socket, resolve));
  await assert.rejects(backend.generate(), { code: "SSH_VAULT_REFUSED" });
  assert.deepEqual(seen, [false, true]);
  // The reachability probe (assertKeysReachable, the SFTP pre-check) reports as well:
  // this agent refuses the version extension, which counts as not usable.
  await assert.rejects(backend.probe(), { code: "SSH_VAULT_UNREACHABLE" });
  assert.deepEqual(seen, [false, true, false]);
  seen.length = 2;
  // An error before the vault is asked says nothing about it.
  await assert.rejects(backend.has({ id: "x" }), { code: "SSH_AGENT_KEY_UNSUPPORTED" });
  assert.deepEqual(seen, [false, true]);
});

// An agent of protocol 10 that answers the version and refuses everything else as a
// vault does without the access key.
async function protocol10Agent(t) {
  const dir = fs.mkdtempSync("/tmp/apv-");
  const socket = path.join(dir, "v.sock");
  const u32 = (value) => {
    const buffer = Buffer.alloc(4);
    buffer.writeUInt32BE(value);
    return buffer;
  };
  const text = (value) => Buffer.concat([u32(value.length), Buffer.from(value)]);
  const frame = (body) => Buffer.concat([u32(body.length), body]);
  const server = net.createServer((client) => {
    client.on("error", () => {});
    client.on("data", (chunk) => {
      if (chunk.includes(Buffer.from("version@agentpier.dev")))
        client.write(
          frame(
            Buffer.concat([
              Buffer.from([29]),
              u32(10),
              text(""),
              text(""),
              u32(0),
              text(""),
              u32(0),
              text(""),
              u32(0),
              u32(1),
            ]),
          ),
        );
      else client.end(frame(Buffer.concat([Buffer.from([28]), text("access-denied")])));
    });
  });
  await new Promise((resolve) => server.listen(socket, resolve));
  t.after(() => {
    server.close();
    fs.rmSync(dir, { recursive: true, force: true });
  });
  return { dir, socket };
}

test("a reachable protocol 10 vault needs no update; the probe renews the access", async (t) => {
  const agent = await protocol10Agent(t);
  const access = new VaultAccess({ dataDir: agent.dir, socket: agent.socket, log: {} });
  const seen = [];
  const backend = createVaultBackend({
    socket: agent.socket,
    timeoutMs: 500,
    access,
    onReachability: (reachable) => seen.push(reachable),
  });
  const read = await status({ keyBackend: backend }).value.read();
  assert.deepEqual([read.reachable, read.updateNeeded], [true, false]);
  assert.equal(access.protocol, 10);
  assert.equal(access.digestKnown, true);
  // A refused access key is an answer: the vault runs.
  await assert.rejects(backend.generate(), { code: "SSH_VAULT_ACCESS_DENIED" });
  assert.equal(access.refused, true);
  assert.deepEqual(seen, [true, true]);
});

test("an in-flight probe does not overwrite a newer observation", async () => {
  let release;
  const backend = Object.assign(fakeVault(), {
    probe: () => new Promise((resolve) => (release = resolve)),
  });
  const { value, changes } = status({ keyBackend: backend });
  const reading = value.read();
  // The probe started while the vault answered; then an operation finds it down.
  value.observe(false);
  release(VAULT_PROTOCOL);
  assert.equal((await reading).reachable, false);
  assert.equal(changes.length, 1);
});

test("the status takes sudo from the backend's enrollment, not from the file", async () => {
  const backend = Object.assign(fakeVault(), {
    enrollment: { socket: "/x.sock", passwordlessSudo: true },
  });
  const invalidated = [];
  const wired = await wireSshVault(
    { dataDir: os.tmpdir() },
    { store: { keyBackend: backend, keyStore: keys() } },
    () => ({ invalidate: (topic) => invalidated.push(topic) }),
  );
  assert.equal((await wired.read()).passwordlessSudo, true);
});

test("wireSshVault swallows only a live hub that is not ready yet", async () => {
  const backend = createFileKeyBackend({ dataDir: os.tmpdir() });
  const wiring = (hub) =>
    wireSshVault(
      { dataDir: os.tmpdir() },
      { store: { keyBackend: backend, keyStore: keys() } },
      hub,
      {
        log: { warn() {} },
      },
    );
  await wiring(() => {
    throw new ReferenceError("Cannot access 'services' before initialization");
  });
  await wiring(() => undefined);
  await assert.rejects(
    wiring(() => {
      throw new TypeError("broken hub");
    }),
    TypeError,
  );
});

test("wireSshVault in vault mode: a failing operation flips the status and signals the topic", async (t) => {
  const dir = fs.mkdtempSync("/tmp/apvw-");
  const socket = path.join(dir, "v.sock");
  let server = null;
  const clients = new Set();
  // A vault that answers listings (no keys) and the version extension (1).
  const start = () =>
    new Promise((resolve) => {
      server = net.createServer((client) => {
        clients.add(client);
        client.on("data", (chunk) => {
          if (chunk[4] === 11) client.write(Buffer.from([0, 0, 0, 5, 12, 0, 0, 0, 0]));
          else client.write(Buffer.from([0, 0, 0, 5, 29, 0, 0, 0, 1]));
        });
      });
      server.listen(socket, resolve);
    });
  const stop = () =>
    new Promise((resolve) => {
      for (const client of clients) client.destroy();
      server.close(resolve);
    });
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const keyBackend = Object.assign(createVaultBackend({ socket, timeoutMs: 500 }), {
    enrollment: { socket, passwordlessSudo: false },
  });
  const invalidated = [];
  const hub = { invalidate: (topic) => invalidated.push(topic) };
  await start();
  const wired = await wireSshVault(
    { dataDir: dir },
    { store: { keyBackend, keyStore: keys() } },
    () => hub,
  );
  assert.equal((await wired.read()).reachable, true);
  invalidated.length = 0;
  await stop();
  await assert.rejects(keyBackend.has({ id: "k", publicKey: PUBLIC_KEY }), {
    code: "SSH_VAULT_UNREACHABLE",
  });
  assert.deepEqual(invalidated, ["ssh.vault"], "the topic hears the vault went away");
  assert.equal((await wired.read()).reachable, false);
  await start();
  assert.equal(await keyBackend.has({ id: "k", publicKey: PUBLIC_KEY }), false);
  assert.deepEqual(invalidated, ["ssh.vault", "ssh.vault"], "and that it is back");
  assert.equal((await wired.read()).reachable, true);
  await stop();
});

test("each status probe also lets the password backend look at the relay", async () => {
  let relayProbes = 0;
  const { value, advance } = status({
    relayProbe: async () => {
      relayProbes += 1;
      if (relayProbes === 2) throw unreachable();
    },
  });
  await value.read();
  await value.read();
  assert.equal(relayProbes, 1, "cached for 5 s like the key probe");
  advance(5000);
  // A failing relay probe never fails the status.
  assert.equal((await value.read()).reachable, true);
  assert.equal(relayProbes, 2);
});

test("passwordsInVault says whether the vault serves a relay; false in file mode", async () => {
  let relay = false;
  const { value } = status({ passwordRelay: () => relay });
  assert.equal((await value.read()).passwordsInVault, false);
  relay = true;
  assert.equal((await value.read()).passwordsInVault, true);
  assert.equal((await status().value.read()).passwordsInVault, false);
  const file = status({
    keyBackend: createFileKeyBackend({ dataDir: os.tmpdir() }),
    passwordRelay: () => true,
  });
  assert.equal((await file.value.read()).passwordsInVault, false);
});

test("wireSshVault reports the password relay and signals when it changes", async () => {
  const backend = Object.assign(fakeVault(), { enrollment: { socket: "/x.sock" } });
  const heard = [];
  const passwordBackend = {
    mode: "vault",
    relay: null,
    onRelayChange: (relay) => heard.push(relay),
    async probe() {},
  };
  const invalidated = [];
  const wired = await wireSshVault(
    { dataDir: os.tmpdir() },
    { store: { keyBackend: backend, keyStore: keys(), passwordBackend } },
    () => ({ invalidate: (topic) => invalidated.push(topic) }),
  );
  assert.equal((await wired.read()).passwordsInVault, false);
  invalidated.length = 0;
  passwordBackend.relay = { socket: "/x.relay.sock" };
  passwordBackend.onRelayChange(passwordBackend.relay);
  // The session listener set before keeps hearing it.
  assert.deepEqual(heard, [passwordBackend.relay]);
  assert.deepEqual(invalidated, ["ssh.vault", "connections.problems"]);
  assert.equal((await wired.read()).passwordsInVault, true);
});

test("the token counts are 0 and null until set, pass through, and a failing count answers the defaults", async () => {
  const { value, advance } = status();
  const fields = (read) => ({
    tokensInVault: read.tokensInVault,
    tokensNeedingAttention: read.tokensNeedingAttention,
    tokensLeftAsFiles: read.tokensLeftAsFiles,
    tokensFileReason: read.tokensFileReason,
  });
  const defaults = {
    tokensInVault: 0,
    tokensNeedingAttention: 0,
    tokensLeftAsFiles: 0,
    tokensFileReason: null,
  };
  assert.deepEqual(fields(await value.read()), defaults);
  value.setTokenCounts(async () => ({
    inVault: 3,
    needingAttention: 1,
    leftAsFiles: 2,
    fileReason: "proxy-or-ca",
  }));
  assert.deepEqual(fields(await value.read()), {
    tokensInVault: 3,
    tokensNeedingAttention: 1,
    tokensLeftAsFiles: 2,
    tokensFileReason: "proxy-or-ca",
  });
  advance(5000);
  value.setTokenCounts(() => {
    throw new Error("store unreadable");
  });
  assert.deepEqual(fields(await value.read()), defaults);
  value.setTokenCounts(async () => {
    throw new Error("store unreadable");
  });
  assert.deepEqual(fields(await value.read()), defaults);
  // An MCP OAuth login's own reasons pass the allowlist.
  for (const reason of ["login-renewal", "login-own-reason"]) {
    value.setTokenCounts(() => ({ leftAsFiles: 1, fileReason: reason }));
    assert.equal((await value.read()).tokensFileReason, reason);
  }
  // Values of another shape are not passed on.
  value.setTokenCounts(() => ({ inVault: "3", fileReason: "elsewhere" }));
  assert.deepEqual(fields(await value.read()), defaults);
});

test("wireSshVault gives the status a token backend of the key backend's mode", async () => {
  const file = await wireSshVault(
    { dataDir: os.tmpdir() },
    {
      store: {
        keyBackend: createFileKeyBackend({ dataDir: os.tmpdir() }),
        keyStore: keys(),
      },
    },
    () => undefined,
    { log: { warn() {} } },
  );
  assert.equal(file.tokenBackend.mode, "file");
  assert.equal(typeof file.setTokenCounts, "function");
  const vault = await wireSshVault(
    { dataDir: os.tmpdir() },
    {
      store: {
        keyBackend: Object.assign(fakeVault(), { agentSocket: "/x/501-a.sock" }),
        keyStore: keys(),
      },
    },
    () => undefined,
  );
  assert.equal(vault.tokenBackend.mode, "vault");
  assert.equal(vault.tokenBackend.onReachability, vault.observe);
});

test("the status counts mail passwords in the vault", async () => {
  const { value, changes } = status();
  assert.equal((await value.read()).mailPasswordsInVault, 0);
  value.setMailCounts(() => 3);
  assert.equal((await value.read()).mailPasswordsInVault, 3);
  value.setMailCounts(() => {
    throw new Error("x");
  });
  assert.equal((await value.read()).mailPasswordsInVault, 0);
  value.changed();
  assert.equal(changes.length, 1);
});

test("file mode counts no mail passwords in the vault", async () => {
  const { value } = status({
    keyBackend: createFileKeyBackend({ dataDir: os.tmpdir() }),
  });
  value.setMailCounts(() => 3);
  assert.equal((await value.read()).mailPasswordsInVault, 0);
});

// A vault backend over a real VaultAccess whose vault answers `state.version` and
// `state.digestKnown`, and accepts keyed requests while `state.accepts`.
function accessVault(t, state, { unusable = false } = {}) {
  const dir = fs.mkdtempSync("/tmp/apv-");
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  if (unusable) {
    fs.mkdirSync(path.join(dir, "vault-access"));
    fs.chmodSync(path.join(dir, "vault-access"), 0o755);
  }
  const access = new VaultAccess({
    dataDir: dir,
    socket: path.join(dir, "v.sock"),
    log: { warn: () => {} },
    client: () => ({
      versionInfo: async () => ({
        version: state.version,
        digestKnown: state.digestKnown,
      }),
    }),
  });
  state.checks = 0;
  const denied = () =>
    Object.assign(new Error("refused"), { code: "SSH_VAULT_ACCESS_DENIED" });
  const backend = {
    mode: "vault",
    access,
    async probe() {
      return (await access.refresh()).version;
    },
    async checkAccess() {
      state.checks += 1;
      await access.run(async () => {
        if (!state.accepts) throw denied();
      });
    },
  };
  return { backend, access, dir, denied };
}

test("a protocol 10 vault without this installation's digest: run install again", async (t) => {
  const { backend } = accessVault(t, { version: 10, digestKnown: false });
  const read = await status({ keyBackend: backend }).value.read();
  assert.deepEqual(
    [read.reachable, read.updateNeeded, read.accessKeyUnknown, read.accessKeyRefused],
    [true, false, true, false],
  );
  assert.equal(read.accessKeyUnusable, null);
});

test("a protocol 9 vault needs an update, not a key", async (t) => {
  const { backend } = accessVault(t, { version: 9 });
  const read = await status({ keyBackend: backend }).value.read();
  assert.deepEqual(
    [read.updateNeeded, read.accessKeyUnknown, read.accessKeyRefused],
    [true, false, false],
  );
});

test("a refused key shows as such until a keyed request goes through again", async (t) => {
  const state = { version: 10, digestKnown: true, accepts: false };
  const { backend, access } = accessVault(t, state);
  const { value, changes, advance } = status({ keyBackend: backend });
  await backend.probe();
  await assert.rejects(backend.checkAccess(), { code: "SSH_VAULT_ACCESS_DENIED" });
  assert.equal(access.refused, true);
  const refused = await value.read();
  assert.deepEqual(
    [refused.updateNeeded, refused.accessKeyUnknown, refused.accessKeyRefused],
    [false, false, true],
  );
  assert.ok(changes.length > 0, "the change of the access is announced");
  // Install ran again: the next probe's keyed check clears the refusal.
  state.accepts = true;
  advance(5000);
  const mended = await value.read();
  assert.equal(mended.accessKeyRefused, false);
  assert.equal(access.refused, false);
  // Nothing is refused: no keyed check rides on the probe.
  const checks = state.checks;
  advance(5000);
  await value.read();
  assert.equal(state.checks, checks);
});

test("an unusable key file names its folder and reason and stands alone", async (t) => {
  const { backend, dir } = accessVault(
    t,
    { version: 10, digestKnown: false },
    { unusable: true },
  );
  const read = await status({ keyBackend: backend }).value.read();
  assert.deepEqual(read.accessKeyUnusable, {
    folder: path.join(dir, "vault-access"),
    reason: "folder-mode",
  });
  assert.deepEqual([read.accessKeyUnknown, read.accessKeyRefused], [false, false]);
});

test("an unreachable vault shows no key state", async (t) => {
  const { backend, access } = accessVault(t, { version: 10, digestKnown: false });
  access.observe({ version: 10, digestKnown: false });
  backend.probe = async () => {
    throw unreachable();
  };
  const read = await status({ keyBackend: backend }).value.read();
  assert.deepEqual(
    [read.reachable, read.accessKeyUnknown, read.accessKeyRefused],
    [false, false, false],
  );
});

test("the status carries the vault's protocol, so the notice can say what it lacks", async (t) => {
  for (const version of [8, 9, 10]) {
    const { backend } = accessVault(t, { version, digestKnown: version >= 10 });
    const read = await status({ keyBackend: backend }).value.read();
    assert.deepEqual(
      [read.vaultProtocol, read.updateNeeded, read.accessKeyUnknown],
      [version, version < 10, false],
      String(version),
    );
  }
  const down = await status({ keyBackend: fakeVault({ up: false }) }).value.read();
  assert.equal(down.vaultProtocol, null);
});

test("the setup command restarts the service only for an installed release run as it", () => {
  const setup = "sudo '/n/node' '/s/vault.mjs' install --user 'x' --data-dir '/d'";
  const release = { AGENTPIER_INSTALL_ROOT: "/opt/agent pier" };
  assert.equal(
    vaultSetupAndRestartCommand(setup, { env: release, asService: () => true }),
    `${setup} && '/opt/agent pier/bin/agentpier' service restart`,
  );
  // A source checkout has no launcher; a release started by hand is not the service.
  assert.equal(
    vaultSetupAndRestartCommand(setup, { env: {}, asService: () => true }),
    null,
  );
  assert.equal(
    vaultSetupAndRestartCommand(setup, { env: release, asService: () => false }),
    null,
  );
  assert.equal(
    vaultSetupAndRestartCommand(setup, {
      env: { AGENTPIER_INSTALL_ROOT: "relative" },
      asService: () => true,
    }),
    null,
  );
});

test("the status carries the chained command beside the plain one", async () => {
  const setupOptions = { nodePath: "/n/node", script: "/s/vault.mjs", user: "x" };
  const read = await status({
    setupOptions,
    serviceOptions: { env: { AGENTPIER_INSTALL_ROOT: "/r" }, asService: () => true },
  }).value.read();
  assert.equal(
    read.setupAndRestartCommand,
    `${read.setupCommand} && '/r/bin/agentpier' service restart`,
  );
  const plain = await status({
    setupOptions,
    serviceOptions: { env: { AGENTPIER_INSTALL_ROOT: "/r" }, asService: () => false },
  }).value.read();
  assert.equal(plain.setupAndRestartCommand, null);
});

test("the server knows it runs as the installed service from launchd or its cgroup", () => {
  const cgroup = (text) => () => text;
  assert.equal(
    runsAsInstalledService({
      platform: "darwin",
      env: { XPC_SERVICE_NAME: "dev.agentpier.server" },
    }),
    true,
  );
  assert.equal(
    runsAsInstalledService({ platform: "darwin", env: { XPC_SERVICE_NAME: "0" } }),
    false,
  );
  assert.equal(
    runsAsInstalledService({
      platform: "linux",
      env: {},
      readFile: cgroup(
        "0::/user.slice/user-1000.slice/user@1000.service/app.slice/dev.agentpier.server.service\n",
      ),
    }),
    true,
  );
  // Older systemd puts user units straight under user@<uid>.service.
  assert.equal(
    runsAsInstalledService({
      platform: "linux",
      env: {},
      readFile: cgroup(
        "0::/user.slice/user-1000.slice/user@1000.service/dev.agentpier.server.service\n",
      ),
    }),
    true,
  );
  for (const text of [
    "0::/user.slice/user-1000.slice/session-3.scope\n",
    "0::/user.slice/user@1000.service/app.slice/dev.agentpier.server.service.d\n",
    // A system unit of that name is not the installed login service.
    "0::/system.slice/dev.agentpier.server.service\n",
  ])
    assert.equal(
      runsAsInstalledService({ platform: "linux", env: {}, readFile: cgroup(text) }),
      false,
    );
  assert.equal(
    runsAsInstalledService({
      platform: "linux",
      env: {},
      readFile: () => {
        throw new Error("no proc");
      },
    }),
    false,
  );
  assert.equal(runsAsInstalledService({ platform: "win32", env: {} }), false);
});
