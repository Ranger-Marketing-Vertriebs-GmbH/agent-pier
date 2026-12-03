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
const sshKeygen = "/usr/bin/ssh-keygen";
const maxMessage = 256 * 1024;

function fingerprintOf(blob) {
  const digest = createHash("sha256").update(blob).digest("base64").replace(/=+$/, "");
  return `SHA256:${digest}`;
}

function extensionText(text) {
  return agentReply.extensionResponse(wireString(text));
}

async function generate(keyFiles) {
  const temp = fs.mkdtempSync(path.join(keyFiles.root, ".gen-"));
  try {
    fs.chmodSync(temp, 0o700);
    const file = path.join(temp, "key");
    await run(sshKeygen, ["-q", "-t", "ed25519", "-N", "", "-f", file]);
    return keyFiles.put(fs.readFileSync(file, "utf8")).publicKey;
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
}) {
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
    appendAudit(auditFile, { uid, instanceId, fingerprint: fingerprintOf(keyBlob) });
    return agentReply.signature(signature);
  }

  async function extension(reader) {
    const name = reader.text();
    if (name === "version@agentpier.dev") {
      const version = Buffer.alloc(4);
      version.writeUInt32BE(1);
      return agentReply.extensionResponse(version);
    }
    if (name === "generate@agentpier.dev") return extensionText(await generate(keyFiles));
    if (name === "import@agentpier.dev") {
      const text = reader.text();
      if (text === undefined) return agentReply.failure();
      return extensionText(keyFiles.put(text).publicKey);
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
        if (blob === undefined) return agentReply.failure();
        return keyFiles.remove(Buffer.from(blob))
          ? agentReply.success()
          : agentReply.failure();
      }
      case agentMessage.EXTENSION:
        return extension(reader);
      default:
        return agentReply.failure();
    }
  }

  server.on("connection", (socket) => {
    const frames = new AgentFrameReader({ maxMessage });
    let queue = Promise.resolve();
    socket.on("error", () => socket.destroy());
    socket.on("data", (chunk) => {
      let messages;
      try {
        messages = frames.push(chunk);
      } catch {
        socket.destroy();
        return;
      }
      for (const message of messages) {
        // Replies keep the order of the requests even when one of them is asynchronous.
        queue = queue.then(async () => {
          let reply;
          try {
            reply = await handle(message);
          } catch (error) {
            log(`request failed: ${error?.code ?? "unknown"}`);
            reply = agentReply.failure();
          }
          if (!socket.destroyed) socket.write(reply);
        });
      }
    });
  });
}
