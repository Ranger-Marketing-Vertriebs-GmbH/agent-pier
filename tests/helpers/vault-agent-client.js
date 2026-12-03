import net from "node:net";
import {
  AgentFrameReader,
  agentMessage,
  encodeFrame,
  wireString,
} from "../../server/features/ssh/ssh-agent-protocol.js";

// Sends frames on one connection and collects every reply frame until it ends.
export function exchange(socket, payloads, { raw } = {}) {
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

export const extension = (name, ...args) =>
  Buffer.concat([
    Buffer.from([agentMessage.EXTENSION]),
    wireString(name),
    ...args.map(wireString),
  ]);
