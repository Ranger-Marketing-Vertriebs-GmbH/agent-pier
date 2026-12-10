// The session SSH agent with the real OpenSSH client (ssh, scp, git, rsync) against
// in-process ssh2 servers on 127.0.0.1 and, when one starts, a private sshd. Every
// command runs with the environment the launch adapter produces.
import { after, before, describe, test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import net from "node:net";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { englishServerMessages } from "../../server/lib/i18n/catalog-en.js";
import {
  detectOpenSsh,
  supportsSessionBind,
} from "../../server/features/ssh/ssh-openssh-version.js";
import { resolveOpenSshBinaries } from "../../server/features/ssh/ssh-session-config.js";
import { runSshCommand } from "../../server/features/ssh/ssh-run.js";
import { startExecServer } from "../helpers/ssh-exec-server.js";
import { GUARD_MARK } from "../helpers/session-fs-guard.js";
import { vaultStubBackend } from "../helpers/ssh-vault-stub-backend.js";
import {
  exec,
  freePort,
  openSshFixture,
  started,
  startLocalSshd,
  stop,
  until,
} from "../helpers/ssh-openssh-fixture.js";

const openssh = await detectOpenSsh().catch(() => null);
const unsupported = supportsSessionBind(openssh) ? false : "needs OpenSSH 8.9 or newer";
const hasRsync = String(process.env.PATH)
  .split(path.delimiter)
  .some((dir) => path.isAbsolute(dir) && fs.existsSync(path.join(dir, "rsync")));

const helper = fileURLToPath(new URL("../../server/ssh.mjs", import.meta.url));
const fsGuard = fileURLToPath(new URL("../helpers/session-fs-guard.js", import.meta.url));
const device = fileURLToPath(
  new URL("../fixtures/fake-network-device.mjs", import.meta.url),
);

const denied = (rows, code) =>
  rows.some((row) => row.action === "ssh.denied" && row.details.code === code);

describe("session SSH agent with real OpenSSH", { skip: unsupported }, () => {
  let f;
  // The server's own agent never reaches these sessions, so SSH_AUTH_SOCK is ours.
  const savedSock = process.env.SSH_AUTH_SOCK;
  before(async () => {
    delete process.env.SSH_AUTH_SOCK;
    f = await openSshFixture({ openssh });
  });
  after(async () => {
    if (savedSock !== undefined) process.env.SSH_AUTH_SOCK = savedSock;
    await f?.close();
  });

  test("plain ssh <alias> runs a command through the agent", async (t) => {
    const s = await f.session(t);
    assert.equal(s.alias, "deploy-box");
    // The launch environment: wrappers first, config named, our socket when absent.
    assert.equal(s.env.PATH.split(path.delimiter)[0], s.details.binDir);
    assert.equal(s.env.AGENTPIER_SSH_CONFIG, s.details.configPath);
    assert.equal(s.env.SSH_AUTH_SOCK, s.details.socketPath);
    // "ssh" is found through PATH: the wrapper adds the session config.
    const { stdout } = await exec("ssh", [s.alias, "echo", "agent-ok"], { env: s.env });
    assert.equal(stdout.trim(), "agent-ok");
    assert.equal(f.server.execs.at(-1), "echo agent-ok");
    const connected = s.audit().filter((row) => row.action === "ssh.connected");
    assert.equal(connected.length, 1);
    assert.equal(connected[0].details.accessId, f.host.id);
    assert.equal(s.audit().filter((row) => row.action === "ssh.denied").length, 0);
  });

  test("a local forward reaches a service behind the host", async (t) => {
    const s = await f.session(t);
    const echo = net.createServer((socket) => socket.pipe(socket));
    await new Promise((resolve) => echo.listen(0, "127.0.0.1", resolve));
    t.after(() => new Promise((resolve) => echo.close(resolve)));
    const local = await freePort();
    const tunnel = started(
      s.bin("ssh"),
      ["-N", "-L", `${local}:127.0.0.1:${echo.address().port}`, s.alias],
      { env: s.env },
    );
    t.after(() => stop(tunnel));
    const socket = await until(
      () =>
        new Promise((resolve) => {
          if (tunnel.exitCode !== null) throw new Error(`ssh exited: ${tunnel.err}`);
          const client = net.connect(local, "127.0.0.1");
          client.once("connect", () => resolve(client));
          client.once("error", () => resolve(null));
        }),
    );
    const reply = await new Promise((resolve, reject) => {
      let text = "";
      socket.on("data", (chunk) => {
        text += chunk;
        if (text === "ping") resolve(text);
      });
      socket.once("error", reject);
      socket.write("ping");
    });
    socket.destroy();
    assert.equal(reply, "ping");
  });

  test("git clones a repository over the alias", async (t) => {
    const s = await f.session(t);
    assert.match(s.env.GIT_SSH_COMMAND, /\/bin\/ssh'$/);
    const git = (args, cwd) =>
      exec("git", ["-c", "user.name=T", "-c", "user.email=t@example.test", ...args], {
        env: s.env,
        cwd,
      });
    const bare = path.join(f.remote, `repo-${s.id}.git`);
    const work = path.join(f.root, `work-${s.id}`);
    await git(["init", "-q", "--bare", bare]);
    await git(["init", "-q", work]);
    fs.writeFileSync(path.join(work, "README"), "hello\n");
    await git(["add", "README"], work);
    await git(["commit", "-q", "-m", "init"], work);
    await git(["push", "-q", bare, "HEAD:refs/heads/main"], work);
    const clone = path.join(f.root, `clone-${s.id}`);
    await git(["clone", "-q", "-b", "main", `${s.alias}:${bare}`, clone]);
    assert.equal(fs.readFileSync(path.join(clone, "README"), "utf8"), "hello\n");
    assert.ok(f.server.execs.some((command) => command.startsWith("git-upload-pack")));
  });

  // A file to copy and a fresh remote folder for one session.
  function copyFixture(s) {
    const local = path.join(f.root, `payload-${s.id}`);
    fs.writeFileSync(local, "payload");
    const remoteDir = path.join(f.remote, `copy-${s.id}`);
    fs.mkdirSync(remoteDir);
    return { local, remoteDir };
  }

  test("scp copies a file", async (t) => {
    const s = await f.session(t);
    const { local, remoteDir } = copyFixture(s);
    await exec(s.bin("scp"), ["-O", local, `${s.alias}:${remoteDir}/a.txt`], {
      env: s.env,
    });
    assert.equal(fs.readFileSync(path.join(remoteDir, "a.txt"), "utf8"), "payload");
  });

  // R31: a missing rsync is a tool-unavailable skip, like sshd.
  test(
    "rsync copies a file",
    { skip: hasRsync ? false : "rsync is not installed" },
    async (t) => {
      const s = await f.session(t);
      const { local, remoteDir } = copyFixture(s);
      // rsync reaches the agent through RSYNC_RSH from the launch environment.
      assert.match(s.env.RSYNC_RSH, /\/bin\/ssh'$/);
      await exec("rsync", [local, `${s.alias}:${remoteDir}/b.txt`], { env: s.env });
      assert.equal(fs.readFileSync(path.join(remoteDir, "b.txt"), "utf8"), "payload");
    },
  );

  test("revoking the grant stops the next connection at once, not the open one", async (t) => {
    const s = await f.session(t);
    const open = started(s.bin("ssh"), [s.alias, "cat"], { env: s.env });
    t.after(() => stop(open));
    open.stdin.write("one\n");
    await until(() => {
      if (open.exitCode !== null) throw new Error(`ssh exited: ${open.err}`);
      return open.out.includes("one\n");
    });
    await f.grants.set(s.record, []);
    await assert.rejects(
      exec(s.bin("ssh"), [s.alias, "true"], { env: s.env }),
      /Permission denied/,
    );
    open.stdin.write("two\n");
    await until(() => open.out.includes("two\n"));
    open.stdin.end();
    assert.equal(await open.exited, 0);
    // The agent's files follow the revocation: the alias is gone.
    await f.agents.sync(s.record);
    assert.deepEqual(f.agents.status(s.record).aliases, {});
  });

  test("-l cannot log in as another user of a granted host", async (t) => {
    const s = await f.session(t);
    await assert.rejects(
      exec(s.bin("ssh"), ["-l", "otheruser", s.alias, "true"], { env: s.env }),
      /Permission denied/,
    );
    assert.equal(f.server.logins.includes("otheruser"), false);
    assert.ok(denied(s.audit(), "SSH_AGENT_NOT_GRANTED"));
  });

  test("-o HostName cannot point an alias at another server", async (t) => {
    const s = await f.session(t);
    const elsewhere = ["-o", "HostName=127.0.0.1", "-o", `Port=${f.other.port}`];
    // The pinned host key stops it before any authentication.
    await assert.rejects(
      exec(s.bin("ssh"), [...elsewhere, s.alias, "true"], { env: s.env }),
      /Host key verification failed/,
    );
    // With host key checking switched off and an empty known_hosts the server's key
    // is accepted, but the agent signs only for the pinned host key.
    const known = path.join(f.root, `known-${s.id}`);
    await assert.rejects(
      exec(
        s.bin("ssh"),
        [
          ...elsewhere,
          "-o",
          "StrictHostKeyChecking=no",
          "-o",
          `UserKnownHostsFile=${known}`,
          s.alias,
          "true",
        ],
        { env: s.env },
      ),
      /Permission denied/,
    );
    assert.deepEqual(f.other.logins, []);
    assert.ok(denied(s.audit(), "SSH_AGENT_NOT_GRANTED"));
  });

  test("the agent socket alone does not reach an ungranted server", async (t) => {
    const s = await f.session(t);
    const known = path.join(f.root, `known-${s.id}`);
    await assert.rejects(
      exec(
        "ssh",
        [
          "-F",
          "/dev/null",
          "-o",
          `IdentityAgent=${s.details.socketPath}`,
          "-o",
          `IdentityFile=${path.join(s.details.folder, "keys", `${f.key.id}.pub`)}`,
          "-o",
          "IdentitiesOnly=yes",
          "-o",
          "BatchMode=yes",
          "-o",
          "StrictHostKeyChecking=no",
          "-o",
          `UserKnownHostsFile=${known}`,
          "-p",
          String(f.other.port),
          "deploy@127.0.0.1",
          "true",
        ],
        { env: s.env },
      ),
      /Permission denied/,
    );
    assert.deepEqual(f.other.logins, []);
    assert.ok(denied(s.audit(), "SSH_AGENT_NOT_GRANTED"));
  });

  test("-A forwards nothing the remote host could sign with", async (t) => {
    const s = await f.session(t);
    const before = f.server.agentProbes.length;
    const { stdout } = await exec(s.bin("ssh"), ["-A", s.alias, "echo", "forwarded"], {
      env: s.env,
    });
    assert.equal(stdout.trim(), "forwarded");
    // The server used the forwarded agent like a remote host would.
    const probe = f.server.agentProbes[before];
    assert.ok(probe, "the client accepted the forwarded agent channel");
    assert.equal(probe.sign, f.server.agentMessages.failure);
    assert.ok(denied(s.audit(), "SSH_AGENT_FORWARDING"));
  });

  test("ssh to a non-alias host is passed through without the session config", async (t) => {
    // A recording stand-in for the real ssh, first on the launch PATH, so the
    // wrapper's argv is visible.
    const shim = path.join(f.root, "shim");
    const argvLog = path.join(f.root, "shim-argv");
    fs.mkdirSync(shim, { recursive: true });
    const real = resolveOpenSshBinaries(process.env.PATH).ssh;
    fs.writeFileSync(
      path.join(shim, "ssh"),
      `#!/bin/sh\nprintf '%s\\n' "$@" > '${argvLog}'\nexec '${real}' "$@"\n`,
      { mode: 0o755 },
    );
    const s = await f.session(t, { pathPrefix: shim });
    assert.equal(s.launch.sshAgent.binaries.ssh, path.join(shim, "ssh"));
    const recorded = () => fs.readFileSync(argvLog, "utf8").split("\n").slice(0, -1);
    // OpenSSH finds ~/.ssh through the passwd entry, not $HOME, so the user's config
    // is an explicit temp file here.
    const userConfig = path.join(f.root, "user-config");
    fs.writeFileSync(userConfig, "Host other-alias\n  HostName 127.0.0.1\n  Port 2222\n");
    const { stdout } = await exec(s.bin("ssh"), ["-G", "-F", userConfig, "other-alias"], {
      env: s.env,
    });
    assert.deepEqual(recorded(), ["-G", "-F", userConfig, "other-alias"]);
    assert.match(stdout, /^port 2222$/m);
    // Every -G passes a config, so the user's real ~/.ssh/config is never read.
    await exec(s.bin("ssh"), ["-G", "-F", userConfig, "plain.example.test"], {
      env: s.env,
    });
    assert.deepEqual(recorded(), ["-G", "-F", userConfig, "plain.example.test"]);
    // An alias gets the session config, once, in front.
    const aliased = await exec(s.bin("ssh"), ["-G", s.alias], { env: s.env });
    assert.deepEqual(recorded(), ["-F", s.details.configPath, "-G", s.alias]);
    assert.match(aliased.stdout, new RegExp(`^port ${f.server.port}$`, "m"));
  });

  // The manual helper of a session: `ssh.mjs --data-dir … --session … --access …`.
  const runHelper = (s, accessId, command, env = s.env) =>
    exec(
      process.execPath,
      [
        helper,
        "--data-dir",
        f.dataDir,
        "--session",
        s.id,
        "--access",
        accessId,
        "--",
        ...command,
      ],
      { env },
    );

  test("the manual helper signs in through the session agent", async (t) => {
    const s = await f.session(t);
    // As in a sandbox: nothing below the data folder but the session's agent folder.
    const guarded = {
      deny: [f.dataDir],
      allow: [s.details.folder],
      exact: [f.dataDir],
    };
    const { stdout, stderr } = await exec(
      process.execPath,
      [
        "--import",
        fsGuard,
        helper,
        "--data-dir",
        f.dataDir,
        "--session",
        s.id,
        "--access",
        f.host.id,
        "--",
        "echo",
        "helper-ok",
      ],
      { env: { ...s.env, AGENTPIER_TEST_FS_GUARD: JSON.stringify(guarded) } },
    );
    assert.equal(stderr.includes(GUARD_MARK), false, stderr);
    assert.equal(stdout.trim(), "helper-ok");
    assert.equal(f.server.execs.at(-1), "echo helper-ok");
    const connected = s.audit().filter((row) => row.action === "ssh.connected");
    assert.equal(connected.at(-1).details.accessId, f.host.id);
  });

  test("the manual helper types into an interactive-shell host through the agent", async (t) => {
    const consoleServer = await startExecServer({
      authorizedKeys: [f.key.publicKey],
      users: ["admin"],
      cwd: f.remote,
      shell: [process.execPath, device],
    });
    t.after(() => consoleServer.close());
    const switchHost = await f.store.create({
      name: "Core switch",
      host: "127.0.0.1",
      port: consoleServer.port,
      username: "admin",
      hostKey: consoleServer.hostKey,
      keyId: f.key.id,
      interactiveShell: true,
    });
    const s = await f.session(t, { hosts: [f.host.id, switchHost.id] });
    // No alias for the console host: only the helper reaches it.
    assert.equal(Object.hasOwn(s.aliases, switchHost.id), false);
    const { stdout } = await runHelper(s, switchHost.id, ["show", "version"]);
    assert.match(stdout, /FakeSwitch OS 1\.0/);
    assert.deepEqual(consoleServer.logins, ["admin"]);
    const connected = s.audit().filter((row) => row.action === "ssh.connected");
    assert.equal(connected.at(-1).details.accessId, switchHost.id);
  });

  test("the manual helper needs the session agent and an assigned host", async (t) => {
    const s = await f.session(t);
    const { AGENTPIER_SSH_AUTH_SOCK: _socket, ...withoutAgent } = s.env;
    await assert.rejects(runHelper(s, f.host.id, ["true"], withoutAgent), (error) => {
      assert.equal(error.code, 1);
      assert.equal(error.stderr.trim(), englishServerMessages.ssh.helperNeedsAgent);
      return true;
    });
    // A socket path OpenSSH would read differently is no agent either.
    for (const socket of [
      "relative.sock",
      '/tmp/a"b.sock',
      "/tmp/${HOME}.sock",
      "/tmp/a\\b",
    ])
      await assert.rejects(
        runHelper(s, f.host.id, ["true"], {
          ...withoutAgent,
          AGENTPIER_SSH_AUTH_SOCK: socket,
        }),
        (error) => {
          assert.equal(error.code, 1);
          assert.equal(error.stderr.trim(), englishServerMessages.ssh.helperNeedsAgent);
          return true;
        },
      );
    const other = await f.store.create({
      name: "Unassigned",
      host: "127.0.0.1",
      port: f.other.port,
      username: "deploy",
      hostKey: f.other.hostKey,
      keyId: f.key.id,
    });
    await assert.rejects(runHelper(s, other.id, ["true"]), (error) => {
      assert.equal(error.code, 1);
      assert.equal(error.stderr.trim(), englishServerMessages.ssh.accessNotBound);
      return true;
    });
    assert.deepEqual(f.other.logins, []);
  });

  test("against a local sshd too, when one can start", async (t) => {
    const user = os.userInfo().username;
    const sshd = await startLocalSshd({
      dir: path.join(f.root, "sshd"),
      authorizedKey: f.key.publicKey,
      identity: path.join(f.dataDir, "ssh", "identities", f.key.id, "identity"),
      user,
    });
    if (!sshd) {
      t.skip("sshd is not available or does not start here");
      return;
    }
    t.after(() => sshd.close());
    const host = await f.store.create({
      name: "Local sshd",
      host: "127.0.0.1",
      port: sshd.port,
      username: user,
      hostKey: sshd.hostKey,
      keyId: f.key.id,
    });
    const s = await f.session(t, { hosts: [host.id] });
    assert.equal(s.alias, "local-sshd");
    const { stdout } = await exec(s.bin("ssh"), [s.alias, "echo", "sshd-ok"], {
      env: s.env,
    });
    // The login shell's startup files may print too.
    assert.match(stdout, /^sshd-ok$/m);
    assert.ok(s.audit().some((row) => row.action === "ssh.connected"));
  });
});

// Every `-o` value and plain argument of one connection that names `socket`.
const naming = (args, socket) => args.filter((arg) => arg.split("=").includes(socket));
const agentOption = (args) =>
  args.find((arg) => arg.startsWith("IdentityAgent=")).slice("IdentityAgent=".length);

describe("the server's own ssh in vault mode", { skip: unsupported }, () => {
  let f;
  let keyBackend;
  const savedSock = process.env.SSH_AUTH_SOCK;
  before(async () => {
    delete process.env.SSH_AUTH_SOCK;
    const folder = fs.mkdtempSync("/tmp/apv-");
    keyBackend = vaultStubBackend(folder);
    f = await openSshFixture({ openssh, keyBackend });
    const close = f.close;
    f.close = async () => {
      await close();
      fs.rmSync(folder, { recursive: true, force: true });
    };
  });
  after(async () => {
    if (savedSock !== undefined) process.env.SSH_AUTH_SOCK = savedSock;
    await f?.close();
  });

  const markers = () => {
    const folder = path.join(f.dataDir, "ssh", "call-agents");
    return fs.existsSync(folder) ? fs.readdirSync(folder) : [];
  };

  test("Test connection signs in through a call agent, not the vault socket", async (t) => {
    const signed = keyBackend.signed;
    const runs = [];
    const run = f.store.run;
    f.store.run = (command, args, options) => {
      runs.push(args);
      return run(command, args, options);
    };
    t.after(() => (f.store.run = run));
    assert.deepEqual(await f.store.test(f.host.id), { ok: true });
    assert.equal(keyBackend.signed, signed + 1);
    assert.deepEqual(naming(runs[0], keyBackend.agentSocket), []);
    const socket = agentOption(runs[0]);
    assert.ok(socket.startsWith(path.join(f.home, ".agentpier-ssh") + path.sep));
    assert.equal(fs.existsSync(path.dirname(socket)), false);
    assert.deepEqual(markers(), []);
  });

  test("an agent's SSH run signs in through its own call agent", async () => {
    const signed = keyBackend.signed;
    const connection = await f.store.connection(f.host.id);
    let result;
    try {
      assert.deepEqual(naming(connection.args, keyBackend.agentSocket), []);
      assert.equal(JSON.stringify(connection).includes(keyBackend.agentSocket), false);
      result = await runSshCommand(connection, "echo vault-run", { timeoutMs: 20_000 });
    } finally {
      await connection.cleanup();
    }
    assert.equal(result.exitCode, 0, result.stderr);
    assert.equal(result.stdout.trim(), "vault-run");
    assert.equal(keyBackend.signed, signed + 1);
    assert.equal(fs.existsSync(path.dirname(agentOption(connection.args))), false);
    assert.deepEqual(markers(), []);
  });

  test("the call agent signs for no other user of the same host", async () => {
    const connection = await f.store.connection(f.host.id);
    const args = [...connection.args];
    args[args.indexOf("-l") + 1] = "otheruser";
    try {
      const result = await runSshCommand({ ...connection, args }, "echo no", {
        timeoutMs: 20_000,
      });
      assert.notEqual(result.exitCode, 0);
      assert.match(result.stderr, /Permission denied/);
    } finally {
      await connection.cleanup();
    }
  });
});

describe("the server's own ssh in file mode", { skip: unsupported }, () => {
  test("names no agent and opens no call agent", async (t) => {
    const f = await openSshFixture({ openssh });
    t.after(() => f.close());
    const connection = await f.store.connection(f.host.id);
    t.after(() => connection.cleanup());
    assert.equal(agentOption(connection.args), "none");
    assert.equal(
      connection.args[connection.args.indexOf("-i") + 1],
      `../../identities/${f.key.id}/identity`,
    );
    assert.equal(fs.existsSync(path.join(f.dataDir, "ssh", "call-agents")), false);
    assert.equal(fs.existsSync(path.join(f.home, ".agentpier-ssh")), false);
    assert.deepEqual(await f.store.test(f.host.id), { ok: true });
  });
});
