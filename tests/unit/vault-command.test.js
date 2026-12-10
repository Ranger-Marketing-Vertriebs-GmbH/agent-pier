// The vault setup command (scripts/vault.mjs): install, status and remove against an
// injected command runner and temporary system paths. The service "restart" starts the
// real daemon unprivileged, so install waits for a real `version` answer.
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import test from "node:test";
import { createKeyBackend } from "../../server/features/ssh/key-backend.js";
import { readEnrollment } from "../../server/features/ssh/vault-enrollment.js";
import { accessForSocket } from "../../server/features/ssh/vault-access.js";
import { VaultClient } from "../../server/features/ssh/vault-client.js";
import { relaySocketFor } from "../../server/features/ssh/vault-relay-wire.js";
import { forwarderSocketFor } from "../../server/features/ssh/vault-token-wire.js";
import { mailSocketFor } from "../../server/features/ssh/vault-mail-wire.js";
import { runVaultCommand } from "../../scripts/vault.mjs";
import { formatStatus, shellQuote, vaultPaths } from "../../scripts/vault-setup.mjs";
import { sshKeyPair } from "../helpers/sftp-server.js";
import { ensureAccessKey } from "../../server/features/ssh/vault-access-key.js";
import { forwarderRequest, keyForwarder } from "../helpers/vault-forwarder-fixture.js";
import { vaultCommandFixture } from "../helpers/vault-command-fixture.js";

const install = (f, dataDir = f.dataDir) =>
  runVaultCommand(["install", "--user", "alice", "--data-dir", dataDir], f.options);

