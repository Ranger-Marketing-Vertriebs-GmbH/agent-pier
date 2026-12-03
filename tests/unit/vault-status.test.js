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
  vaultSetupCommand,
} from "../../server/features/ssh/vault-status.js";
import {
  VAULT_PROTOCOL,
  createVaultBackend,
} from "../../server/features/ssh/key-backend-vault.js";
import { createFileKeyBackend } from "../../server/features/ssh/key-backend-file.js";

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

const keys = (...rows) => ({ raw: () => rows });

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
      exportCommand: undefined,
      keysNeedingAttention: 1,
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

test("an older vault protocol needs an update; an unreachable vault does not", async () => {
  const old = fakeVault({ version: VAULT_PROTOCOL - 1 });
  const first = await status({ keyBackend: old }).value.read();
  assert.deepEqual([first.reachable, first.updateNeeded], [true, true]);
  const down = fakeVault({ up: false });
  const second = await status({ keyBackend: down }).value.read();
  assert.deepEqual([second.reachable, second.updateNeeded], [false, false]);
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
  // An error before the vault is asked says nothing about it.
  await assert.rejects(backend.has({ id: "x" }), { code: "SSH_AGENT_KEY_UNSUPPORTED" });
  assert.deepEqual(seen, [false, true]);
});
