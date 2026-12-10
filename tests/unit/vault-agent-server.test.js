import assert from "node:assert/strict";
import { execFile, execFileSync } from "node:child_process";
import { createHash, randomBytes, randomUUID } from "node:crypto";
import fs from "node:fs";
import net from "node:net";
import path from "node:path";
import test from "node:test";
import { promisify } from "node:util";
import fc from "fast-check";
import ssh2 from "ssh2";
import { serveVault } from "../../vault/agent-server.mjs";
import { KeyFiles, maxListingBytes, nameOf } from "../../vault/key-files.mjs";
import { MailFiles } from "../../vault/mail-files.mjs";
import { PasswordFiles } from "../../vault/password-files.mjs";
import { TokenFiles } from "../../vault/token-files.mjs";
import {
  AgentFrameReader,
  agentMessage,
  encodeFrame,
  WireReader,
  wireString,
} from "../../server/features/ssh/ssh-agent-protocol.js";
import { ensureAccessKey } from "../../server/features/ssh/vault-access-key.js";
import { accessDigest } from "../../server/features/ssh/vault-access-wire.js";
import { VaultAccess } from "../../server/features/ssh/vault-access.js";
import { VaultClient } from "../../server/features/ssh/vault-client.js";
import { ed25519KeyText, widenedRsaKeyText } from "../helpers/openssh-key-text.js";
import {
  accessFrame,
  exchange,
  extension,
  keyedExchange,
} from "../helpers/vault-agent-client.js";

// The vault runs in this process, so OpenSSH tools must not block the event loop.
const run = promisify(execFile);
const base = fs.mkdtempSync("/tmp/apv-");
process.on("exit", () => fs.rmSync(base, { recursive: true, force: true }));
let counter = 0;

function keyPair(name, args) {
  const file = path.join(base, name);
  execFileSync("ssh-keygen", ["-q", "-t", ...args, "-f", file]);
  return { file, text: fs.readFileSync(file, "utf8") };
}
const rsa = keyPair("rsa", ["rsa", "-b", "2048", "-N", ""]);
const ed = keyPair("ed", ["ed25519", "-N", ""]);

async function vault({
  limits,
  maxKeys,
  relay = null,
  withPasswords = true,
  tokens = null,
  forwarder = null,
  withMail = true,
  mailRelay = null,
  withDigest = true,
  firstFrameMs,
} = {}) {
  const dir = fs.mkdtempSync(path.join(base, "v-"));
  // The installation's access key lives in the data folder, as the server keeps it.
  const key = ensureAccessKey(dir);
  const keyFiles = new KeyFiles({ root: path.join(dir, "keys"), maxKeys });
  const passwords = withPasswords
    ? new PasswordFiles({ root: path.join(dir, "passwords") })
    : null;
  const mail = withMail ? new MailFiles({ root: path.join(dir, "mail") }) : null;
  const auditFile = path.join(dir, "audit.log");
  const socket = path.join(dir, `s${counter++}.sock`);
  const server = net.createServer();
  const logged = [];
  const connections = [];
  server.on("connection", (client) => connections.push(client));
  serveVault({
    server,
    keyFiles,
    auditFile,
    uid: 501,
    instanceId: "inst",
    log: (text) => logged.push(text),
    ...(limits ? { limits } : {}),
    passwords,
    relay,
    tokens,
    forwarder,
    mail,
    mailRelay,
    accessDigest: withDigest ? accessDigest(key) : null,
    ...(firstFrameMs ? { firstFrameMs } : {}),
  });
  await new Promise((resolve) => server.listen(socket, resolve));
  const access = new VaultAccess({ dataDir: dir, socket, log: { warn() {} } });
  return {
    key,
    access,
    // The server's client: keyed by the access, as the backends build it.
    client: () => new VaultClient({ socket, access }),
    exchange: (payloads, options) => keyedExchange(socket, key, payloads, options),
    keyFiles,
    passwords,
    mail,
    auditFile,
    socket,
    server,
    logged,
    connections,
    close: () => {
      for (const client of connections) client.destroy();
      return new Promise((resolve) => server.close(resolve));
    },
  };
}

const auditLines = (file) =>
  fs.readFileSync(file, "utf8").trim().split("\n").map(JSON.parse);

function blobOf(text) {
  return ssh2.utils.parseKey(text).getPublicSSH();
}

function signRequest(blob, data, flags) {
  const f = Buffer.alloc(4);
  f.writeUInt32BE(flags);
  return Buffer.concat([
    Buffer.from([agentMessage.SIGN_REQUEST]),
    wireString(blob),
    wireString(data),
    f,
  ]);
}

const accessId = randomUUID();
const passwordHostKey = `ssh-ed25519 ${blobOf(ed25519KeyText()).toString("base64")}`;
const marker = "vault-marker-pä'\"%🔑-password";

function passwordRecord(overrides = {}) {
  return {
    accessId,
    revision: randomUUID(),
    host: "files.marker-host.test",
    port: 2222,
    username: "deploy",
    hostKey: passwordHostKey,
    password: marker,
    ...overrides,
  };
}

const bindingOf = ({ password: _password, ...binding }) => binding;

function publicLine(frame) {
  assert.equal(frame[0], 29);
  const len = frame.readUInt32BE(1);
  return frame.subarray(5, 5 + len).toString("utf8");
}

const relayHostKey = `ssh-ed25519 ${blobOf(ed25519KeyText()).toString("base64")}`;
// The version reply without a relay, a forwarder, a mail socket or records: u32 10, two
// empty strings, u32 0, an empty string, u32 0, an empty string, u32 0 and u32 1 (the
// digest is known).
const plainVersion = [29, 0, 0, 0, 10, ...Array(28).fill(0), 0, 0, 0, 1];

// The fields of the version reply, which must end after digestKnown.
async function versionFields(socket) {
  const { frames } = await exchange(socket, [extension("version@agentpier.dev")]);
  const reader = new WireReader(frames[0], 1);
  const values = [
    reader.u32(),
    reader.text(),
    reader.text(),
    reader.u32(),
    reader.text(),
    reader.u32(),
    reader.text(),
    reader.u32(),
    reader.u32(),
  ];
  assert.ok(reader.done);
  return values;
}

