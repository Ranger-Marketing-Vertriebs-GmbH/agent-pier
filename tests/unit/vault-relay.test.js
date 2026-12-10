import assert from "node:assert/strict";
import { createHash, randomBytes, randomUUID } from "node:crypto";
import { once } from "node:events";
import fs from "node:fs";
import net from "node:net";
import path from "node:path";
import test from "node:test";
import ssh2 from "ssh2";
import {
  RELAY_EXIT,
  relayExecRefusal,
  relayLogin,
} from "../../server/features/ssh/vault-relay-wire.js";
import {
  accessDigest,
  relayAccessLine,
} from "../../server/features/ssh/vault-access-wire.js";
import { PasswordFiles } from "../../vault/password-files.mjs";
import { relayLimits, serveRelay } from "../../vault/relay.mjs";
import { sshKeyPair, startSftpServer } from "../helpers/sftp-server.js";

const { Client, Server } = ssh2;

// Unix socket paths stay under /tmp/apv- for the 104-byte limit of macOS.
const base = fs.mkdtempSync("/tmp/apv-");
process.on("exit", () => fs.rmSync(base, { recursive: true, force: true }));

const relayKey = sshKeyPair();
const instanceId = randomUUID();
const logs = [];
const auditFiles = [];
// Every password a test stores, for the final check that none was logged.
const passwordsUsed = new Set(["pw-secret"]);
const cleanups = [];
// The access key of each relay, by socket.
const accessKeys = new Map();

test.afterEach(async () => {
  while (cleanups.length) await cleanups.pop()();
});

async function until(check, { timeout = 5000, message = "condition" } = {}) {
  const deadline = Date.now() + timeout;
  while (!(await check())) {
    if (Date.now() > deadline) throw new Error(`Timed out waiting for ${message}`);
    await new Promise((resolve) => setTimeout(resolve, 20));
  }
}

const sha256 = (file) => createHash("sha256").update(fs.readFileSync(file)).digest("hex");

async function target(options) {
  const server = await startSftpServer(options);
  cleanups.push(() => server.close());
  return server;
}

async function startRelay(limits = {}, { firstLineMs, digest } = {}) {
  const folder = fs.mkdtempSync(path.join(base, "r-"));
  const accessKey = randomBytes(32).toString("base64url");
  const socket = path.join(folder, "relay.sock");
  const passwords = new PasswordFiles({ root: path.join(folder, "passwords") });
  const auditFile = path.join(folder, "audit.log");
  auditFiles.push(auditFile);
  const server = net.createServer();
  await new Promise((resolve) => server.listen(socket, resolve));
  const relay = serveRelay({
    server,
    hostKey: relayKey.private,
    passwords,
    auditFile,
    uid: 501,
    instanceId,
    log: (text) => logs.push(String(text)),
    limits: { ...relayLimits, ...limits },
    accessDigest: digest === undefined ? accessDigest(accessKey) : digest,
    ...(firstLineMs ? { firstLineMs } : {}),
  });
  accessKeys.set(socket, accessKey);
  cleanups.push(() => new Promise((resolve) => server.close(() => resolve())));
  return {
    socket,
    server,
    relay,
    accessKey,
    store(sftpTarget, overrides = {}) {
      const record = {
        accessId: randomUUID(),
        revision: randomUUID(),
        host: sftpTarget.host,
        port: sftpTarget.port,
        username: "deploy",
        hostKey: sftpTarget.hostKey,
        password: "pw-secret",
        ...overrides,
      };
      passwordsUsed.add(record.password);
      passwords.put(record);
      return { ...record, login: relayLogin(record.accessId, record.revision) };
    },
    passwords,
    audit() {
      if (!fs.existsSync(auditFile)) return [];
      return fs
        .readFileSync(auditFile, "utf8")
        .split("\n")
        .filter(Boolean)
        .map((line) => JSON.parse(line));
    },
  };
}

// The relay's first line names `username` with the relay's key unless `line` is given.
function frontOptions(socket, username, { line, ...extra } = {}) {
  const sock = net.connect(socket);
  sock.write(line ?? relayAccessLine(username, accessKeys.get(socket)));
  return {
    sock,
    username,
    readyTimeout: 5000,
    hostVerifier: () => true,
    ...extra,
  };
}

// An ssh2 client signed in to the relay with auth "none".
function front(socket, username, extra = {}) {
  return new Promise((resolve, reject) => {
    const client = new Client();
    client.once("ready", () => resolve(client));
    client.on("error", reject);
    client.connect(frontOptions(socket, username, extra));
    cleanups.push(() => client.destroy());
  });
}

const sftpOf = (client) =>
  new Promise((resolve, reject) =>
    client.sftp((error, sftp) => (error ? reject(error) : resolve(sftp))),
  );

// A session channel opened without any request, to send single requests on.
function openSession(client) {
  return new Promise((resolve, reject) => {
    const wrapper = (error, channel) => (error ? reject(error) : resolve(channel));
    wrapper.type = "session";
    const local = client._chanMgr.add(wrapper);
    client._protocol.session(local, 2 * 1024 * 1024, 32 * 1024);
  });
}

// Sends one channel request with want-reply and answers whether it failed.
function request(channel, send) {
  return new Promise((resolve) => {
    channel._callbacks.push((failed) => resolve(failed === true));
    send(channel._client._protocol, channel.outgoing.id);
  });
}