// The new runtime is checked in its staging folder (<code>.new-<random>) before it
// replaces the installed one.
const commands = (f) =>
  f.calls
    .map((call) => call.join(" ").replace(/\.new-[0-9a-f]{12}\//, ".new-*/"))
    .filter((call) => !call.startsWith("id -g"));

test("install writes the enrollment, the service file and the runtime", async (t) => {
  const f = vaultCommandFixture(t);
  assert.equal(await install(f), 0);
  const enrollment = f.readEnrollment();
  assert.equal(enrollment.version, 1);
  assert.equal(enrollment.instances.length, 1);
  const [entry] = enrollment.instances;
  assert.equal(entry.uid, f.uid);
  assert.equal(entry.dataDir, fs.realpathSync(f.dataDir));
  assert.match(entry.instanceId, /^[0-9a-f-]{36}$/);
  assert.equal(
    entry.socket,
    path.join(f.paths.runDir, `${f.uid}-${entry.instanceId}.sock`),
  );
  assert.equal(entry.passwordlessSudo, false);
  assert.ok(!Number.isNaN(Date.parse(entry.enrolledAt)));
  assert.equal(fs.statSync(f.paths.enrollmentFile).mode & 0o777, 0o644);
  assert.equal(fs.statSync(f.paths.enrollmentDir).mode & 0o777, 0o755);
  assert.equal(fs.statSync(f.paths.stateDir).mode & 0o777, 0o711);
  assert.deepEqual(
    fs.readdirSync(f.paths.enrollmentDir),
    ["enrolled.json"],
    "no temporary file is left beside the enrollment",
  );

  const unit = fs.readFileSync(f.paths.serviceFile, "utf8");
  assert.equal(fs.statSync(f.paths.serviceFile).mode & 0o777, 0o644);
  assert.ok(unit.includes(`"${path.join(f.paths.codeDir, "bin/node")}"`));
  assert.ok(unit.includes(`"${path.join(f.paths.codeDir, "vault/main.mjs")}"`));
  assert.ok(unit.includes(`"${f.paths.enrollmentFile}"`));
  assert.ok(unit.includes(`"--user" "agentpier-vault"`));
  assert.ok(fs.existsSync(path.join(f.paths.codeDir, "vault/main.mjs")));
  assert.ok(fs.existsSync(path.join(f.paths.codeDir, "node_modules/ssh2/package.json")));

  const copied = `${f.paths.codeDir}.new-*/bin/node`;
  assert.deepEqual(commands(f), [
    "id -u alice",
    "systemctl --version",
    "id -u agentpier-vault",
    "getent group agentpier-vault",
    "useradd --system --user-group --no-create-home --home-dir /nonexistent --shell /usr/sbin/nologin agentpier-vault",
    `ldd ${f.options.node}`,
    `ldd ${copied}`,
    "sudo -n -u alice sudo -n true",
    "systemctl daemon-reload",
    "systemctl enable dev.agentpier.vault.service",
    "systemctl restart dev.agentpier.vault.service",
  ]);
  assert.match(f.output(), /protocol version 10/);
  assert.match(
    f.output(),
    /Restart AgentPier to move the keys, SFTP passwords and API tokens into the vault\./,
  );
});

test("install skips creating a system user and group that exist (linux)", async (t) => {
  const f = vaultCommandFixture(t, { existing: { user: true, group: true } });
  assert.equal(await install(f), 0);
  assert.ok(!commands(f).some((call) => call.startsWith("useradd")));
});

test("install reuses an existing group when only the user is missing (linux)", async (t) => {
  const f = vaultCommandFixture(t, { existing: { group: true } });
  assert.equal(await install(f), 0);
  assert.ok(
    commands(f).includes(
      "useradd --system --gid agentpier-vault --no-create-home --home-dir /nonexistent --shell /usr/sbin/nologin agentpier-vault",
    ),
  );
});

test("install on macOS creates the hidden account with a free id and loads the daemon", async (t) => {
  const f = vaultCommandFixture(t, { platform: "darwin" });
  assert.equal(await install(f), 0);
  const copied = `${f.paths.codeDir}.new-*/bin/node`;
  const name = "_agentpier-vault";
  assert.deepEqual(commands(f), [
    "id -u alice",
    "launchctl version",
    `dscl . -read /Users/${name} RecordName`,
    `dscl . -read /Groups/${name} RecordName`,
    "dscl . -list /Users UniqueID",
    "dscl . -list /Groups PrimaryGroupID",
    `dscl . -create /Groups/${name}`,
    `dscl . -create /Groups/${name} PrimaryGroupID 398`,
    `dscl . -create /Groups/${name} Password *`,
    `dscl . -create /Users/${name}`,
    `dscl . -create /Users/${name} UniqueID 398`,
    `dscl . -create /Users/${name} PrimaryGroupID 398`,
    `dscl . -create /Users/${name} UserShell /usr/bin/false`,
    `dscl . -create /Users/${name} NFSHomeDirectory /var/empty`,
    `dscl . -create /Users/${name} IsHidden 1`,
    `dscl . -create /Users/${name} Password *`,
    `otool -L ${f.options.node}`,
    `otool -L ${copied}`,
    "sudo -n -u alice sudo -n true",
    `plutil -lint ${f.paths.serviceFile}`,
    "launchctl bootout system/dev.agentpier.vault",
    // bootout failed (nothing loaded yet); print confirms the daemon is not loaded.
    "launchctl print system/dev.agentpier.vault",
    `launchctl bootstrap system ${f.paths.serviceFile}`,
  ]);
  const plist = fs.readFileSync(f.paths.serviceFile, "utf8");
  assert.ok(plist.includes("<string>_agentpier-vault</string>"));
  assert.ok(plist.includes(`<string>${f.paths.runDir}</string>`));
});

test("install on macOS skips the account when user and group exist", async (t) => {
  const f = vaultCommandFixture(t, {
    platform: "darwin",
    existing: { user: true, group: true },
  });
  assert.equal(await install(f), 0);
  assert.ok(!commands(f).some((call) => call.startsWith("dscl . -create")));
  assert.ok(!commands(f).some((call) => call.startsWith("dscl . -list")));
});

test("install on macOS gives a missing user the existing group's id", async (t) => {
  const f = vaultCommandFixture(t, { platform: "darwin", existing: { group: true } });
  assert.equal(await install(f), 0);
  const created = commands(f).filter((call) => call.startsWith("dscl . -create"));
  assert.ok(created.includes("dscl . -create /Users/_agentpier-vault UniqueID 395"));
  assert.ok(
    created.includes("dscl . -create /Users/_agentpier-vault PrimaryGroupID 395"),
  );
  assert.ok(!created.some((call) => call.startsWith("dscl . -create /Groups")));
});

test("install twice keeps the instance id", async (t) => {
  const f = vaultCommandFixture(t);
  assert.equal(await install(f), 0);
  const first = f.readEnrollment().instances[0];
  assert.equal(await install(f), 0);
  const { instances } = f.readEnrollment();
  assert.equal(instances.length, 1);
  assert.equal(instances[0].instanceId, first.instanceId);
  assert.equal(instances[0].socket, first.socket);
  assert.equal(instances[0].enrolledAt, first.enrolledAt);
});

test("install for a second data directory of the same user adds a second instance", async (t) => {
  const f = vaultCommandFixture(t);
  const second = path.join(f.root, "data2");
  fs.mkdirSync(second, { mode: 0o700 });
  assert.equal(await install(f), 0);
  assert.equal(await install(f, second), 0);
  const { instances } = f.readEnrollment();
  assert.equal(instances.length, 2);
  assert.notEqual(instances[0].instanceId, instances[1].instanceId);
  assert.deepEqual(
    instances.map((entry) => entry.dataDir),
    [fs.realpathSync(f.dataDir), fs.realpathSync(second)],
  );
});

test("install records passwordless sudo and warns that the vault does not protect", async (t) => {
  const f = vaultCommandFixture(t, { sudo: true });
  assert.equal(await install(f), 0);
  assert.equal(f.readEnrollment().instances[0].passwordlessSudo, true);
  assert.match(f.output(), /could become root and read the vault/);
  assert.match(f.output(), /continues/);
});

test("the enrollment install writes is accepted by the server and selects the vault", async (t) => {
  const f = vaultCommandFixture(t);
  assert.equal(await install(f), 0);
  const enrollment = readEnrollment({
    dataDir: f.dataDir,
    file: f.paths.enrollmentFile,
  });
  assert.equal(enrollment.instanceId, f.readEnrollment().instances[0].instanceId);
  const backend = createKeyBackend({ dataDir: f.dataDir, enrollment });
  assert.equal(backend.mode, "vault");
  await backend.probe();
});

test("a malformed enrollment file aborts install without overwriting it", async (t) => {
  const f = vaultCommandFixture(t);
  fs.mkdirSync(f.paths.enrollmentDir, { recursive: true });
  fs.writeFileSync(f.paths.enrollmentFile, "{ not json");
  await assert.rejects(install(f), (error) => {
    assert.match(error.message, /malformed/);
    assert.ok(error.message.includes(`sudo cat ${f.paths.enrollmentFile}`));
    return true;
  });
  assert.equal(fs.readFileSync(f.paths.enrollmentFile, "utf8"), "{ not json");
  assert.ok(!fs.existsSync(f.paths.serviceFile));
});

test("an unsafe runtime aborts install before the enrollment is written", async (t) => {
  const f = vaultCommandFixture(t, {
    platform: "darwin",
    libraries: "/x/node:\n\t@rpath/libnode.dylib (compatibility version 1.0.0)\n",
  });
  await assert.rejects(install(f), { code: "VAULT_RUNTIME_UNSAFE" });
  assert.ok(!fs.existsSync(f.paths.enrollmentFile));
  assert.ok(!fs.existsSync(f.paths.serviceFile));
  assert.ok(!fs.existsSync(f.paths.codeDir));
  assert.ok(!commands(f).some((call) => /^launchctl boot/.test(call)));
});

test("install refuses a missing user, root and a data directory of someone else", async (t) => {
  const f = vaultCommandFixture(t);
  await assert.rejects(
    runVaultCommand(
      ["install", "--user", "nobody-here", "--data-dir", f.dataDir],
      f.options,
    ),
    /The user nobody-here does not exist/,
  );
  await assert.rejects(
    runVaultCommand(["install", "--user", "rooty", "--data-dir", f.dataDir], f.options),
    /not for root/,
  );
  await assert.rejects(
    runVaultCommand(
      ["install", "--user", "alice", "--data-dir", path.join(f.root, "missing")],
      f.options,
    ),
    /is not an existing directory/,
  );
  const foreign = vaultCommandFixture(t);
  foreign.options.run = (command, args) =>
    command === "id" && args[0] === "-u" ? "4242\n" : "";
  await assert.rejects(install(foreign), /is not owned by alice/);
  assert.ok(!fs.existsSync(f.paths.enrollmentFile));
});

for (const [what, prepare] of [
  ["not booted with systemd", (f) => fs.rmdirSync(f.paths.systemdDir)],
  ["systemctl cannot run", (f) => f.failing.add("systemctl --version")],
])
  test(`install refuses and changes nothing when ${what}`, async (t) => {
    const f = vaultCommandFixture(t);
    prepare(f);
    await assert.rejects(install(f), /needs systemd as the service manager/);
    assert.ok(!fs.existsSync(f.paths.enrollmentFile));
    assert.ok(!fs.existsSync(f.paths.enrollmentDir));
    assert.ok(!fs.existsSync(f.paths.serviceFile));
    assert.ok(!fs.existsSync(f.paths.codeDir));
    assert.ok(!commands(f).some((call) => /^(useradd|ldd|sudo)/.test(call)));
  });

test("install on macOS refuses and changes nothing without launchctl", async (t) => {
  const f = vaultCommandFixture(t, { platform: "darwin" });
  f.failing.add("launchctl version");
  await assert.rejects(install(f), /needs launchd/);
  assert.ok(!fs.existsSync(f.paths.enrollmentFile));
  assert.ok(!commands(f).some((call) => call.startsWith("dscl")));
});

test("install keeps the enrollment and fails when the vault does not answer", async (t) => {
  const f = vaultCommandFixture(t, { daemon: false });
  f.options.waitMs = 300;
  assert.equal(await install(f), 1);
  assert.equal(f.readEnrollment().instances.length, 1);
  assert.match(f.output(), /did not answer/);
  assert.match(f.output(), /journalctl -u dev\.agentpier\.vault\.service/);
});

test("every subcommand except status refuses without root and names the sudo command", async (t) => {
  const f = vaultCommandFixture(t);
  f.options.getuid = () => 501;
  const argvs = [
    ["install", "--user", "alice", "--data-dir", "/Users/a b/it's"],
    ["export", "--data-dir", f.dataDir],
    ["remove"],
  ];
  for (const argv of argvs) {
    f.lines.length = 0;
    assert.equal(await runVaultCommand(argv, f.options), 1);
    const expected = ["sudo", f.options.node, f.options.script, ...argv]
      .map(shellQuote)
      .join(" ");
    assert.ok(f.output().includes(expected), `${f.output()}\n!=\n${expected}`);
  }
  assert.equal(f.calls.length, 0, "nothing ran");
  assert.ok(!fs.existsSync(f.paths.enrollmentFile));
  f.lines.length = 0;
  assert.equal(await runVaultCommand(["status"], f.options), 0);
});

test("root subcommands set the umask to 022 first, status leaves it", async (t) => {
  const f = vaultCommandFixture(t);
  f.options.waitMs = 300;
  await install(f);
  assert.deepEqual(f.umasks, [0o022]);
  await runVaultCommand(["status"], f.options);
  assert.deepEqual(f.umasks, [0o022]);
  await runVaultCommand(["remove"], f.options);
  assert.deepEqual(f.umasks, [0o022, 0o022]);
  await f.stopDaemon();
});

test("shellQuote produces POSIX words", () => {
  assert.equal(shellQuote("plain/path-1.0"), "plain/path-1.0");
  assert.equal(shellQuote("a b"), "'a b'");
  assert.equal(shellQuote("it's"), "'it'\\''s'");
  assert.equal(shellQuote(""), "''");
  assert.equal(shellQuote("$HOME"), "'$HOME'");
});

test("vaultPaths names the fixed system locations", () => {
  assert.deepEqual(vaultPaths("darwin"), {
    codeDir: "/Library/PrivilegedHelperTools/dev.agentpier.vault",
    stateDir: "/var/db/agentpier-vault",
    runDir: "/var/run/agentpier-vault",
    enrollmentDir: "/etc/agentpier-vault",
    enrollmentFile: "/etc/agentpier-vault/enrolled.json",
    serviceFile: "/Library/LaunchDaemons/dev.agentpier.vault.plist",
    logFile: "/var/log/dev.agentpier.vault.log",
    systemdDir: null,
  });
  assert.deepEqual(vaultPaths("linux"), {
    codeDir: "/usr/local/libexec/agentpier-vault",
    stateDir: "/var/lib/agentpier-vault",
    runDir: "/var/run/agentpier-vault",
    enrollmentDir: "/etc/agentpier-vault",
    enrollmentFile: "/etc/agentpier-vault/enrolled.json",
    serviceFile: "/etc/systemd/system/dev.agentpier.vault.service",
    logFile: null,
    systemdDir: "/run/systemd/system",
  });
});

test("status reports service, enrollment and the vault's answer, also as JSON", async (t) => {
  const f = vaultCommandFixture(t);
  assert.equal(await install(f), 0);
  f.options.getuid = () => f.uid;
  f.lines.length = 0;
  assert.equal(await runVaultCommand(["status", "--json"], f.options), 0);
  const status = JSON.parse(f.output());
  const [entry] = f.readEnrollment().instances;
  assert.deepEqual(status, {
    platform: "linux",
    serviceFile: f.paths.serviceFile,
    serviceInstalled: true,
    enrollmentFile: f.paths.enrollmentFile,
    enrollmentPresent: true,
    // Temporary files are not root-owned.
    enrollmentTrusted: false,
    enrollmentValid: true,
    instances: [
      {
        uid: f.uid,
        dataDir: entry.dataDir,
        instanceId: entry.instanceId,
        socket: entry.socket,
        socketPresent: true,
        passwordlessSudo: false,
        checked: true,
        reachable: true,
        protocolVersion: 10,
        relaySocket: relaySocketFor(entry.socket),
        passwords: 0,
        forwarderSocket: forwarderSocketFor(entry.socket),
        tokens: 0,
        mailSocket: mailSocketFor(entry.socket),
        mailPasswords: 0,
        accessKeyRegistered: true,
        accessKeyKnown: true,
      },
    ],
  });
  f.lines.length = 0;
  assert.equal(await runVaultCommand(["status"], f.options), 0);
  assert.match(f.output(), /answers, protocol version 10/);
  assert.ok(
    f
      .output()
      .split("\n")
      .includes("    access key       registered, known to the running vault"),
  );
  assert.ok(
    f
      .output()
      .split("\n")
      .includes(`    mail relay ${mailSocketFor(entry.socket)} (0 stored passwords)`),
  );
  assert.equal(await runVaultCommand(["status", "--bogus"], f.options), 2);
});

test("status shows the relay socket and the number of stored passwords", async (t) => {
  const f = vaultCommandFixture(t);
  assert.equal(await install(f), 0);
  const [entry] = f.readEnrollment().instances;
  const hostKey = sshKeyPair().public.split(/\s+/).slice(0, 2).join(" ");
  const client = new VaultClient({
    socket: entry.socket,
    access: accessForSocket(entry.socket),
  });
  const accessId = randomUUID();
  for (const port of [22, 2222])
    await client.putPassword(
      {
        accessId: port === 22 ? accessId : randomUUID(),
        revision: randomUUID(),
        host: "secret-host.example",
        port,
        username: "deploy",
        hostKey,
      },
      "status-secret-pw",
    );
  // Unprivileged: the user's own instance is asked.
  f.options.getuid = () => f.uid;
  f.lines.length = 0;
  assert.equal(await runVaultCommand(["status", "--json"], f.options), 0);
  const status = JSON.parse(f.output());
  assert.equal(status.instances[0].relaySocket, relaySocketFor(entry.socket));
  assert.equal(status.instances[0].passwords, 2);
  f.lines.length = 0;
  assert.equal(await runVaultCommand(["status"], f.options), 0);
  assert.match(f.output(), /relay .*\(2 stored passwords\)/);
  assert.ok(f.output().includes(relaySocketFor(entry.socket)));
  for (const flag of [[], ["--json"]]) {
    f.lines.length = 0;
    await runVaultCommand(["status", ...flag], f.options);
    for (const leak of ["secret-host.example", "status-secret-pw", accessId, "deploy"])
      assert.equal(f.output().includes(leak), false, `${leak} is not shown`);
  }
  // Another user's instance is not asked: no relay, no count.
  f.options.getuid = () => f.uid + 1;
  f.lines.length = 0;
  assert.equal(await runVaultCommand(["status", "--json"], f.options), 0);
  const other = JSON.parse(f.output()).instances[0];
  assert.equal(other.relaySocket, null);
  assert.equal(other.passwords, null);
});

test("status shows the password count of a vault without a relay", () => {
  const instance = {
    uid: 501,
    dataDir: "/data",
    instanceId: "a",
    socket: "/run/501-a.sock",
    socketPresent: true,
    passwordlessSudo: false,
    checked: true,
    reachable: true,
    protocolVersion: 2,
    relaySocket: null,
    passwords: 3,
  };
  const text = (fields) =>
    formatStatus({
      platform: "linux",
      serviceFile: "/s",
      serviceInstalled: true,
      enrollmentFile: "/e",
      enrollmentPresent: true,
      enrollmentValid: true,
      enrollmentTrusted: true,
      instances: [{ ...instance, ...fields }],
    });
  assert.match(text({}), /relay: none \(3 stored passwords\)/);
  assert.match(text({ passwords: 1 }), /relay: none \(1 stored password\)/);
  assert.match(
    text({ protocolVersion: 1, passwords: null }),
    /relay: none \(SFTP passwords stay in files\)/,
  );
  assert.doesNotMatch(
    text({ checked: false, reachable: null, protocolVersion: null, passwords: null }),
    /relay/,
  );
});

test("status shows the forwarder socket and the number of token records", async (t) => {
  const f = vaultCommandFixture(t);
  assert.equal(await install(f), 0);
  const [entry] = f.readEnrollment().instances;
  const forwarder = forwarderSocketFor(entry.socket);
  // The daemon's forwarder wants the installation's access key (of the data folder).
  keyForwarder(forwarder, ensureAccessKey(entry.dataDir));
  const secret = "made-up-status-token-5d1e";
  const refs = [randomUUID(), randomUUID()];
  for (const ref of refs) {
    const answer = await forwarderRequest(forwarder, {
      method: "PUT",
      path: `/.vault/tokens/${ref}`,
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        kind: "plane",
        origin: "https://plane.example",
        placement: { in: "header", name: "x-api-key", prefix: "" },
        secret,
      }),
    });
    assert.equal(answer.status, 201);
  }
  f.options.getuid = () => f.uid;
  f.lines.length = 0;
  assert.equal(await runVaultCommand(["status", "--json"], f.options), 0);
  const [instance] = JSON.parse(f.output()).instances;
  assert.equal(instance.forwarderSocket, forwarder);
  assert.ok(instance.forwarderSocket.endsWith(".http.sock"));
  assert.equal(instance.tokens, 2);
  f.lines.length = 0;
  assert.equal(await runVaultCommand(["status"], f.options), 0);
  assert.ok(f.output().includes(`    forwarder ${forwarder} (2 stored tokens)`));
  for (const flag of [[], ["--json"]]) {
    f.lines.length = 0;
    await runVaultCommand(["status", ...flag], f.options);
    for (const leak of [secret, ...refs, "plane.example"])
      assert.equal(f.output().includes(leak), false, `${leak} is not shown`);
  }
  // Another user's instance is not asked.
  f.options.getuid = () => f.uid + 1;
  f.lines.length = 0;
  assert.equal(await runVaultCommand(["status", "--json"], f.options), 0);
  const other = JSON.parse(f.output()).instances[0];
  assert.equal(other.forwarderSocket, null);
  assert.equal(other.tokens, null);
});