test("version extension answers 10, the relay socket, its host key and the record count", async () => {
  const v = await vault({ relay: { socket: "/tmp/r.sock", hostKey: relayHostKey } });
  assert.deepEqual(await v.client().versionInfo(), {
    version: 10,
    relaySocket: "/tmp/r.sock",
    relayHostKey,
    passwords: 0,
    forwarderSocket: null,
    tokens: 0,
    mailSocket: null,
    mailPasswords: 0,
    digestKnown: true,
  });
  assert.equal(await v.client().version(), 10);
  v.passwords.put(passwordRecord());
  v.passwords.put(passwordRecord({ accessId: randomUUID() }));
  assert.equal((await v.client().versionInfo()).passwords, 2);
  await v.close();
});

test("the version reply ends with the forwarder socket and the token count", async (t) => {
  const tokens = new TokenFiles({ root: path.join(base, `tokens-${counter}`) });
  const v = await vault({ tokens, forwarder: { socket: "/tmp/f.http.sock" } });
  t.after(() => v.close());
  const fieldsOf = () => versionFields(v.socket);
  assert.deepEqual(await fieldsOf(), [10, "", "", 0, "/tmp/f.http.sock", 0, "", 0, 1]);
  tokens.put({
    ref: randomUUID(),
    kind: "plane",
    origin: "https://plane.example.test",
    placement: { in: "header", name: "x-api-key", prefix: "" },
    secret: "made-up",
  });
  assert.deepEqual(await fieldsOf(), [10, "", "", 0, "/tmp/f.http.sock", 1, "", 0, 1]);
});

test("without a relay the version reply carries empty relay fields", async () => {
  const v = await vault();
  const { frames } = await v.exchange([extension("version@agentpier.dev")]);
  assert.deepEqual([...frames[0]], plainVersion);
  assert.deepEqual(await v.client().versionInfo(), {
    version: 10,
    relaySocket: null,
    relayHostKey: null,
    passwords: 0,
    forwarderSocket: null,
    tokens: 0,
    mailSocket: null,
    mailPasswords: 0,
    digestKnown: true,
  });
  await v.close();
  // A daemon without password storage answers the same and refuses password requests.
  const bare = await vault({ withPasswords: false });
  const client = bare.client();
  assert.deepEqual(await client.versionInfo(), {
    version: 10,
    relaySocket: null,
    relayHostKey: null,
    passwords: 0,
    forwarderSocket: null,
    tokens: 0,
    mailSocket: null,
    mailPasswords: 0,
    digestKnown: true,
  });
  await assert.rejects(client.listPasswords(accessId), { code: "SSH_VAULT_REFUSED" });
  await bare.close();
});

test("a generated key is listed and signs for the keyed client, never for plain OpenSSH", async () => {
  const v = await vault();
  const { frames } = await v.exchange([extension("generate@agentpier.dev")]);
  const line = publicLine(frames[0]);
  assert.match(line, /^ssh-ed25519 [A-Za-z0-9+/]+$/);
  assert.deepEqual(
    fs.readdirSync(v.keyFiles.root).filter((n) => n.startsWith(".")),
    [],
  );
  const blob = Buffer.from(line.split(" ")[1], "base64");
  const client = v.client();
  assert.ok((await client.identities()).some((listed) => listed.equals(blob)));
  const data = Buffer.from("hello vault");
  const reply = new WireReader(await client.sign(blob, data));
  assert.equal(reply.text(), "ssh-ed25519");
  assert.equal(ssh2.utils.parseKey(line).verify(data, reply.string()), true);
  // OpenSSH's own tools send no access key: no identities and no signature.
  const env = { ...process.env, SSH_AUTH_SOCK: v.socket };
  await assert.rejects(run("/usr/bin/ssh-add", ["-L"], { env }));
  const pub = path.join(base, "gen.pub");
  const file = path.join(base, "gen.txt");
  fs.writeFileSync(pub, `${line}\n`);
  fs.writeFileSync(file, "hello vault");
  await assert.rejects(
    run("/usr/bin/ssh-keygen", ["-Y", "sign", "-n", "t", "-f", pub, file], { env }),
  );
  assert.equal(fs.existsSync(`${file}.sig`), false);
  await v.close();
});

test("import returns the public key and never the private key", async () => {
  const v = await vault();
  const { frames, bytes } = await v.exchange([
    extension("import@agentpier.dev", ed.text),
    Buffer.from([agentMessage.REQUEST_IDENTITIES]),
  ]);
  assert.equal(
    publicLine(frames[0]),
    `ssh-ed25519 ${blobOf(ed.text).toString("base64")}`,
  );
  const body = ed.text.split("\n").slice(1, 3).join("\n");
  assert.equal(bytes.includes(Buffer.from(body)), false);
  assert.equal(frames[1][0], 12);
  const bad = await v.exchange([extension("import@agentpier.dev", "nonsense")]);
  assert.deepEqual([...bad.frames[0]], [5]);
  await v.close();
});

test("REMOVE_IDENTITY removes a stored key and fails for an unknown one", async () => {
  const v = await vault();
  const { blob } = v.keyFiles.put(ed.text);
  const remove = (b) =>
    Buffer.concat([Buffer.from([agentMessage.REMOVE_IDENTITY]), wireString(b)]);
  const { frames } = await v.exchange([
    remove(blob),
    remove(blob),
    remove(Buffer.from("x")),
  ]);
  assert.deepEqual(
    frames.map((f) => f[0]),
    [6, 5, 5],
  );
  assert.deepEqual(v.keyFiles.list(), []);
  await v.close();
});

test("ADD_IDENTITY, REMOVE_ALL_IDENTITIES, unknown extensions and unknown blobs fail", async () => {
  const v = await vault();
  v.keyFiles.put(ed.text);
  const { frames } = await v.exchange([
    Buffer.from([17, 0]),
    Buffer.from([19]),
    extension("nope@agentpier.dev"),
    signRequest(blobOf(rsa.text), Buffer.from("d"), 0),
    Buffer.from([27]),
    Buffer.from([13, 0, 0]),
  ]);
  assert.deepEqual(
    frames.map((f) => f[0]),
    [5, 5, 5, 5, 5, 5],
  );
  await v.close();
});

