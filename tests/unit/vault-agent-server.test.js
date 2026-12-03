import assert from "node:assert/strict";
import { execFile, execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import fs from "node:fs";
import net from "node:net";
import path from "node:path";
import test from "node:test";
import { promisify } from "node:util";
import fc from "fast-check";
import ssh2 from "ssh2";
import { serveVault } from "../../vault/agent-server.mjs";
import { KeyFiles, maxListingBytes, nameOf } from "../../vault/key-files.mjs";
import {
  agentMessage,
  encodeFrame,
  WireReader,
  wireString,
} from "../../server/features/ssh/ssh-agent-protocol.js";
import { VaultClient } from "../../server/features/ssh/vault-client.js";
import { ed25519KeyText, widenedRsaKeyText } from "../helpers/openssh-key-text.js";
import { exchange, extension } from "../helpers/vault-agent-client.js";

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

async function vault({ limits, maxKeys } = {}) {
  const dir = fs.mkdtempSync(path.join(base, "v-"));
  const keyFiles = new KeyFiles({ root: path.join(dir, "keys"), maxKeys });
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
  });
  await new Promise((resolve) => server.listen(socket, resolve));
  return {
    keyFiles,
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

function publicLine(frame) {
  assert.equal(frame[0], 29);
  const len = frame.readUInt32BE(1);
  return frame.subarray(5, 5 + len).toString("utf8");
}

test("version extension answers uint32 1", async () => {
  const v = await vault();
  const { frames } = await exchange(v.socket, [extension("version@agentpier.dev")]);
  assert.deepEqual([...frames[0]], [29, 0, 0, 0, 1]);
  await v.close();
});

test("ssh-add -L lists a generated key and ssh-keygen verifies its signature", async () => {
  const v = await vault();
  const { frames } = await exchange(v.socket, [extension("generate@agentpier.dev")]);
  const line = publicLine(frames[0]);
  assert.match(line, /^ssh-ed25519 [A-Za-z0-9+/]+$/);
  assert.deepEqual(
    fs.readdirSync(v.keyFiles.root).filter((n) => n.startsWith(".")),
    [],
  );
  const env = { ...process.env, SSH_AUTH_SOCK: v.socket };
  const listed = await run("/usr/bin/ssh-add", ["-L"], { env });
  assert.equal(listed.stdout.trim().split(" ").slice(0, 2).join(" "), line);
  const pub = path.join(base, "gen.pub");
  const data = path.join(base, "gen.txt");
  fs.writeFileSync(pub, `${line}\n`);
  fs.writeFileSync(data, "hello vault");
  await run("/usr/bin/ssh-keygen", ["-Y", "sign", "-n", "t", "-f", pub, data], { env });
  const allowed = path.join(base, "allowed");
  fs.writeFileSync(allowed, `me ${line}\n`);
  const verify = run("/usr/bin/ssh-keygen", [
    "-Y",
    "verify",
    "-f",
    allowed,
    "-I",
    "me",
    "-n",
    "t",
    "-s",
    `${data}.sig`,
  ]);
  verify.child.stdin.end("hello vault");
  await verify;
  await v.close();
});

test("import returns the public key and never the private key", async () => {
  const v = await vault();
  const { frames, bytes } = await exchange(v.socket, [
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
  const bad = await exchange(v.socket, [extension("import@agentpier.dev", "nonsense")]);
  assert.deepEqual([...bad.frames[0]], [5]);
  await v.close();
});

test("REMOVE_IDENTITY removes a stored key and fails for an unknown one", async () => {
  const v = await vault();
  const { blob } = v.keyFiles.put(ed.text);
  const remove = (b) =>
    Buffer.concat([Buffer.from([agentMessage.REMOVE_IDENTITY]), wireString(b)]);
  const { frames } = await exchange(v.socket, [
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
  const { frames } = await exchange(v.socket, [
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
  const { frames } = await exchange(
    v.socket,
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
  const { frames } = await exchange(v.socket, [signRequest(blob, Buffer.from("d"), 0)]);
  assert.deepEqual([...frames[0]], [5]);
  assert.equal(fs.existsSync(v.auditFile), false);
  await v.close();
});

test("each signature appends one audit line", async () => {
  const v = await vault();
  const { blob } = v.keyFiles.put(ed.text);
  await exchange(v.socket, [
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
        const { frames, bytes } = await exchange(v.socket, payloads);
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
  const { frames } = await exchange(v.socket, [
    extension("generate@agentpier.dev"),
    extension("import@agentpier.dev", ed.text),
    extension("import@agentpier.dev", "nonsense"),
  ]);
  const generated = Buffer.from(publicLine(frames[0]).split(" ")[1], "base64");
  const imported = blobOf(ed.text);
  await exchange(v.socket, [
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
  const { frames } = await exchange(v.socket, [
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
  const { frames } = await exchange(v.socket, [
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
  const client = new VaultClient({ socket: v.socket });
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
  const client = new VaultClient({ socket: v.socket });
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
  const client = new VaultClient({ socket: v.socket });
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
  const { frames } = await exchange(v.socket, [extension("import@agentpier.dev", huge)]);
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
  const { frames } = await exchange(v.socket, [extension("version@agentpier.dev")]);
  assert.deepEqual([...frames[0]], [29, 0, 0, 0, 1]);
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
  client.write(Buffer.concat(Array.from({ length: 20_000 }, () => request)));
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
  serveVault({ server, keyFiles: slowKeys, auditFile: path.join(dir, "audit.log") });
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
  let received = 0;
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
  busy.write(Buffer.concat(Array.from({ length: queued }, () => listing)));
  // The second request is on its way while the first connection's queue is worked off.
  await new Promise((resolve) => setTimeout(resolve, 5));
  other.write(encodeFrame(extension("version@agentpier.dev")));
  await Promise.all([done, answered]);
  assert.ok(
    order.indexOf("other") < order.length - 1,
    `the version request waited for the whole queue: ${order.join(",")}`,
  );
});