test("status names a missing forwarder and an older vault's tokens", () => {
  const text = (fields) =>
    formatStatus({
      platform: "linux",
      serviceFile: "/s",
      serviceInstalled: true,
      enrollmentFile: "/e",
      enrollmentPresent: true,
      enrollmentValid: true,
      enrollmentTrusted: true,
      instances: [
        {
          uid: 501,
          dataDir: "/data",
          instanceId: "a",
          socket: "/run/501-a.sock",
          socketPresent: true,
          passwordlessSudo: false,
          checked: true,
          reachable: true,
          protocolVersion: 5,
          relaySocket: "/run/501-a.relay.sock",
          passwords: 0,
          forwarderSocket: null,
          tokens: null,
          ...fields,
        },
      ],
    });
  assert.ok(
    text({ forwarderSocket: "/run/501-a.http.sock", tokens: 1 }).includes(
      "    forwarder /run/501-a.http.sock (1 stored token)",
    ),
  );
  assert.ok(text({ tokens: 3 }).includes("    forwarder: none (3 stored tokens)"));
  assert.ok(
    text({ protocolVersion: 2 }).includes(
      "    forwarder: none (HTTP tokens stay in files)",
    ),
  );
  assert.doesNotMatch(
    text({ checked: false, reachable: null, protocolVersion: null, passwords: null }),
    /forwarder/,
  );
});