// Opens the sftp subsystem raw and collects stderr and the exit status.
function rawSubsystem(client) {
  return new Promise((resolve, reject) =>
    client.subsys("sftp", (error, stream) => {
      if (error) return reject(error);
      let stderr = "";
      let code;
      stream.stderr.on("data", (chunk) => (stderr += chunk));
      stream.on("exit", (status) => (code = status));
      stream.on("data", () => {});
      stream.on("close", () => resolve({ stderr, code }));
    }),
  );
}

const fastPut = (sftp, local, remote) =>
  new Promise((resolve, reject) =>
    sftp.fastPut(local, remote, (error) => (error ? reject(error) : resolve())),
  );
const fastGet = (sftp, remote, local) =>
  new Promise((resolve, reject) =>
    sftp.fastGet(remote, local, (error) => (error ? reject(error) : resolve())),
  );

function scratchFile(bytes) {
  const file = path.join(fs.mkdtempSync(path.join(base, "f-")), "data.bin");
  fs.writeFileSync(file, randomBytes(bytes));
  return file;
}

test("the limits are the documented ones", () => {
  assert.deepEqual(relayLimits, {
    maxConnections: 16,
    handshakeMs: 10_000,
    connectMs: 10_000,
    keepaliveMs: 15_000,
    idleMs: 900_000,
  });
});

test("sftp through the relay reads and writes the target's files byte for byte", async () => {
  const sftpTarget = await target();
  const vault = await startRelay();
  const record = vault.store(sftpTarget);
  const client = await front(vault.socket, record.login);
  const sftp = await sftpOf(client);
  const upload = scratchFile(8 * 1024 * 1024);
  await fastPut(sftp, upload, "/up.bin");
  assert.equal(sha256(path.join(sftpTarget.root, "up.bin")), sha256(upload));
  const download = `${upload}.back`;
  await fastGet(sftp, "/up.bin", download);
  assert.equal(sha256(download), sha256(upload));
  const lines = vault.audit();
  assert.equal(lines.length, 1);
  assert.equal(lines[0].action, "relay");
  assert.equal(lines[0].accessId, record.accessId);
  assert.equal(lines[0].revision, record.revision);
  assert.equal(lines[0].outcome, "ok");
  assert.equal(lines[0].uid, 501);
  assert.equal(lines[0].instanceId, instanceId);
});

test("an unknown login is refused at sign-in and audited as refused", async () => {
  const sftpTarget = await target();
  const vault = await startRelay();
  vault.store(sftpTarget);
  const unknown = relayLogin(randomUUID(), randomUUID());
  // "deploy" and "" sign in on a connection whose first line named `unknown`.
  const line = relayAccessLine(unknown, vault.accessKey);
  for (const login of [unknown, "deploy", ""]) {
    const error = await front(vault.socket, login, { line }).then(
      () => assert.fail("signed in"),
      (failure) => failure,
    );
    assert.equal(error.level, "client-authentication");
  }
  const lines = vault.audit();
  assert.equal(lines.length, 3);
  assert.ok(lines.every((line) => line.action === "relay" && line.outcome === "refused"));
  assert.equal(lines[0].accessId, unknown.split(".")[0]);
  assert.equal(lines[1].accessId, undefined);
  assert.equal(sftpTarget.authAttempts(), 0);
});

test("a stale revision never connects", async () => {
  const sftpTarget = await target();
  const vault = await startRelay();
  const first = vault.store(sftpTarget);
  const second = vault.store(sftpTarget, { accessId: first.accessId });
  vault.passwords.remove(first.accessId, { revision: first.revision });
  const error = await front(vault.socket, first.login).then(
    () => assert.fail("signed in"),
    (failure) => failure,
  );
  assert.equal(error.level, "client-authentication");
  assert.equal(sftpTarget.authAttempts(), 0);
  const client = await front(vault.socket, second.login);
  await sftpOf(client);
  assert.equal(sftpTarget.authAttempts(), 1);
});

test("a record removed between sign-in and the sftp request never connects", async () => {
  const sftpTarget = await target();
  const vault = await startRelay();
  const record = vault.store(sftpTarget);
  const client = await front(vault.socket, record.login);
  vault.passwords.remove(record.accessId, { revision: record.revision });
  const raw = await rawSubsystem(client);
  assert.equal(raw.code, RELAY_EXIT.SFTP_FAILED);
  assert.match(raw.stderr, /SFTP_FAILED/);
  assert.equal(sftpTarget.authAttempts(), 0);
  assert.deepEqual(
    vault.audit().map((line) => line.outcome),
    ["refused"],
  );
});

// An ssh2 target that only offers keyboard-interactive and asks the given rounds of
// prompts in order, recording every answer; it never lets the client in.
async function promptingTarget(rounds, { hostKey = sshKeyPair() } = {}) {
  const answers = [];
  const server = new Server({ hostKeys: [hostKey.private] }, (client) => {
    client.on("error", () => {});
    client.on("authentication", (ctx) => {
      if (ctx.method !== "keyboard-interactive")
        return ctx.reject(["keyboard-interactive"]);
      const ask = (index) => {
        if (index >= rounds.length) return ctx.reject(["keyboard-interactive"]);
        ctx.prompt(rounds[index], (given) => {
          answers.push(given);
          ask(index + 1);
        });
      };
      ask(0);
    });
  });
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  cleanups.push(() => new Promise((resolve) => server.close(() => resolve())));
  return {
    host: "127.0.0.1",
    port: server.address().port,
    hostKey: hostKey.public.split(/\s+/).slice(0, 2).join(" "),
    answers,
  };
}