test("RSA honours the SHA-2 flags and signs SHA-1 with flags 0", async () => {
  const v = await vault();
  v.keyFiles.put(rsa.text);
  const blob = blobOf(rsa.text);
  const data = Buffer.from("payload");
  const { frames } = await v.exchange(
    [0, 2, 4].map((flags) => signRequest(blob, data, flags)),
  );
  const names = frames.map((f) => {
    assert.equal(f[0], 14);
    const sig = f.subarray(5);
    return sig.subarray(4, 4 + sig.readUInt32BE(0)).toString();
  });
  assert.deepEqual(names, ["ssh-rsa", "rsa-sha2-256", "rsa-sha2-512"]);
  await v.close();
});

test("a key file whose content does not match its blob yields failure", async () => {
  const v = await vault();
  const { blob } = v.keyFiles.put(ed.text);
  const name = fs.readdirSync(v.keyFiles.root).find((n) => n.endsWith(".key"));
  fs.writeFileSync(path.join(v.keyFiles.root, name), rsa.text);
  const { frames } = await v.exchange([signRequest(blob, Buffer.from("d"), 0)]);
  assert.deepEqual([...frames[0]], [5]);
  assert.equal(fs.existsSync(v.auditFile), false);
  await v.close();
});

test("each signature appends one audit line", async () => {
  const v = await vault();
  const { blob } = v.keyFiles.put(ed.text);
  await v.exchange([
    signRequest(blob, Buffer.from("a"), 0),
    signRequest(blob, Buffer.from("b"), 0),
    signRequest(Buffer.from("unknown"), Buffer.from("c"), 0),
  ]);
  const lines = auditLines(v.auditFile).filter((line) => line.action === "sign");
  assert.equal(lines.length, 2);
  const fingerprint = `SHA256:${createHash("sha256").update(blob).digest("base64").replace(/=+$/, "")}`;
  assert.equal(lines[0].fingerprint, fingerprint);
  assert.equal(lines[0].uid, 501);
  assert.equal(lines[0].instanceId, "inst");
  await v.close();
});

test("an oversized frame closes the connection", async () => {
  const v = await vault();
  const header = Buffer.alloc(4);
  header.writeUInt32BE(256 * 1024 + 1);
  const { frames } = await exchange(v.socket, [], { raw: header });
  assert.deepEqual(frames, []);
  await v.close();
});

test("no message returns private material", async () => {
  const v = await vault();
  v.keyFiles.put(ed.text);
  v.keyFiles.put(rsa.text);
  const secrets = [ed.text, rsa.text].map((t) =>
    Buffer.from(t.split("\n").slice(1, 3).join("\n")),
  );
  await fc.assert(
    fc.asyncProperty(
      fc.array(
        fc.tuple(fc.integer({ min: 1, max: 255 }), fc.uint8Array({ maxLength: 64 })),
        { minLength: 1, maxLength: 6 },
      ),
      async (messages) => {
        const payloads = messages.map(([type, body]) =>
          Buffer.concat([Buffer.from([type]), Buffer.from(body)]),
        );
        const { frames, bytes } = await v.exchange(payloads);
        assert.equal(frames.length, payloads.length);
        for (const secret of secrets) assert.equal(bytes.includes(secret), false);
      },
    ),
    { numRuns: 40 },
  );
  await v.close();
});

const fingerprintOf = (blob) =>
  `SHA256:${createHash("sha256").update(blob).digest("base64").replace(/=+$/, "")}`;
const removeRequest = (blob) =>
  Buffer.concat([Buffer.from([agentMessage.REMOVE_IDENTITY]), wireString(blob)]);

test("generate, import and remove each write one audit record with its action", async () => {
  const v = await vault();
  const { frames } = await v.exchange([
    extension("generate@agentpier.dev"),
    extension("import@agentpier.dev", ed.text),
    extension("import@agentpier.dev", "nonsense"),
  ]);
  const generated = Buffer.from(publicLine(frames[0]).split(" ")[1], "base64");
  const imported = blobOf(ed.text);
  await v.exchange([
    signRequest(imported, Buffer.from("d"), 0),
    removeRequest(imported),
    removeRequest(imported),
  ]);
  const lines = auditLines(v.auditFile);
  assert.deepEqual(
    lines.map(({ action, uid, instanceId, fingerprint }) => ({
      action,
      uid,
      instanceId,
      fingerprint,
    })),
    [
      {
        action: "generate",
        uid: 501,
        instanceId: "inst",
        fingerprint: fingerprintOf(generated),
      },
      {
        action: "import",
        uid: 501,
        instanceId: "inst",
        fingerprint: fingerprintOf(imported),
      },
      {
        action: "sign",
        uid: 501,
        instanceId: "inst",
        fingerprint: fingerprintOf(imported),
      },
      {
        action: "remove",
        uid: 501,
        instanceId: "inst",
        fingerprint: fingerprintOf(imported),
      },
    ],
  );
  await v.close();
});

test("an import text over 32 KiB is refused at once and nothing is stored", async () => {
  const v = await vault();
  // The legacy PEM parser backtracks on this text (64 KiB, about 0.4 s of parsing); the
  // cap refuses it before parsing.
  const junk = `-----BEGIN RSA PRIVATE KEY-----\n${"a:b\n".repeat(16 * 1024)}`;
  const padded = `${ed.text}${" ".repeat(33 * 1024)}`;
  const started = Date.now();
  const { frames } = await v.exchange([
    extension("import@agentpier.dev", junk),
    extension("import@agentpier.dev", padded),
    extension("version@agentpier.dev"),
  ]);
  assert.ok(Date.now() - started < 1000, `took ${Date.now() - started} ms`);
  assert.deepEqual(
    frames.map((frame) => frame[0]),
    [5, 5, 29],
  );
  assert.deepEqual(v.keyFiles.list(), []);
  assert.equal(fs.existsSync(v.auditFile), false);
  await v.close();
});

test("a key beyond the instance's cap is refused, an existing one is still accepted", async () => {
  const v = await vault({ maxKeys: 2 });
  const third = keyPair("third", ["ed25519", "-N", ""]);
  const { frames } = await v.exchange([
    extension("import@agentpier.dev", ed.text),
    extension("import@agentpier.dev", rsa.text),
    extension("import@agentpier.dev", third.text),
    extension("generate@agentpier.dev"),
    extension("import@agentpier.dev", ed.text),
  ]);
  assert.deepEqual(
    frames.map((frame) => frame[0]),
    [29, 29, 5, 5, 29],
  );
  assert.equal(v.keyFiles.list().length, 2);
  assert.ok(v.logged.includes("request failed: VAULT_KEY_LIMIT"));
  await v.close();
});