test("status names the mail relay and the number of email password records", () => {
  const text = (fields) =>
    formatStatus({
      platform: "linux",
      serviceFile: "/s",
      serviceInstalled: true,
      enrollmentFile: "/e",
      enrollmentPresent: true,
      enrollmentValid: true,
      enrollmentTrusted: true,
      instances: [
        {
          uid: 501,
          dataDir: "/data",
          instanceId: "a",
          socket: "/run/501-a.sock",
          socketPresent: true,
          passwordlessSudo: false,
          checked: true,
          reachable: true,
          protocolVersion: 9,
          relaySocket: null,
          passwords: 0,
          forwarderSocket: null,
          tokens: 0,
          mailSocket: null,
          mailPasswords: null,
          ...fields,
        },
      ],
    });
  const lines = (fields) => text(fields).split("\n");
  assert.ok(
    lines({ mailSocket: "/run/501-a.mail.sock", mailPasswords: 2 }).includes(
      "    mail relay /run/501-a.mail.sock (2 stored passwords)",
    ),
  );
  // The socket could not be bound: the administrator sees it here, not only in the log.
  assert.ok(
    lines({ mailPasswords: 1 }).includes("    mail relay: none (1 stored password)"),
  );
  assert.ok(
    lines({ protocolVersion: 8 }).includes(
      "    mail relay: none (email passwords stay in files)",
    ),
  );
  assert.doesNotMatch(
    text({ checked: false, reachable: null, protocolVersion: null }),
    /mail relay/,
  );
});