test("keyboard-interactive answers only one lone hidden prompt with the password", async () => {
  const prompting = await promptingTarget([
    [{ prompt: "Login: ", echo: true }],
    [
      { prompt: "Password: ", echo: false },
      { prompt: "Code: ", echo: false },
    ],
    [{ prompt: "Password: ", echo: false }],
    [{ prompt: "Password again: ", echo: false }],
  ]);
  const vault = await startRelay();
  const record = vault.store(prompting, { password: "kbd-secret" });
  const client = await front(vault.socket, record.login);
  const raw = await rawSubsystem(client);
  assert.equal(raw.code, RELAY_EXIT.SFTP_AUTH_FAILED);
  assert.deepEqual(prompting.answers, [[""], ["", ""], ["kbd-secret"], [""]]);
});

test("a target with a host key of another type than the pinned one never signs in", async () => {
  const prompting = await promptingTarget([[{ prompt: "Password: ", echo: false }]], {
    hostKey: ssh2.utils.generateKeyPairSync("ecdsa", { bits: 256 }),
  });
  const vault = await startRelay();
  // The record pins an ed25519 key; the target only has an ECDSA one.
  const record = vault.store(prompting, { hostKey: sshKeyPair().public });
  const client = await front(vault.socket, record.login);
  const raw = await rawSubsystem(client);
  assert.ok(
    [RELAY_EXIT.SFTP_HOST_KEY_MISMATCH, RELAY_EXIT.SFTP_FAILED].includes(raw.code),
    `exit status ${raw.code}`,
  );
  assert.deepEqual(prompting.answers, []);
});

test("only auth none is offered", async () => {
  const sftpTarget = await target();
  const vault = await startRelay();
  const record = vault.store(sftpTarget);
  const seen = [];
  const error = await front(vault.socket, record.login, {
    authHandler(methodsLeft) {
      seen.push(methodsLeft);
      if (seen.length === 1)
        return { type: "password", username: record.login, password: "guess" };
      return false;
    },
  }).then(
    () => assert.fail("signed in"),
    (failure) => failure,
  );
  assert.equal(error.level, "client-authentication");
  // RFC 4252 never lists "none": the failure offers no other method at all.
  assert.deepEqual(seen, [null, []]);
  assert.equal(sftpTarget.authAttempts(), 0);
});

test("shell, pty, env, x11, agent forwarding, direct-tcpip and tcpip-forward are refused", async () => {
  const sftpTarget = await target();
  const vault = await startRelay();
  const record = vault.store(sftpTarget);
  const client = await front(vault.socket, record.login);
  const session = await openSession(client);
  const cookie = "ab".repeat(16);
  const refused = {
    pty: await request(session, (p, id) => p.pty(id, 24, 80, 0, 0, "xterm", null, true)),
    env: await request(session, (p, id) => p.env(id, "LANG", "C", true)),
    x11: await request(session, (p, id) =>
      p.x11Forward(
        id,
        { single: false, protocol: "MIT-MAGIC-COOKIE-1", cookie, screen: 0 },
        true,
      ),
    ),
    agent: await request(session, (p, id) => p.openssh_agentForward(id, true)),
    shell: await request(session, (p, id) => p.shell(id, true)),
  };
  assert.deepEqual(refused, {
    pty: true,
    env: true,
    x11: true,
    agent: true,
    shell: true,
  });
  const direct = await new Promise((resolve) =>
    client.forwardOut("127.0.0.1", 1, sftpTarget.host, sftpTarget.port, (error) =>
      resolve(error),
    ),
  );
  assert.ok(direct instanceof Error);
  const remote = await new Promise((resolve) =>
    client.forwardIn("127.0.0.1", 0, (error) => resolve(error)),
  );
  assert.ok(remote instanceof Error);
  const streamlocal = await new Promise((resolve) =>
    client.openssh_forwardOutStreamLocal(vault.socket, (error) => resolve(error)),
  );
  assert.ok(streamlocal instanceof Error);
  assert.equal(sftpTarget.authAttempts(), 0);
  assert.equal(vault.relay.open(), 0);
});

test("exec is answered with the scp -s line and exit status 1, never forwarded", async () => {
  const sftpTarget = await target();
  const vault = await startRelay();
  const record = vault.store(sftpTarget);
  const client = await front(vault.socket, record.login);
  const result = await new Promise((resolve, reject) =>
    client.exec("scp -t /tmp", (error, stream) => {
      if (error) return reject(error);
      let stderr = "";
      let stdout = "";
      let code;
      stream.stderr.on("data", (chunk) => (stderr += chunk));
      stream.on("data", (chunk) => (stdout += chunk));
      stream.on("exit", (status) => (code = status));
      stream.on("close", () => resolve({ stderr, stdout, code }));
    }),
  );
  assert.deepEqual(result, { stderr: relayExecRefusal, stdout: "", code: 1 });
  assert.equal(sftpTarget.authAttempts(), 0);
  assert.equal(vault.relay.open(), 0);
});