// Key files written straight into the folder, as the daemon leaves them: putting them
// one by one would fsync each.
function plant(keyFiles, texts) {
  for (const text of texts)
    fs.writeFileSync(path.join(keyFiles.root, nameOf(blobOf(text))), text, {
      mode: 0o600,
    });
}
const listingEntry = (blob) => 4 + blob.length + 4;

test("1000 keys are accepted and listed in one reply the server's client reads; the 1001st is refused", async (t) => {
  const v = await vault();
  t.after(() => v.close());
  plant(
    v.keyFiles,
    Array.from({ length: 999 }, () => ed25519KeyText()),
  );
  const client = v.client();
  const last = ed25519KeyText();
  assert.match(await client.importKey(last), /^ssh-ed25519 /);
  const listed = await client.identities();
  assert.equal(listed.length, 1000);
  assert.ok(listed.some((blob) => blob.equals(blobOf(last))));
  await assert.rejects(client.importKey(ed25519KeyText()), {
    code: "SSH_VAULT_REFUSED",
  });
  await assert.rejects(client.generate(), { code: "SSH_VAULT_REFUSED" });
  // A key the vault holds already is still accepted.
  assert.match(await client.importKey(last), /^ssh-ed25519 /);
  assert.equal((await client.identities()).length, 1000);
  assert.ok(v.logged.includes("request failed: VAULT_KEY_LIMIT"));
});

test("large RSA keys reach the listing size limit before the key count", async (t) => {
  const v = await vault();
  t.after(() => v.close());
  const big = Array.from({ length: 98 }, () => widenedRsaKeyText(rsa.text, 16384));
  let size = 9 + big.reduce((sum, text) => sum + listingEntry(blobOf(text)), 0);
  const small = [];
  const rsaEntry = listingEntry(blobOf(rsa.text));
  while (maxListingBytes - size >= rsaEntry) {
    const text = ed25519KeyText();
    small.push(text);
    size += listingEntry(blobOf(text));
  }
  plant(v.keyFiles, [...big, ...small]);
  const client = v.client();
  await assert.rejects(client.importKey(rsa.text), { code: "SSH_VAULT_REFUSED" });
  assert.ok(v.logged.includes("request failed: VAULT_KEY_LIMIT"));
  assert.match(await client.importKey(ed.text), /^ssh-ed25519 /);
  const listed = await client.identities();
  assert.equal(listed.length, big.length + small.length + 1);
  assert.ok(listed.length < 1000);
});

test("an instance over a limit still lists, signs and removes", async (t) => {
  const v = await vault();
  t.after(() => v.close());
  const texts = Array.from({ length: 1001 }, () => ed25519KeyText());
  plant(v.keyFiles, texts);
  const client = v.client();
  assert.equal((await client.identities()).length, 1001);
  const blob = blobOf(texts[0]);
  const data = Buffer.from("still signs");
  const reply = new WireReader(await client.sign(blob, data));
  assert.equal(reply.text(), "ssh-ed25519");
  assert.equal(ssh2.utils.parseKey(texts[0]).verify(data, reply.string()), true);
  await client.remove(blob);
  assert.equal((await client.identities()).length, 1000);
  await assert.rejects(client.importKey(ed.text), { code: "SSH_VAULT_REFUSED" });
});

test("an RSA key larger than 16384 bits is refused before any signing", async (t) => {
  const v = await vault();
  t.after(() => v.close());
  const huge = widenedRsaKeyText(rsa.text, 16392);
  const started = Date.now();
  const { frames } = await v.exchange([extension("import@agentpier.dev", huge)]);
  assert.equal(frames[0][0], 5);
  assert.ok(Date.now() - started < 1000, `took ${Date.now() - started} ms`);
  assert.ok(v.logged.includes("request failed: VAULT_KEY_TOO_LARGE"), v.logged.join());
  assert.deepEqual(v.keyFiles.list(), []);
  // 16384 bits is still a size the vault takes (its halves do not match here).
  assert.throws(() => v.keyFiles.put(widenedRsaKeyText(rsa.text, 16384)), {
    code: "VAULT_KEY_UNSUPPORTED",
  });
});

test("connections beyond maxConnections are dropped, the daemon stays up and serves later ones", async () => {
  const v = await vault({ limits: { maxConnections: 4, idleTimeoutMs: 60_000 } });
  const held = [];
  const closed = [];
  for (let index = 0; index < 12; index++) {
    const client = net.connect(v.socket);
    client.on("error", () => {});
    client.on("close", () => closed.push(index));
    await new Promise((resolve) => client.once("connect", resolve));
    held.push(client);
  }
  await new Promise((resolve) => setTimeout(resolve, 200));
  assert.equal(closed.length, 8, "every connection beyond the cap was closed");
  assert.equal(v.server.listening, true);
  // A failed accept reaches the server as an error event: logged, not fatal.
  v.server.emit("error", Object.assign(new Error("accept"), { code: "EMFILE" }));
  assert.ok(v.logged.includes("socket error: EMFILE"));
  for (const client of held) client.destroy();
  await new Promise((resolve) => setTimeout(resolve, 100));
  const { frames } = await v.exchange([extension("version@agentpier.dev")]);
  assert.deepEqual([...frames[0]], plainVersion);
  await v.close();
});

test("an idle connection is closed after the idle timeout", async () => {
  const v = await vault({ limits: { maxConnections: 64, idleTimeoutMs: 150 } });
  const client = net.connect(v.socket);
  const started = Date.now();
  await new Promise((resolve) => client.on("close", resolve));
  assert.ok(Date.now() - started >= 100);
  await v.close();
});