test("status of a machine without the vault", async (t) => {
  const f = vaultCommandFixture(t);
  f.options.getuid = () => f.uid;
  assert.equal(await runVaultCommand(["status", "--json"], f.options), 0);
  const status = JSON.parse(f.output());
  assert.equal(status.serviceInstalled, false);
  assert.equal(status.enrollmentPresent, false);
  assert.deepEqual(status.instances, []);
});

test("unknown subcommands and missing options are usage errors", async (t) => {
  const f = vaultCommandFixture(t);
  assert.equal(await runVaultCommand([], f.options), 2);
  assert.equal(await runVaultCommand(["frobnicate"], f.options), 2);
  assert.equal(await runVaultCommand(["install", "--user", "alice"], f.options), 2);
  assert.equal(await runVaultCommand(["export"], f.options), 2);
  assert.equal(await runVaultCommand(["remove", "--now"], f.options), 2);
});

test("remove refuses while an instance is enrolled", async (t) => {
  const f = vaultCommandFixture(t);
  assert.equal(await install(f), 0);
  f.calls.length = 0;
  f.lines.length = 0;
  assert.equal(await runVaultCommand(["remove"], f.options), 1);
  assert.match(f.output(), /still enrolled/);
  assert.ok(f.output().includes(fs.realpathSync(f.dataDir)));
  assert.ok(f.output().includes("export --data-dir"));
  assert.equal(f.calls.length, 0);
  assert.ok(fs.existsSync(f.paths.serviceFile));
});