test("a second session channel on one connection is refused", async () => {
  const sftpTarget = await target();
  const vault = await startRelay();
  const record = vault.store(sftpTarget);
  const client = await front(vault.socket, record.login);
  const sftp = await sftpOf(client);
  const second = await new Promise((resolve) =>
    client.exec("true", (error) => resolve(error)),
  );
  assert.ok(second instanceof Error);
  const third = await new Promise((resolve) => client.sftp((error) => resolve(error)));
  assert.ok(third instanceof Error);
  // The first channel still works.
  const names = await new Promise((resolve, reject) =>
    sftp.readdir("/", (error, list) => (error ? reject(error) : resolve(list))),
  );
  assert.ok(Array.isArray(names));
  assert.equal(sftpTarget.authAttempts(), 1);
});

test("wrong password ends with the reason line and exit status 203", async () => {
  const sftpTarget = await target();
  const vault = await startRelay();
  const record = vault.store(sftpTarget, { password: "wrong-password-marker" });
  const client = await front(vault.socket, record.login);
  const error = await sftpOf(client).then(
    () => assert.fail("sftp opened"),
    (failure) => failure,
  );
  assert.equal(error.code, RELAY_EXIT.SFTP_AUTH_FAILED);
  const again = await front(vault.socket, record.login);
  const raw = await rawSubsystem(again);
  assert.equal(raw.code, 203);
  assert.match(raw.stderr, /^agentpier-vault: SFTP_AUTH_FAILED: .+\r\n$/);
  const outcomes = vault.audit().map((line) => line.outcome);
  assert.deepEqual(outcomes, ["auth", "auth"]);
  await until(() => vault.relay.open() === 0, { message: "back connections closed" });
});

test("a pinned host key mismatch ends with exit status 202", async () => {
  const sftpTarget = await target();
  const vault = await startRelay();
  const record = vault.store(sftpTarget, { hostKey: sftpTarget.otherHostKey });
  const client = await front(vault.socket, record.login);
  const raw = await rawSubsystem(client);
  assert.equal(raw.code, RELAY_EXIT.SFTP_HOST_KEY_MISMATCH);
  assert.match(raw.stderr, /SFTP_HOST_KEY_MISMATCH/);
  assert.equal(sftpTarget.authAttempts(), 0);
  assert.deepEqual(
    vault.audit().map((line) => line.outcome),
    ["host-key"],
  );
});

test("an unreachable target ends with exit status 201", async () => {
  const closed = net.createServer();
  await new Promise((resolve) => closed.listen(0, "127.0.0.1", resolve));
  const { port } = closed.address();
  await new Promise((resolve) => closed.close(resolve));
  const sftpTarget = await target();
  const vault = await startRelay();
  const record = vault.store(sftpTarget, { port });
  const client = await front(vault.socket, record.login);
  const raw = await rawSubsystem(client);
  assert.equal(raw.code, RELAY_EXIT.SFTP_UNREACHABLE);
  assert.match(raw.stderr, /SFTP_UNREACHABLE/);
  assert.deepEqual(
    vault.audit().map((line) => line.outcome),
    ["unreachable"],
  );
});

test("a silent target ends with exit status 204 within the connect timeout", async () => {
  const silent = net.createServer((socket) => socket.on("error", () => {}));
  const held = new Set();
  silent.on("connection", (socket) => held.add(socket));
  await new Promise((resolve) => silent.listen(0, "127.0.0.1", resolve));
  cleanups.push(() => {
    for (const socket of held) socket.destroy();
    return new Promise((resolve) => silent.close(resolve));
  });
  const sftpTarget = await target();
  const vault = await startRelay({ connectMs: 300 });
  const record = vault.store(sftpTarget, { port: silent.address().port });
  const client = await front(vault.socket, record.login);
  const started = Date.now();
  const error = await sftpOf(client).then(
    () => assert.fail("sftp opened"),
    (failure) => failure,
  );
  assert.equal(error.code, RELAY_EXIT.SFTP_TIMEOUT);
  assert.ok(Date.now() - started < 2000, `took ${Date.now() - started} ms`);
  assert.deepEqual(
    vault.audit().map((line) => line.outcome),
    ["timeout"],
  );
  await until(() => vault.relay.open() === 0, { message: "back connection closed" });
});

test("a target that drops mid-transfer closes the front and leaves nothing open", async () => {
  const sftpTarget = await target();
  const source = scratchFile(8 * 1024 * 1024);
  fs.copyFileSync(source, path.join(sftpTarget.root, "big.bin"));
  const vault = await startRelay();
  const record = vault.store(sftpTarget);
  const client = await front(vault.socket, record.login);
  const closed = new Promise((resolve) => client.once("close", resolve));
  const sftp = await sftpOf(client);
  assert.equal(vault.relay.open(), 1);
  sftpTarget.dropAfterBytes(1 << 20);
  // ssh2's fastGet never settles when its channel closes; a read stream errors.
  const stream = sftp.createReadStream("/big.bin");
  stream.resume();
  await assert.rejects(once(stream, "end"), /No response from server/);
  await closed;
  await until(() => vault.relay.open() === 0, { message: "back connection closed" });
});

// SFTP packets for a raw front channel: uint32 length, byte type, uint32 request id, …
function sftpPacket(type, ...fields) {
  const parts = fields.map((field) => {
    if (typeof field === "string") {
      const text = Buffer.from(field);
      const length = Buffer.alloc(4);
      length.writeUInt32BE(text.length);
      return Buffer.concat([length, text]);
    }
    if (Buffer.isBuffer(field)) return field;
    const value = Buffer.alloc(typeof field === "bigint" ? 8 : 4);
    if (typeof field === "bigint") value.writeBigUInt64BE(field);
    else value.writeUInt32BE(field);
    return value;
  });
  const body = Buffer.concat([Buffer.from([type]), ...parts]);
  const length = Buffer.alloc(4);
  length.writeUInt32BE(body.length);
  return Buffer.concat([length, body]);
}