test("a client that sends without reading is not read further while its replies wait", async () => {
  const v = await vault();
  v.keyFiles.put(rsa.text);
  const client = net.connect(v.socket);
  client.on("error", () => {});
  await new Promise((resolve) => client.once("connect", resolve));
  client.pause();
  const request = Buffer.from([0, 0, 0, 1, agentMessage.REQUEST_IDENTITIES]);
  // 20,000 listings of one RSA key would be about 6 MB of replies if all were queued.
  client.write(
    Buffer.concat([
      encodeFrame(accessFrame(v.key)),
      ...Array.from({ length: 20_000 }, () => request),
    ]),
  );
  await new Promise((resolve) => setTimeout(resolve, 500));
  const [served] = v.connections;
  assert.equal(served.isPaused(), true, "the daemon stopped reading");
  // At most the socket's high-water mark plus the one reply that crossed it.
  assert.ok(
    served.writableLength < served.writableHighWaterMark + 1024,
    `the daemon buffers ${served.writableLength} bytes of replies`,
  );
  client.destroy();
  await v.close();
});

test("a queue of slow requests on one connection does not hold another connection's request", async (t) => {
  const dir = fs.mkdtempSync(path.join(base, "slow-"));
  const socket = path.join(dir, `s${counter++}.sock`);
  const server = net.createServer();
  // A key operation that blocks like an RSA-16384 signature.
  const slowKeys = {
    list() {
      const until = Date.now() + 40;
      while (Date.now() < until);
      return [];
    },
  };
  const key = ensureAccessKey(dir);
  serveVault({
    server,
    keyFiles: slowKeys,
    auditFile: path.join(dir, "audit.log"),
    accessDigest: accessDigest(key),
  });
  await new Promise((resolve) => server.listen(socket, resolve));
  const order = [];
  const busy = net.connect(socket);
  const other = net.connect(socket);
  t.after(() => {
    busy.destroy();
    other.destroy();
    return new Promise((resolve) => server.close(resolve));
  });
  await Promise.all(
    [busy, other].map(
      (client) => new Promise((resolve) => client.once("connect", resolve)),
    ),
  );
  const queued = 10;
  const listing = Buffer.from([0, 0, 0, 1, agentMessage.REQUEST_IDENTITIES]);
  // The access frame's SUCCESS reply (5 bytes) comes first.
  let received = -5;
  let counted = 0;
  const done = new Promise((resolve) => {
    busy.on("data", (chunk) => {
      // An empty listing is 9 bytes.
      received += chunk.length;
      for (; counted < Math.floor(received / 9); counted++) order.push("busy");
      if (counted === queued) resolve();
    });
  });
  const answered = new Promise((resolve) =>
    other.on("data", () => {
      order.push("other");
      resolve();
    }),
  );
  busy.write(
    Buffer.concat([
      encodeFrame(accessFrame(key)),
      ...Array.from({ length: queued }, () => listing),
    ]),
  );
  // The second request is on its way while the first connection's queue is worked off.
  await new Promise((resolve) => setTimeout(resolve, 5));
  other.write(encodeFrame(extension("version@agentpier.dev")));
  await Promise.all([done, answered]);
  assert.ok(
    order.indexOf("other") < order.length - 1,
    `the version request waited for the whole queue: ${order.join(",")}`,
  );
});

const byRevision = (a, b) => (a.revision < b.revision ? -1 : 1);

test("password-put, -list and -remove round-trip through VaultClient", async (t) => {
  const v = await vault();
  t.after(() => v.close());
  const client = v.client();
  const records = [passwordRecord(), passwordRecord({ port: 22 }), passwordRecord()];
  for (const { password, ...binding } of records)
    await client.putPassword(binding, password);
  // An identical put succeeds again.
  await client.putPassword(bindingOf(records[0]), records[0].password);
  for (const record of records)
    assert.deepEqual(v.passwords.get(accessId, record.revision), record);
  const expected = records
    .map(({ accessId: _id, password: _p, ...rest }) => rest)
    .sort(byRevision);
  assert.deepEqual(await client.listPasswords(accessId), expected);
  assert.deepEqual(await client.listPasswords(randomUUID()), []);
  assert.equal((await client.versionInfo()).passwords, 3);
  await client.removePasswords(accessId, { revision: records[0].revision });
  assert.equal((await client.listPasswords(accessId)).length, 2);
  await client.removePasswords(accessId, { keepRevision: records[1].revision });
  assert.deepEqual(
    (await client.listPasswords(accessId)).map(({ revision }) => revision),
    [records[1].revision],
  );
  await client.removePasswords(accessId);
  assert.deepEqual(await client.listPasswords(accessId), []);
  // Nothing left to remove is still a success.
  await client.removePasswords(accessId);
  assert.equal((await client.versionInfo()).passwords, 0);
});

test("a conflicting or invalid put and a remove naming both revision forms fail", async (t) => {
  const v = await vault();
  t.after(() => v.close());
  const client = v.client();
  const record = passwordRecord();
  await client.putPassword(bindingOf(record), record.password);
  const refused = { code: "SSH_VAULT_REFUSED" };
  // The reply never depends on the stored password: the same binding with another
  // password succeeds and changes nothing.
  await client.putPassword(bindingOf(record), "another password");
  assert.deepEqual(v.passwords.get(accessId, record.revision), record);
  await assert.rejects(
    client.putPassword({ ...bindingOf(record), host: "other.test" }, record.password),
    refused,
  );
  for (const change of [
    { accessId: "x" },
    { port: 0 },
    { port: 70000 },
    { port: -1 },
    { host: "a b" },
    { username: "-x" },
    { hostKey: "ssh-dss AAAA" },
  ])
    await assert.rejects(
      client.putPassword({ ...bindingOf(passwordRecord()), ...change }, marker),
      refused,
    );
  await assert.rejects(client.putPassword(bindingOf(passwordRecord()), ""), refused);
  await assert.rejects(
    client.removePasswords(accessId, {
      revision: record.revision,
      keepRevision: record.revision,
    }),
    refused,
  );
  await assert.rejects(client.listPasswords("x"), refused);
  assert.deepEqual(v.passwords.get(accessId, record.revision), record);
  assert.equal(v.passwords.count(), 1);
  // Invalid UTF-8, a missing field and trailing bytes fail on the wire.
  const raw = (password, ...extra) =>
    Buffer.concat([
      extension("password-put@agentpier.dev", randomUUID(), randomUUID(), "h.test"),
      Buffer.from([0, 0, 0, 22]),
      wireString("deploy"),
      wireString(passwordHostKey),
      wireString(password),
      ...extra,
    ]);
  const { frames } = await v.exchange([
    raw(Buffer.from([0xff])),
    raw(Buffer.from("fine"), Buffer.from([1])),
    extension("password-put@agentpier.dev", randomUUID()),
    extension("password-remove@agentpier.dev", accessId),
    extension("password-list@agentpier.dev"),
  ]);
  assert.deepEqual(
    frames.map((frame) => frame[0]),
    [5, 5, 5, 5, 5],
  );
  assert.equal(v.passwords.count(), 1);
});