test("remove refuses while the state directory still holds a key file", async (t) => {
  const f = vaultCommandFixture(t);
  fs.mkdirSync(f.paths.enrollmentDir, { recursive: true });
  fs.writeFileSync(f.paths.enrollmentFile, JSON.stringify({ version: 1, instances: [] }));
  const folder = path.join(f.paths.stateDir, "501", "gone");
  fs.mkdirSync(folder, { recursive: true });
  fs.writeFileSync(path.join(folder, `${"a".repeat(64)}.key`), "secret");
  assert.equal(await runVaultCommand(["remove"], f.options), 1);
  assert.ok(f.output().includes(path.join(folder, `${"a".repeat(64)}.key`)));
  assert.match(f.output(), /Run export again for the data directory/);
  assert.equal(f.calls.length, 0);
  assert.ok(fs.existsSync(f.paths.enrollmentFile));
});

test("remove refuses while the state directory still holds a password record", async (t) => {
  const f = vaultCommandFixture(t);
  fs.mkdirSync(f.paths.enrollmentDir, { recursive: true });
  fs.writeFileSync(f.paths.enrollmentFile, JSON.stringify({ version: 1, instances: [] }));
  const accessId = randomUUID();
  const folder = path.join(f.paths.stateDir, "501", "gone", "passwords", accessId);
  fs.mkdirSync(folder, { recursive: true });
  const record = path.join(folder, `${randomUUID()}.json`);
  fs.writeFileSync(record, JSON.stringify({ version: 1, password: "remove-secret-pw" }));
  // The relay host key is no key file and no record.
  const relay = path.join(f.paths.stateDir, "501", "gone", "relay");
  fs.mkdirSync(relay);
  fs.writeFileSync(path.join(relay, "host_ed25519"), "relay key");
  assert.equal(await runVaultCommand(["remove"], f.options), 1);
  assert.ok(f.output().includes(record));
  assert.equal(f.output().includes(path.join(relay, "host_ed25519")), false);
  assert.equal(f.output().includes("remove-secret-pw"), false);
  assert.match(f.output(), /Run export again for the data directory/);
  assert.equal(f.calls.length, 0);
  assert.ok(fs.existsSync(record));
  fs.rmSync(record);
  assert.equal(await runVaultCommand(["remove"], f.options), 0);
  assert.equal(fs.existsSync(f.paths.stateDir), false);
});