const handleField = (handle) => {
  const length = Buffer.alloc(4);
  length.writeUInt32BE(handle.length);
  return Buffer.concat([length, handle]);
};

test("a front client that stops reading pauses the back leg", async () => {
  const sftpTarget = await target();
  const size = 64 * 1024 * 1024;
  fs.copyFileSync(scratchFile(size), path.join(sftpTarget.root, "huge.bin"));
  const vault = await startRelay();
  const record = vault.store(sftpTarget);
  const client = await front(vault.socket, record.login);
  const stream = await new Promise((resolve, reject) =>
    client.subsys("sftp", (error, channel) => (error ? reject(error) : resolve(channel))),
  );
  // INIT and OPEN, read up to the handle, then never read the channel again.
  stream.write(sftpPacket(1, 3));
  stream.write(sftpPacket(3, 1, "/huge.bin", 1, 0));
  const handle = await new Promise((resolve) => {
    let buffered = Buffer.alloc(0);
    const onData = (chunk) => {
      buffered = Buffer.concat([buffered, chunk]);
      while (buffered.length >= 4 && buffered.length >= 4 + buffered.readUInt32BE(0)) {
        const packet = buffered.subarray(4, 4 + buffered.readUInt32BE(0));
        buffered = buffered.subarray(4 + packet.length);
        if (packet[0] !== 102) continue;
        stream.removeListener("data", onData);
        stream.pause();
        resolve(packet.subarray(9, 9 + packet.readUInt32BE(5)));
      }
    };
    stream.on("data", onData);
  });
  // Every READ of the whole file in flight at once.
  const chunk = 32 * 1024;
  for (let offset = 0, id = 2; offset < size; offset += chunk, id += 1)
    stream.write(sftpPacket(5, id, handleField(handle), BigInt(offset), chunk));
  await new Promise((resolve) => setTimeout(resolve, 2000));
  const [{ back }] = vault.relay.connections();
  const received = back._sock.bytesRead;
  // ssh2's windows and stream buffers (2 MiB each) hold at most a few MiB per leg.
  assert.ok(
    received < 16 * 1024 * 1024,
    `the relay took ${received} bytes from the target`,
  );
  assert.ok(received > 1024 * 1024, `only ${received} bytes arrived`);
});

test("unusual passwords sign in over password and keyboard-interactive", async () => {
  const vault = await startRelay();
  // The ssh2 target refuses packets over 35000 bytes, so the longest password it can
  // check is about 34 KiB; 64 KiB is left to a real sshd (the VM run).
  for (const password of ["pä ss'\"%\\ 🔑", "x".repeat(1024), "a".repeat(34_000)]) {
    for (const keyboardInteractive of [false, true]) {
      const sftpTarget = await target({
        users: { deploy: { password } },
        keyboardInteractive,
      });
      const record = vault.store(sftpTarget, { password });
      const client = await front(vault.socket, record.login);
      const sftp = await sftpOf(client);
      const names = await new Promise((resolve, reject) =>
        sftp.readdir("/", (error, list) => (error ? reject(error) : resolve(list))),
      );
      assert.ok(
        Array.isArray(names),
        `${password.length} bytes, kbd ${keyboardInteractive}`,
      );
      client.end();
    }
  }
});

test("the front closes when the handshake is not finished in time", async () => {
  const vault = await startRelay({ handshakeMs: 200 });
  const socket = net.connect(vault.socket);
  socket.on("data", () => {});
  socket.on("error", () => {});
  const started = Date.now();
  await new Promise((resolve) => socket.once("close", resolve));
  const elapsed = Date.now() - started;
  assert.ok(elapsed >= 150 && elapsed < 2000, `closed after ${elapsed} ms`);
});

test("a connection idle beyond idleMs closes both legs", async () => {
  const sftpTarget = await target();
  const vault = await startRelay({ idleMs: 300 });
  const record = vault.store(sftpTarget);
  const client = await front(vault.socket, record.login);
  const closed = new Promise((resolve) => client.once("close", resolve));
  await sftpOf(client);
  assert.equal(vault.relay.open(), 1);
  await closed;
  await until(() => vault.relay.open() === 0, { message: "back connection closed" });
});

test("connections beyond maxConnections are dropped and later ones are served", async () => {
  const sftpTarget = await target();
  const vault = await startRelay({ maxConnections: 2 });
  const record = vault.store(sftpTarget);
  const first = await front(vault.socket, record.login);
  await front(vault.socket, record.login);
  const error = await front(vault.socket, record.login).then(
    () => assert.fail("a third connection was served"),
    (failure) => failure,
  );
  assert.ok(error instanceof Error);
  first.end();
  await until(
    () =>
      new Promise((resolve) =>
        vault.server.getConnections((_error, count) => resolve(count < 2)),
      ),
    { message: "a free connection slot" },
  );
  const later = await front(vault.socket, record.login);
  await sftpOf(later);
});

