// Client of the vault daemon's SSH agent socket: one connection per call, one request,
// one reply. Errors name what failed and never carry the request or reply payload.
import net from "node:net";
import {
  AgentFrameReader,
  agentMessage,
  encodeFrame,
  WireReader,
  wireString,
} from "./ssh-agent-protocol.js";
import { codedError } from "./ssh-agent-shared.js";

const maxReply = 256 * 1024;

const unreachable = () =>
  codedError("SSH_VAULT_UNREACHABLE", "The SSH key vault is not reachable");
const refused = () => codedError("SSH_VAULT_REFUSED", "The SSH key vault refused");

function u32(value) {
  const buffer = Buffer.alloc(4);
  buffer.writeUInt32BE(value);
  return buffer;
}

export class VaultClient {
  constructor({ socket, timeoutMs = 5000 }) {
    this.socket = socket;
    this.timeoutMs = timeoutMs;
  }

  // Sends one request payload and resolves with the first reply frame.
  #call(payload) {
    return new Promise((resolve, reject) => {
      const client = net.connect(this.socket);
      const reader = new AgentFrameReader({ maxMessage: maxReply });
      let settled = false;
      const finish = (error, frame) => {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        if (error) client.destroy();
        else client.end();
        if (error) reject(error);
        else resolve(frame);
      };
      const timer = setTimeout(() => finish(unreachable()), this.timeoutMs);
      client.on("error", () => finish(unreachable()));
      client.on("close", () => finish(unreachable()));
      client.on("connect", () => client.write(encodeFrame(payload)));
      client.on("data", (chunk) => {
        let frames;
        try {
          frames = reader.push(chunk);
        } catch {
          finish(refused());
          return;
        }
        if (frames.length > 0) finish(null, frames[0]);
      });
    });
  }

  // The reply must start with `type`; the agent FAILURE byte and anything else refuse.
  async #expect(payload, type) {
    const reply = await this.#call(payload);
    if (reply[0] !== type) throw refused();
    return new WireReader(reply, 1);
  }

  async #extensionText(name, ...args) {
    const reader = await this.#expect(
      Buffer.concat([
        Buffer.from([agentMessage.EXTENSION]),
        wireString(name),
        ...args.map(wireString),
      ]),
      agentMessage.EXTENSION_RESPONSE,
    );
    const text = reader.text();
    if (text === undefined) throw refused();
    return text;
  }

  /** The public key blobs the vault holds. */
  async identities() {
    const reader = await this.#expect(
      Buffer.from([agentMessage.REQUEST_IDENTITIES]),
      agentMessage.IDENTITIES_ANSWER,
    );
    const count = reader.u32();
    if (count === undefined || count > maxReply) throw refused();
    const blobs = [];
    for (let index = 0; index < count; index += 1) {
      const blob = reader.string();
      if (blob === undefined || reader.string() === undefined) throw refused();
      blobs.push(Buffer.from(blob));
    }
    return blobs;
  }

  /** The agent signature blob (string algorithm, string signature). */
  async sign(blob, data, flags = 0) {
    const reader = await this.#expect(
      Buffer.concat([
        Buffer.from([agentMessage.SIGN_REQUEST]),
        wireString(blob),
        wireString(data),
        u32(flags),
      ]),
      agentMessage.SIGN_RESPONSE,
    );
    const signature = reader.string();
    if (signature === undefined) throw refused();
    return Buffer.from(signature);
  }

  async remove(blob) {
    await this.#expect(
      Buffer.concat([Buffer.from([agentMessage.REMOVE_IDENTITY]), wireString(blob)]),
      agentMessage.SUCCESS,
    );
  }

  /** Generates an Ed25519 key in the vault; resolves with its public key line. */
  generate() {
    return this.#extensionText("generate@agentpier.dev");
  }

  /** Imports an unencrypted private key; resolves with its public key line. */
  importKey(text) {
    return this.#extensionText("import@agentpier.dev", text);
  }

  async version() {
    const reader = await this.#expect(
      Buffer.concat([
        Buffer.from([agentMessage.EXTENSION]),
        wireString("version@agentpier.dev"),
      ]),
      agentMessage.EXTENSION_RESPONSE,
    );
    const version = reader.u32();
    if (version === undefined) throw refused();
    return version;
  }
}