test("no reply carries a stored password", async (t) => {
  const v = await vault({ relay: { socket: "/tmp/r.sock", hostKey: relayHostKey } });
  t.after(() => v.close());
  v.keyFiles.put(ed.text);
  const client = v.client();
  const record = passwordRecord();
  await client.putPassword(bindingOf(record), record.password);
  const { frames, bytes } = await v.exchange([
    extension("version@agentpier.dev"),
    extension("password-list@agentpier.dev", accessId),
    Buffer.from([agentMessage.REQUEST_IDENTITIES]),
    extension("password-put@agentpier.dev", accessId, record.revision),
    extension("nope@agentpier.dev", accessId, record.revision),
    extension("password-get@agentpier.dev", accessId, record.revision),
    extension("password-remove@agentpier.dev", accessId, record.revision, ""),
  ]);
  assert.deepEqual(
    frames.map((frame) => frame[0]),
    [29, 29, 12, 5, 5, 5, 6],
  );
  for (const secret of [Buffer.from(marker), Buffer.from("vault-marker")])
    assert.equal(bytes.includes(secret), false);
  assert.ok(!v.logged.join("\n").includes("vault-marker"));
});

test("password-put and password-remove each write one audit line without host or password", async (t) => {
  const v = await vault();
  t.after(() => v.close());
  const client = v.client();
  const record = passwordRecord();
  await client.putPassword(bindingOf(record), record.password);
  // A put of the same binding changes nothing and writes no line, whatever password
  // it carries; a refused put writes one line, so repeated tries stay visible.
  await client.putPassword(bindingOf(record), "a guess");
  await assert.rejects(
    client.putPassword({ ...bindingOf(record), host: "other.test" }, "changed"),
    { code: "SSH_VAULT_REFUSED" },
  );
  await assert.rejects(client.putPassword({ ...bindingOf(record), port: 0 }, "x"), {
    code: "SSH_VAULT_REFUSED",
  });
  // A malformed request is audited without the ids it could not name.
  await v.exchange([extension("password-put@agentpier.dev", "not-an-id")]);
  await client.removePasswords(accessId, { revision: record.revision });
  const common = { action: "password-put", uid: 501, instanceId: "inst" };
  const lines = auditLines(v.auditFile);
  assert.deepEqual(
    lines.map(({ time, ...rest }) => {
      assert.ok(!Number.isNaN(Date.parse(time)));
      return rest;
    }),
    [
      { ...common, accessId, revision: record.revision, outcome: "stored" },
      { ...common, accessId, revision: record.revision, outcome: "refused" },
      { ...common, accessId, revision: record.revision, outcome: "refused" },
      { ...common, outcome: "refused" },
      {
        action: "password-remove",
        uid: 501,
        instanceId: "inst",
        accessId,
        removed: 1,
      },
    ],
  );
  assert.ok(!fs.readFileSync(v.auditFile, "utf8").includes("other.test"));
  const text = fs.readFileSync(v.auditFile, "utf8");
  assert.ok(!text.includes(record.host));
  assert.ok(!text.includes("vault-marker"));
  const logs = v.logged.join("\n");
  assert.ok(!logs.includes(record.host));
  assert.ok(!logs.includes("vault-marker"));
  assert.ok(v.logged.includes("request failed: VAULT_PASSWORD_CONFLICT"));
});

const mailWord = `pw "mail" {5} \\ ü ${randomUUID()}`;

function mailBinding(overrides = {}) {
  return {
    accountId: randomUUID(),
    revision: randomUUID(),
    imap: { host: "imap.example.com", port: 993, security: "tls" },
    smtp: { host: "smtp.example.com", port: 587, security: "starttls" },
    imapUser: "me@example.com",
    smtpUser: "me@example.com",
    ...overrides,
  };
}

test("version answers 10 with the mail socket and the mail record count", async (t) => {
  const v = await vault({ mailRelay: { socket: "/tmp/f.mail.sock" } });
  t.after(() => v.close());
  const client = v.client();
  assert.deepEqual(await versionFields(v.socket), [
    10,
    "",
    "",
    0,
    "",
    0,
    "/tmp/f.mail.sock",
    0,
    1,
  ]);
  await client.putMail(mailBinding(), mailWord);
  assert.deepEqual(await versionFields(v.socket), [
    10,
    "",
    "",
    0,
    "",
    0,
    "/tmp/f.mail.sock",
    1,
    1,
  ]);
  const info = await client.versionInfo();
  assert.equal(info.mailPasswords, 1);
  assert.equal(info.mailSocket, "/tmp/f.mail.sock");
  assert.equal(info.passwords, 0);
});