test("no password reaches the log or the audit file", () => {
  const texts = [
    logs.join("\n"),
    ...auditFiles
      .filter((file) => fs.existsSync(file))
      .map((file) => fs.readFileSync(file, "utf8")),
  ];
  assert.ok(passwordsUsed.size >= 5);
  for (const password of passwordsUsed)
    for (const text of texts) assert.equal(text.includes(password), false);
});

test("ssh2 keeps the behaviour the relay relies on", async () => {
  const hostKey = sshKeyPair().private;
  const accepted = [];
  const injected = new Set();
  const ssh = new Server({ hostKeys: [hostKey] }, (client) => {
    // (d) the ssh2 connection keeps the socket it was given.
    accepted.push(injected.has(client._sock));
    client.on("error", () => {});
    client.on("authentication", (ctx) => ctx.accept());
    client.on("session", (accept) => {
      const session = accept();
      session.on("subsystem", (acceptSubsystem, _reject, info) => {
        if (info.name === "eof-sync")
          return void accepted.push(Boolean(acceptSubsystem()));
        if (info.name === "eof-late")
          return void setImmediate(() => accepted.push(Boolean(acceptSubsystem())));
        // (b) the exit status sent before end() reaches client.sftp's callback.
        const channel = acceptSubsystem();
        channel.exit(203);
        channel.end();
      });
    });
  });
  const listener = net.createServer((socket) => {
    injected.add(socket);
    ssh.injectSocket(socket);
  });
  const socket = path.join(fs.mkdtempSync(path.join(base, "s-")), "s.sock");
  await new Promise((resolve) => listener.listen(socket, resolve));
  cleanups.push(() => new Promise((resolve) => listener.close(() => resolve())));

  // (c) Server#injectSocket serves a socket accepted by another net.Server.
  const client = await front(socket, "anyone", { line: "" });
  assert.deepEqual(accepted, [true]);

  // (a) subsystem request and EOF in one write: accepted only inside the handler.
  for (const name of ["eof-sync", "eof-late"]) {
    const channel = await openSession(client);
    const protocol = client._protocol;
    client._sock.cork();
    protocol.subsystem(channel.outgoing.id, name, false);
    protocol.channelEOF(channel.outgoing.id);
    client._sock.uncork();
  }
  await until(() => accepted.length === 3, { message: "subsystem handlers" });
  assert.deepEqual(accepted, [true, true, false]);

  const error = await sftpOf(client).then(
    () => assert.fail("sftp opened"),
    (failure) => failure,
  );
  assert.equal(error.code, 203);
});

// A target whose sftp subsystem never reads its input and writes stderr, 64 KiB every
// 50 ms, until closed.
async function stderrTarget() {
  const hostPair = sshKeyPair();
  const server = new Server({ hostKeys: [hostPair.private] }, (client) => {
    client.on("error", () => {});
    client.on("authentication", (ctx) =>
      ctx.method === "password" ? ctx.accept() : ctx.reject(["password"]),
    );
    client.on("session", (accept) => {
      const session = accept();
      session.on("subsystem", (acceptSubsystem) => {
        const channel = acceptSubsystem();
        channel.on("error", () => {});
        channel.stderr.on("error", () => {});
        const timer = setInterval(() => {
          if (channel.stderr.writable) channel.stderr.write(Buffer.alloc(64 * 1024, 101));
        }, 50);
        channel.on("close", () => clearInterval(timer));
        client.on("close", () => clearInterval(timer));
      });
    });
  });
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  cleanups.push(() => new Promise((resolve) => server.close(() => resolve())));
  return {
    host: "127.0.0.1",
    port: server.address().port,
    hostKey: hostPair.public.split(/\s+/).slice(0, 2).join(" "),
  };
}

test("target stderr the front does not read, then a channel close, leaves the relay serving", async () => {
  const noisy = await stderrTarget();
  const vault = await startRelay();
  const record = vault.store(noisy);
  const client = await front(vault.socket, record.login);
  const stream = await new Promise((resolve, reject) =>
    client.subsys("sftp", (error, channel) => (error ? reject(error) : resolve(channel))),
  );
  // The target never reads, so the relay's front channel stays paused with input
  // buffered: a close from the client then ends the channel's stderr at once but holds
  // its "close" event back until that input is consumed.
  stream.write(Buffer.alloc(8 * 1024 * 1024));
  // Never read: once the front's stderr buffer is full it stops opening its window, so
  // the relay's next stderr write to it stays pending.
  let last = -1;
  let still = 0;
  await until(
    () => {
      const now = stream.stderr.readableLength;
      still = now === last && now >= 2 * 1024 * 1024 ? still + 1 : 0;
      last = now;
      return still >= 4;
    },
    { timeout: 20000, message: "front window closed" },
  );
  // A few more chunks wait in the relay (well under its 2 MiB buffer), then the
  // client closes the channel: ssh2 ends the relay's stderr with that write pending.
  await new Promise((resolve) => setTimeout(resolve, 200));
  stream.close();
  await new Promise((resolve) => setTimeout(resolve, 500));
  const sftpTarget = await target();
  const second = vault.store(sftpTarget);
  const again = await front(vault.socket, second.login);
  await sftpOf(again);
});

