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
import { KeyFiles } from "../../vault/key-files.mjs";
import {
  AgentFrameReader,
  agentMessage,
  encodeFrame,
  wireString,
} from "../../server/features/ssh/ssh-agent-protocol.js";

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

async function vault() {
  const dir = fs.mkdtempSync(path.join(base, "v-"));
  const keyFiles = new KeyFiles({ root: path.join(dir, "keys") });
  const auditFile = path.join(dir, "audit.log");
  const socket = path.join(dir, `s${counter++}.sock`);
  const server = net.createServer();
  serveVault({ server, keyFiles, auditFile, uid: 501, instanceId: "inst" });
  await new Promise((resolve) => server.listen(socket, resolve));
  return {
    keyFiles,
    auditFile,
    socket,
    close: () => new Promise((resolve) => server.close(resolve)),
  };
}

// Sends frames on one connection and collects every reply frame until it ends.
function exchange(socket, payloads, { raw } = {}) {
  return new Promise((resolve, reject) => {
    const client = net.connect(socket);
    const reader = new AgentFrameReader({ maxMessage: 1 << 24 });
    const frames = [];
    const chunks = [];
    let sent = 0;
    client.on("error", reject);
    client.on("data", (chunk) => {
      chunks.push(chunk);
      frames.push(...reader.push(chunk));
      if (!raw && frames.length === payloads.length) client.end();
    });
    client.on("close", () => resolve({ frames, bytes: Buffer.concat(chunks) }));
    client.on("connect", () => {
      if (raw) client.write(raw);
      else for (const payload of payloads) client.write(encodeFrame(payload)) && sent++;
    });
  });
}

const extension = (name, ...args) =>
  Buffer.concat([
    Buffer.from([agentMessage.EXTENSION]),
    wireString(name),
    ...args.map(wireString),
  ]);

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
  const lines = fs.readFileSync(v.auditFile, "utf8").trim().split("\n").map(JSON.parse);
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