test("remove refuses while email password records remain", async (t) => {
  const f = vaultCommandFixture(t);
  fs.mkdirSync(f.paths.enrollmentDir, { recursive: true });
  fs.writeFileSync(f.paths.enrollmentFile, JSON.stringify({ version: 1, instances: [] }));
  const folder = path.join(f.paths.stateDir, "501", "gone", "mail", randomUUID());
  fs.mkdirSync(folder, { recursive: true });
  const record = path.join(folder, `${randomUUID()}.json`);
  fs.writeFileSync(record, JSON.stringify({ version: 1, password: "pw-secret" }));
  assert.equal(await runVaultCommand(["remove"], f.options), 1);
  assert.ok(f.output().includes(record));
  assert.match(
    f.output(),
    /still holds keys, SFTP passwords, email passwords or HTTP tokens/,
  );
  assert.equal(f.output().includes("pw-secret"), false);
  assert.equal(f.calls.length, 0);
  assert.ok(fs.existsSync(f.paths.stateDir));
  fs.rmSync(record);
  assert.equal(await runVaultCommand(["remove"], f.options), 0);
  assert.equal(fs.existsSync(f.paths.stateDir), false);
});

test("remove refuses while token records remain", async (t) => {
  const f = vaultCommandFixture(t);
  fs.mkdirSync(f.paths.enrollmentDir, { recursive: true });
  fs.writeFileSync(f.paths.enrollmentFile, JSON.stringify({ version: 1, instances: [] }));
  const folder = path.join(f.paths.stateDir, "501", "gone", "tokens");
  fs.mkdirSync(folder, { recursive: true });
  const record = path.join(folder, `${randomUUID()}.json`);
  fs.writeFileSync(record, JSON.stringify({ version: 1, secret: "remove-secret-token" }));
  assert.equal(await runVaultCommand(["remove"], f.options), 1);
  assert.ok(f.output().includes(record));
  assert.match(
    f.output(),
    /still holds keys, SFTP passwords, email passwords or HTTP tokens/,
  );
  assert.equal(f.output().includes("remove-secret-token"), false);
  assert.equal(f.calls.length, 0);
  assert.ok(fs.existsSync(f.paths.stateDir));
  fs.rmSync(record);
  assert.equal(await runVaultCommand(["remove"], f.options), 0);
  assert.equal(fs.existsSync(f.paths.stateDir), false);
});