function emittersOf(connections) {
  const emitters = [];
  const channelsOf = (connection) => {
    emitters.push(connection, connection._sock);
    for (const value of Object.values(connection._chanMgr._channels)) {
      if (typeof value !== "object" || value === null) continue;
      emitters.push(value);
      const channel = value._channel ?? value;
      if (channel !== value) emitters.push(channel);
      if (channel.stderr) emitters.push(channel.stderr);
    }
  };
  for (const { front: frontConnection, back } of connections) {
    channelsOf(frontConnection);
    if (back) channelsOf(back);
  }
  return emitters;
}

function assertGuarded(emitters) {
  for (const emitter of emitters)
    assert.ok(
      emitter.listenerCount("error") > 0,
      `${emitter.constructor.name} has no error listener`,
    );
}

test("every emitter of a live connection has an error listener", async () => {
  const sftpTarget = await target();
  const vault = await startRelay();
  const record = vault.store(sftpTarget);
  const client = await front(vault.socket, record.login);
  await sftpOf(client);
  // Connection and socket of each leg, session, channel and stderr of the front, channel
  // and stderr of the back.
  const bridged = emittersOf(vault.relay.connections());
  assert.equal(bridged.length, 9);
  assertGuarded(bridged);
  client.end();
  await until(() => vault.relay.connections().length === 0, { message: "closed" });

  // While the back connection is being made (it will fail).
  const silent = net.createServer((socket) => socket.on("error", () => {}));
  const held = new Set();
  silent.on("connection", (socket) => held.add(socket));
  await new Promise((resolve) => silent.listen(0, "127.0.0.1", resolve));
  cleanups.push(() => {
    for (const socket of held) socket.destroy();
    return new Promise((resolve) => silent.close(resolve));
  });
  const slow = vault.store(sftpTarget, { port: silent.address().port });
  const waiting = await front(vault.socket, slow.login);
  waiting.subsys("sftp", () => {});
  await until(() => held.size > 0, { message: "back connection started" });
  // Front connection, socket, session, channel, stderr; back connection and socket.
  const connecting = emittersOf(vault.relay.connections());
  assert.equal(connecting.length, 7);
  assertGuarded(connecting);
  // The exec path ends its channel within the same turn, so it has no live moment to
  // inspect; its emitters are guarded where the handler obtains them.
});

test("a signed-in connection without a back outcome is audited", async () => {
  const silent = net.createServer((socket) => socket.on("error", () => {}));
  const held = new Set();
  silent.on("connection", (socket) => held.add(socket));
  await new Promise((resolve) => silent.listen(0, "127.0.0.1", resolve));
  cleanups.push(() => {
    for (const socket of held) socket.destroy();
    return new Promise((resolve) => silent.close(resolve));
  });
  const sftpTarget = await target();
  const vault = await startRelay();
  const record = vault.store(sftpTarget);
  // exec answered with the refusal
  const execClient = await front(vault.socket, record.login);
  await new Promise((resolve) =>
    execClient.exec("scp -t /x", (_error, stream) =>
      stream.on("close", resolve).resume(),
    ),
  );
  execClient.end();
  // signed in, never asked for a subsystem
  const idleClient = await front(vault.socket, record.login);
  idleClient.end();
  // left while the back connection was still being made
  const slow = vault.store(sftpTarget, { port: silent.address().port });
  const leaving = await front(vault.socket, slow.login);
  leaving.subsys("sftp", () => {});
  await until(() => held.size > 0, { message: "back connection started" });
  leaving.end();
  await until(() => vault.audit().length === 3, { message: "three audit lines" });
  await until(() => vault.relay.open() === 0, { message: "back connection closed" });
  assert.deepEqual(
    vault.audit().map(({ accessId, outcome }) => ({ accessId, outcome })),
    [
      { accessId: record.accessId, outcome: "exec-refused" },
      { accessId: record.accessId, outcome: "aborted" },
      { accessId: slow.accessId, outcome: "aborted" },
    ],
  );
});

test("a second exec or subsystem request on a used session ends the connection", async () => {
  const sftpTarget = await target();
  const vault = await startRelay();
  const record = vault.store(sftpTarget);
  for (const second of [
    (p, id) => p.subsystem(id, "sftp", true),
    (p, id) => p.exec(id, "true", true),
    (p, id) => p.subsystem(id, "other", true),
  ]) {
    const client = await front(vault.socket, record.login);
    const closed = new Promise((resolve) => client.once("close", resolve));
    const session = await openSession(client);
    assert.equal(await request(session, (p, id) => p.subsystem(id, "sftp", true)), false);
    const started = Date.now();
    second(client._protocol, session.outgoing.id);
    await closed;
    assert.ok(Date.now() - started < 2000, `closed after ${Date.now() - started} ms`);
  }
  // A non-sftp subsystem on a fresh session is refused and the connection stays.
  const client = await front(vault.socket, record.login);
  const session = await openSession(client);
  assert.equal(await request(session, (p, id) => p.subsystem(id, "other", true)), true);
  await sftpOf(await front(vault.socket, record.login));
});

// A target whose sftp subsystem sends `data`, its exit status and EOF/close, then ends
// the TCP connection at once.
async function finalChunkTarget(data) {
  const hostPair = sshKeyPair();
  const server = new Server({ hostKeys: [hostPair.private] }, (client) => {
    client.on("error", () => {});
    client.on("authentication", (ctx) =>
      ctx.method === "password" ? ctx.accept() : ctx.reject(["password"]),
    );
    client.on("session", (accept) => {
      accept().on("subsystem", (acceptSubsystem) => {
        const channel = acceptSubsystem();
        channel.on("error", () => {});
        channel.write(data, () => {
          channel.exit(0);
          channel.end();
          client.end();
        });
      });
    });
  });
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  cleanups.push(() => new Promise((resolve) => server.close(() => resolve())));
  return {
    host: "127.0.0.1",
    port: server.address().port,
    hostKey: hostPair.public.split(/\s+/).slice(0, 2).join(" "),
  };
}