test("mail-put stores, mail-list names the binding, mail-remove removes", async (t) => {
  const v = await vault({ mailRelay: { socket: "/tmp/f.mail.sock" } });
  t.after(() => v.close());
  const client = v.client();
  const binding = mailBinding();
  const { accountId } = binding;
  await client.putMail(binding, mailWord);
  assert.deepEqual(v.mail.get(accountId, binding.revision), {
    ...binding,
    password: mailWord,
  });
  const { accountId: _id, ...listed } = binding;
  assert.deepEqual(await client.listMail(accountId), [listed]);
  // The same binding succeeds whatever password it carries and changes nothing.
  await client.putMail(binding, "a guess");
  assert.equal(v.mail.get(accountId, binding.revision).password, mailWord);
  const refused = { code: "SSH_VAULT_REFUSED" };
  await assert.rejects(
    client.putMail({ ...binding, imapUser: "other@example.com" }, mailWord),
    refused,
  );
  const second = mailBinding({
    accountId,
    smtp: { ...binding.smtp, port: 465, security: "tls" },
  });
  await client.putMail(second, mailWord);
  assert.deepEqual(
    await client.listMail(accountId),
    [listed, (({ accountId: _a, ...rest }) => rest)(second)].sort(byRevision),
  );
  assert.deepEqual(await client.listMail(randomUUID()), []);
  await client.removeMail(accountId, { keepRevision: second.revision });
  assert.deepEqual(
    (await client.listMail(accountId)).map(({ revision }) => revision),
    [second.revision],
  );
  await client.removeMail(accountId, { revision: second.revision });
  assert.deepEqual(await client.listMail(accountId), []);
  // Nothing left to remove is still a success.
  await client.removeMail(accountId);
  assert.equal((await client.versionInfo()).mailPasswords, 0);
  const common = { action: "mail-put", uid: 501, instanceId: "inst" };
  const removal = { action: "mail-remove", uid: 501, instanceId: "inst", accountId };
  assert.deepEqual(
    auditLines(v.auditFile).map(({ time: _time, ...rest }) => rest),
    [
      { ...common, accountId, revision: binding.revision, outcome: "stored" },
      { ...common, accountId, revision: binding.revision, outcome: "refused" },
      { ...common, accountId, revision: second.revision, outcome: "stored" },
      { ...removal, removed: 1 },
      { ...removal, removed: 1 },
    ],
  );
  const audit = fs.readFileSync(v.auditFile, "utf8");
  assert.match(audit, /"action":"mail-put".*"outcome":"stored"/);
  assert.match(audit, /"action":"mail-put".*"outcome":"refused"/);
  assert.match(audit, /"action":"mail-remove"/);
  assert.ok(!audit.includes(mailWord));
  assert.doesNotMatch(audit, /example\.com/);
  assert.ok(!v.logged.join("\n").includes(mailWord));
});

test("an invalid or malformed mail request fails and stores nothing", async (t) => {
  const v = await vault();
  t.after(() => v.close());
  const client = v.client();
  const refused = { code: "SSH_VAULT_REFUSED" };
  for (const change of [
    { accountId: "x" },
    { imap: { host: "imap.example.com", port: 0, security: "tls" } },
    { smtp: { host: "smtp.example.com", port: 70000, security: "tls" } },
    { smtp: { host: "smtp.example.com", port: 587, security: "plain" } },
    { imap: { host: "a b", port: 993, security: "tls" } },
    { imapUser: "" },
  ])
    await assert.rejects(client.putMail(mailBinding(change), mailWord), refused);
  for (const word of ["", "a\nb", "x".repeat(1025)])
    await assert.rejects(client.putMail(mailBinding(), word), refused);
  const binding = mailBinding();
  await client.putMail(binding, mailWord);
  await assert.rejects(
    client.removeMail(binding.accountId, {
      revision: binding.revision,
      keepRevision: binding.revision,
    }),
    refused,
  );
  await assert.rejects(client.listMail("x"), refused);
  // A missing field, trailing bytes and invalid UTF-8 fail on the wire.
  const port = (value) => {
    const buffer = Buffer.alloc(4);
    buffer.writeUInt32BE(value);
    return buffer;
  };
  const raw = (word, ...extra) =>
    Buffer.concat([
      extension("mail-put@agentpier.dev", randomUUID(), randomUUID(), "imap.test"),
      port(993),
      wireString("tls"),
      wireString("me"),
      wireString("smtp.test"),
      port(465),
      wireString("tls"),
      wireString("me"),
      wireString(word),
      ...extra,
    ]);
  const { frames, bytes } = await v.exchange([
    raw(Buffer.from("fine")),
    raw(Buffer.from([0xff])),
    raw(Buffer.from("fine"), Buffer.from([1])),
    extension("mail-put@agentpier.dev", randomUUID()),
    extension("mail-remove@agentpier.dev", binding.accountId),
    extension("mail-list@agentpier.dev"),
    extension("mail-get@agentpier.dev", binding.accountId, binding.revision),
    extension("mail-list@agentpier.dev", binding.accountId),
  ]);
  assert.deepEqual(
    frames.map((frame) => frame[0]),
    [6, 5, 5, 5, 5, 5, 5, 29],
  );
  assert.equal(bytes.includes(Buffer.from(mailWord)), false);
  assert.equal(v.mail.count(), 2);
  assert.deepEqual(v.mail.get(binding.accountId, binding.revision), {
    ...binding,
    password: mailWord,
  });
});

test("without a mail store every mail request fails", async (t) => {
  const v = await vault({ withMail: false });
  t.after(() => v.close());
  const client = v.client();
  const refused = { code: "SSH_VAULT_REFUSED" };
  const binding = mailBinding();
  await assert.rejects(client.putMail(binding, mailWord), refused);
  await assert.rejects(client.listMail(binding.accountId), refused);
  await assert.rejects(client.removeMail(binding.accountId), refused);
  assert.deepEqual(await versionFields(v.socket), [10, "", "", 0, "", 0, "", 0, 1]);
  const info = await client.versionInfo();
  assert.equal(info.mailSocket, null);
  assert.equal(info.mailPasswords, 0);
  assert.equal(fs.existsSync(v.auditFile), false);
});

// The one reply of a refused connection: EXTENSION_FAILURE and the text access-denied.
const deniedFrame = [28, ...wireString("access-denied")];
const newKey = () => randomBytes(32).toString("base64url");

test("protocol 10: the version is answered without the key and says the digest is known", async (t) => {
  const v = await vault();
  t.after(() => v.close());
  const { frames } = await exchange(v.socket, [extension("version@agentpier.dev")]);
  assert.deepEqual([...frames[0]], plainVersion);
  const info = await new VaultClient({ socket: v.socket }).versionInfo();
  assert.equal(info.version, 10);
  assert.equal(info.digestKnown, true);
});