for (const platform of ["linux", "darwin"])
  test(`remove unloads the service and deletes everything it installed (${platform})`, async (t) => {
    const f = vaultCommandFixture(t, { platform, existing: { user: true, group: true } });
    assert.equal(await install(f), 0);
    const [entry] = f.readEnrollment().instances;
    // Killed, as a vault that dropped its privileges stops: its sockets stay behind.
    f.options.run("systemctl", ["stop", "dev.agentpier.vault.service"]);
    // As after `export`: no instance left, an empty key folder and the audit log.
    fs.writeFileSync(
      f.paths.enrollmentFile,
      JSON.stringify({ version: 1, instances: [] }),
    );
    assert.ok(
      fs.existsSync(path.join(f.paths.stateDir, String(f.uid), entry.instanceId)),
    );
    fs.writeFileSync(f.paths.logFile, "log");
    // The relay's host key and the sockets of the instance that is no longer enrolled
    // are left by the daemon; remove takes them with the state and run folders.
    const keyFolder = path.join(f.paths.stateDir, String(f.uid), entry.instanceId);
    assert.ok(fs.existsSync(path.join(keyFolder, "relay", "host_ed25519")));
    assert.ok(fs.lstatSync(relaySocketFor(entry.socket)).isSocket());
    f.calls.length = 0;
    assert.equal(await runVaultCommand(["remove"], f.options), 0);
    for (const gone of [
      f.paths.serviceFile,
      f.paths.codeDir,
      f.paths.runDir,
      f.paths.stateDir,
      f.paths.enrollmentFile,
      f.paths.enrollmentDir,
    ])
      assert.ok(!fs.existsSync(gone), `${gone} is gone`);
    const expected =
      platform === "darwin"
        ? [
            "launchctl bootout system/dev.agentpier.vault",
            "dscl . -read /Users/_agentpier-vault RecordName",
            "dscl . -delete /Users/_agentpier-vault",
            "dscl . -read /Groups/_agentpier-vault RecordName",
            "dscl . -delete /Groups/_agentpier-vault",
          ]
        : [
            "systemctl disable --now dev.agentpier.vault.service",
            "systemctl daemon-reload",
            "id -u agentpier-vault",
            "userdel agentpier-vault",
            "getent group agentpier-vault",
            "groupdel agentpier-vault",
          ];
    assert.deepEqual(commands(f), expected);
    if (platform === "darwin") assert.ok(!fs.existsSync(f.paths.logFile));
    // A second run finds nothing to do and still succeeds.
    assert.equal(await runVaultCommand(["remove"], f.options), 0);
  });