test("a target that closes right after its last data still delivers every byte", async () => {
  const data = randomBytes(6 * 1024 * 1024);
  const sending = await finalChunkTarget(data);
  const vault = await startRelay();
  const record = vault.store(sending);
  const client = await front(vault.socket, record.login);
  const stream = await new Promise((resolve, reject) =>
    client.subsys("sftp", (error, channel) => (error ? reject(error) : resolve(channel))),
  );
  // Not read until the target's connection is gone: MiBs wait inside the relay.
  await until(() => vault.relay.open() === 0, { message: "target connection closed" });
  const received = createHash("sha256");
  let code;
  stream.on("exit", (status) => (code = status));
  stream.on("data", (chunk) => received.update(chunk));
  await new Promise((resolve) => stream.on("close", resolve));
  assert.equal(received.digest("hex"), createHash("sha256").update(data).digest("hex"));
  assert.equal(code, 0);
});

// The relay's access-denied audit lines (access-gate.mjs).
const denials = (vault) =>
  vault.audit().filter((line) => line.action === "access-denied");

// Signs in over a connection whose first line is `line`; resolves the failure.
const refusedWith = (vault, login, line) =>
  front(vault.socket, login, { line }).then(
    () => assert.fail("signed in"),
    (failure) => failure,
  );

test("the first line must carry the access key: none, a wrong one or key first are refused", async () => {
  const sftpTarget = await target();
  const vault = await startRelay();
  const record = vault.store(sftpTarget);
  const other = randomBytes(32).toString("base64url");
  const lines = [
    "",
    relayAccessLine(record.login, other),
    `${vault.accessKey} ${record.login}\n`,
    `${record.login}\n`,
    `${record.login} ${vault.accessKey}`.padEnd(200, " "),
  ];
  for (const line of lines) {
    const error = await refusedWith(vault, record.login, line);
    assert.notEqual(error.level, "client-authentication");
  }
  assert.equal(sftpTarget.authAttempts(), 0);
  // One audit line for the first denial; the others within the minute are counted.
  assert.deepEqual(
    vault.audit().map(({ action, kind, count }) => ({ action, kind, count })),
    [{ action: "access-denied", kind: "relay", count: 1 }],
  );
  const text = fs.readFileSync(auditFiles.at(-1), "utf8") + logs.join("\n");
  assert.equal(text.includes(vault.accessKey), false);
  assert.equal(text.includes(other), false);
  // The right line still works.
  await sftpOf(await front(vault.socket, record.login));
});

test("an SSH banner as the first line is refused without a byte and audited once", async () => {
  const vault = await startRelay();
  const socket = net.connect(vault.socket);
  socket.on("error", () => {});
  let received = 0;
  socket.on("data", (chunk) => (received += chunk.length));
  socket.write("SSH-2.0-OpenSSH_9.9\r\n");
  await once(socket, "close");
  assert.equal(received, 0);
  assert.equal(denials(vault).length, 1);
});

test("a session admitted for one access cannot sign in as another", async () => {
  const sftpTarget = await target();
  const vault = await startRelay();
  const a = vault.store(sftpTarget);
  const b = vault.store(sftpTarget);
  const error = await refusedWith(
    vault,
    b.login,
    relayAccessLine(a.login, vault.accessKey),
  );
  assert.equal(error.level, "client-authentication");
  assert.equal(sftpTarget.authAttempts(), 0);
  assert.deepEqual(
    vault.audit().map((line) => [line.outcome, line.accessId]),
    [["refused", b.accessId]],
  );
  // The line's own login signs in.
  const client = await front(vault.socket, a.login);
  await sftpOf(client);
  assert.equal(sftpTarget.authAttempts(), 1);
});

// The upper bound is the test's timeout, not a wall-clock assertion.
test(
  "a connection silent past the first-line deadline closes without an audit line",
  { timeout: 10_000 },
  async () => {
    const vault = await startRelay({}, { firstLineMs: 150 });
    const socket = net.connect(vault.socket);
    socket.on("error", () => {});
    const started = Date.now();
    await once(socket, "close");
    const elapsed = Date.now() - started;
    assert.ok(elapsed >= 100, `closed after ${elapsed} ms`);
    assert.deepEqual(vault.audit(), []);
  },
);

test("an instance without a digest refuses every line, the right key's too", async () => {
  const sftpTarget = await target();
  const vault = await startRelay({}, { digest: null });
  const record = vault.store(sftpTarget);
  const error = await refusedWith(
    vault,
    record.login,
    relayAccessLine(record.login, vault.accessKey),
  );
  assert.notEqual(error.level, "client-authentication");
  assert.equal(denials(vault).length, 1);
  assert.equal(sftpTarget.authAttempts(), 0);
});

test("a protocol-9 relay cannot take the line for an SSH identification", () => {
  const key = randomBytes(32).toString("base64url");
  const line = relayAccessLine(relayLogin(randomUUID(), randomUUID()), key);
  assert.match(line, /^[0-9a-f]/);
  assert.equal(line.startsWith("SSH-"), false);
});