test("a request without the access frame, or with a wrong key, is refused and the connection closed", async (t) => {
  const v = await vault();
  t.after(() => v.close());
  const { blob } = v.keyFiles.put(ed.text);
  const requests = [
    Buffer.from([agentMessage.REQUEST_IDENTITIES]),
    signRequest(blob, Buffer.from("d"), 0),
    removeRequest(blob),
    extension("generate@agentpier.dev"),
    extension("import@agentpier.dev", rsa.text),
    extension("password-list@agentpier.dev", accessId),
    extension("password-put@agentpier.dev", "x"),
    extension("mail-list@agentpier.dev", accessId),
    Buffer.from([agentMessage.ADD_IDENTITY, 0]),
  ];
  const wrong = newKey();
  for (const request of requests)
    for (const opening of [
      [],
      [accessFrame(wrong)],
      [extension("access@agentpier.dev")],
    ]) {
      // A request after the refusal is never answered: the connection has ended.
      const { frames, bytes } = await exchange(v.socket, [
        ...opening,
        request,
        Buffer.from([agentMessage.REQUEST_IDENTITIES]),
      ]);
      assert.deepEqual(
        frames.map((frame) => [...frame]),
        [deniedFrame],
      );
      assert.equal(bytes.includes(Buffer.from(wrong)), false);
    }
  // A version first does not open the connection either.
  const { frames } = await exchange(v.socket, [
    extension("version@agentpier.dev"),
    Buffer.from([agentMessage.REQUEST_IDENTITIES]),
  ]);
  assert.deepEqual(
    frames.map((frame) => frame[0]),
    [29, 28],
  );
  assert.deepEqual(v.keyFiles.list().length, 1);
  // Refusals are audited (at most one line a minute), never with what was sent.
  const lines = auditLines(v.auditFile);
  assert.deepEqual(
    lines.map(({ action, kind, count }) => ({ action, kind, count })),
    [{ action: "access-denied", kind: "agent", count: 1 }],
  );
  const audit = fs.readFileSync(v.auditFile, "utf8");
  assert.equal(audit.includes(wrong), false);
  assert.equal(audit.includes(v.key), false);
  assert.equal(audit.includes(accessDigest(v.key)), false);
  assert.equal(v.logged.join("\n").includes(wrong), false);
});

test("the right key opens one connection, not the next one", async (t) => {
  const v = await vault();
  t.after(() => v.close());
  v.keyFiles.put(ed.text);
  const a = await exchange(v.socket, [
    accessFrame(v.key),
    Buffer.from([agentMessage.REQUEST_IDENTITIES]),
    Buffer.from([agentMessage.REQUEST_IDENTITIES]),
  ]);
  assert.deepEqual(
    a.frames.map((frame) => frame[0]),
    [6, 12, 12],
  );
  const b = await exchange(v.socket, [Buffer.from([agentMessage.REQUEST_IDENTITIES])]);
  assert.deepEqual(
    b.frames.map((frame) => [...frame]),
    [deniedFrame],
  );
});

// The upper bound is the test's timeout, not a wall-clock assertion that a busy host
// could miss.
test(
  "a connection that sends no key within the deadline is closed without an audit line",
  { timeout: 10_000 },
  async (t) => {
    const v = await vault({ firstFrameMs: 100 });
    t.after(() => v.close());
    for (const opening of [[], [extension("version@agentpier.dev")]]) {
      const client = net.connect(v.socket);
      client.on("error", () => {});
      // Reads the version reply, so the close is seen.
      client.resume();
      const started = Date.now();
      client.on("connect", () => {
        for (const payload of opening) client.write(encodeFrame(payload));
      });
      await new Promise((resolve) => client.on("close", resolve));
      const took = Date.now() - started;
      assert.ok(took >= 90, `closed after ${took} ms`);
    }
    assert.equal(fs.existsSync(v.auditFile), false);
    // A keyed connection outlives the deadline.
    const client = v.client();
    await new Promise((resolve) => setTimeout(resolve, 150));
    assert.deepEqual(await client.identities(), []);
  },
);

test("an instance without a digest says so and refuses every request, the right key too", async (t) => {
  const v = await vault({ withDigest: false });
  t.after(() => v.close());
  const info = await new VaultClient({ socket: v.socket }).versionInfo();
  assert.equal(info.version, 10);
  assert.equal(info.digestKnown, false);
  for (const opening of [[], [accessFrame(v.key)]]) {
    const { frames } = await exchange(v.socket, [
      ...opening,
      Buffer.from([agentMessage.REQUEST_IDENTITIES]),
    ]);
    assert.deepEqual(
      frames.map((frame) => [...frame]),
      [deniedFrame],
    );
  }
  await assert.rejects(v.client().identities(), { code: "SSH_VAULT_ACCESS_DENIED" });
});

test("a second access frame with a wrong key after acceptance ends the connection", async (t) => {
  const v = await vault();
  t.after(() => v.close());
  const { frames } = await exchange(v.socket, [
    accessFrame(v.key),
    Buffer.from([agentMessage.REQUEST_IDENTITIES]),
    accessFrame(newKey()),
    Buffer.from([agentMessage.REQUEST_IDENTITIES]),
  ]);
  assert.deepEqual(
    frames.map((frame) => [...frame]),
    [[6], [12, 0, 0, 0, 0], deniedFrame],
  );
});

test("an access frame with bytes after the key or a key outside the alphabet is refused", async (t) => {
  const v = await vault();
  t.after(() => v.close());
  for (const opening of [
    extension("access@agentpier.dev", v.key, "x"),
    Buffer.concat([accessFrame(v.key), Buffer.from([0])]),
    accessFrame("!".repeat(43)),
    accessFrame(`${v.key.slice(0, 42)}=`),
    accessFrame(v.key.slice(0, 42)),
  ]) {
    const { frames } = await exchange(v.socket, [
      opening,
      Buffer.from([agentMessage.REQUEST_IDENTITIES]),
    ]);
    assert.deepEqual(
      frames.map((frame) => [...frame]),
      [deniedFrame],
    );
  }
});

test("an access frame split across two chunks is accepted", async (t) => {
  const v = await vault();
  t.after(() => v.close());
  const bytes = Buffer.concat([
    encodeFrame(accessFrame(v.key)),
    encodeFrame(Buffer.from([agentMessage.REQUEST_IDENTITIES])),
  ]);
  const client = net.connect(v.socket);
  client.on("error", () => {});
  const frames = [];
  const reader = new AgentFrameReader({ maxMessage: 1 << 20 });
  const done = new Promise((resolve) =>
    client.on("data", (chunk) => {
      frames.push(...reader.push(chunk));
      if (frames.length === 2) resolve();
    }),
  );
  await new Promise((resolve) => client.once("connect", resolve));
  client.write(bytes.subarray(0, 20));
  await new Promise((resolve) => setTimeout(resolve, 50));
  client.write(bytes.subarray(20));
  await done;
  client.destroy();
  assert.deepEqual(
    frames.map((frame) => frame[0]),
    [6, 12],
  );
});
