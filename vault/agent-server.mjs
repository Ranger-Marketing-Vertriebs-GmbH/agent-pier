// SSH agent protocol server of one vault instance: lists, signs, removes, generates and
// imports keys held by KeyFiles. No reply ever carries private-key material.
import { execFile } from "node:child_process";
import { createHash } from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { promisify } from "node:util";
import { signUserauth } from "../server/features/ssh/ssh-agent-keys.js";
import {
  AgentFrameReader,
  agentMessage,
  agentReply,
  WireReader,
  wireString,
} from "../server/features/ssh/ssh-agent-protocol.js";
import { appendAudit } from "./audit.mjs";

const run = promisify(execFile);
const strictUtf8 = new TextDecoder("utf-8", { fatal: true });
const sshKeygen = "/usr/bin/ssh-keygen";
const maxMessage = 256 * 1024;
// The largest realistic key text (RSA-16384, OpenSSH format) is about 13 KiB. A larger
// text is refused before any parsing, which also bounds the time one import can take.
export const maxImportBytes = 32 * 1024;
export const defaultLimits = { maxConnections: 64, idleTimeoutMs: 60_000 };

function fingerprintOf(blob) {
  const digest = createHash("sha256").update(blob).digest("base64").replace(/=+$/, "");
  return `SHA256:${digest}`;
}

function extensionText(text) {
  return agentReply.extensionResponse(wireString(text));
}

async function generate(keyFiles) {
  keyFiles.assertRoom();
  const temp = fs.mkdtempSync(path.join(keyFiles.root, ".gen-"));
  try {
    fs.chmodSync(temp, 0o700);
    const file = path.join(temp, "key");
    await run(sshKeygen, ["-q", "-t", "ed25519", "-N", "", "-f", file]);
    return keyFiles.put(fs.readFileSync(file, "utf8"));
  } finally {
    fs.rmSync(temp, { recursive: true, force: true });
  }
}

export function serveVault({
  server,
  keyFiles,
  auditFile,
  uid,
  instanceId,
  log = () => {},
  limits = defaultLimits,
}) {
  const audit = (action, blob) =>
    appendAudit(auditFile, { action, uid, instanceId, fingerprint: fingerprintOf(blob) });

  function stored({ blob, publicKey }, action) {
    audit(action, blob);
    return extensionText(publicKey);
  }

  function sign(reader) {
    const keyBlob = reader.string();
    const data = reader.string();
    const flags = reader.u32();
    if (keyBlob === undefined || data === undefined || flags === undefined)
      return agentReply.failure();
    const keyText = keyFiles.read(Buffer.from(keyBlob));
    if (keyText === null) return agentReply.failure();
    const signature = signUserauth(keyText, data, flags, {
      allowSha1: true,
      keyBlob: Buffer.from(keyBlob),
    });
    audit("sign", keyBlob);
    return agentReply.signature(signature);
  }

  async function extension(reader) {
    const name = reader.text();
    if (name === "version@agentpier.dev") {
      const version = Buffer.alloc(4);
      version.writeUInt32BE(1);
      return agentReply.extensionResponse(version);
    }
    if (name === "generate@agentpier.dev")
      return stored(await generate(keyFiles), "generate");
    if (name === "import@agentpier.dev") {
      const bytes = reader.string();
      if (bytes === undefined || bytes.length > maxImportBytes)
        return agentReply.failure();
      let text;
      try {
        text = strictUtf8.decode(bytes);
      } catch {
        return agentReply.failure();
      }
      return stored(keyFiles.put(text), "import");
    }
    return agentReply.failure();
  }

  async function handle(message) {
    const reader = new WireReader(message, 1);
    switch (message[0]) {
      case agentMessage.REQUEST_IDENTITIES:
        return agentReply.identities(
          keyFiles.list().map(({ blob }) => ({ keyBlob: blob, comment: "" })),
        );
      case agentMessage.SIGN_REQUEST:
        return sign(reader);
      case agentMessage.REMOVE_IDENTITY: {
        const blob = reader.string();
        if (blob === undefined || !keyFiles.remove(Buffer.from(blob)))
          return agentReply.failure();
        audit("remove", blob);
        return agentReply.success();
      }
      case agentMessage.EXTENSION:
        return extension(reader);
      default:
        return agentReply.failure();
    }
  }

  async function answer(message) {
    try {
      return await handle(message);
    } catch (error) {
      log(`request failed: ${error?.code ?? "unknown"}`);
      return agentReply.failure();
    }
  }

  // A failed accept (for example out of descriptors) must not end the daemon, which
  // serves every enrolled instance.
  server.on("error", (error) => log(`socket error: ${error?.code ?? "unknown"}`));
  server.maxConnections = limits.maxConnections;
  server.on("connection", (socket) => {
    const frames = new AgentFrameReader({ maxMessage });
    const pending = [];
    let busy = false;
    socket.setTimeout(limits.idleTimeoutMs, () => socket.destroy());
    socket.on("error", () => socket.destroy());
    const drained = () =>
      new Promise((resolve) => {
        const done = () => {
          socket.off("drain", done);
          socket.off("close", done);
          resolve();
        };
        socket.on("drain", done);
        socket.on("close", done);
      });
    // One request at a time, in order: nothing more is read while a request is in flight
    // or while its reply has not left, so a client that sends without reading holds at
    // most one read chunk and one reply in the daemon. Between two requests the daemon
    // returns to the event loop, so one connection's queue of slow requests (an
    // RSA-16384 signature takes a while) does not hold the other connections.
    async function work() {
      busy = true;
      socket.pause();
      while (pending.length > 0 && !socket.destroyed) {
        const reply = await answer(pending.shift());
        if (socket.destroyed) break;
        if (!socket.write(reply)) await drained();
        if (pending.length > 0) await new Promise(setImmediate);
      }
      busy = false;
      if (!socket.destroyed) socket.resume();
    }
    socket.on("data", (chunk) => {
      try {
        pending.push(...frames.push(chunk));
      } catch {
        socket.destroy();
        return;
      }
      if (!busy && pending.length > 0) work();
    });
  });
}
