// The three token stores of an installation (Plane connections, Telegram channels,
// text-to-speech keys) on a temporary data folder, seeded in file mode with one Plane
// connection, one channel and both speech keys. `use(backend)` gives every store the
// token backend, as the next start after an enrollment does.
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { randomUUID } from "node:crypto";
import { ChannelStore } from "../../server/features/assistant-channels/channel-store.js";
import { SpeechConnections } from "../../server/features/speech/speech-connections.js";
import { TicketStore } from "../../server/features/tickets/ticket-store.js";

export const PLANE_KEY = `plane_api_${randomUUID()}`;
export const BOT_TOKEN = `123456:${"Q".repeat(35)}`;
export const OPENAI_KEY = `sk-made-up-${randomUUID()}`;
export const ELEVEN_KEY = `el-made-up-${randomUUID()}`;
export const SECRETS = [PLANE_KEY, BOT_TOKEN, OPENAI_KEY, ELEVEN_KEY];

export const PLANE_ORIGIN = "https://plane.example.test";

/** A fresh data folder; removed after the test. */
export function dataFolder(t, prefix = "ap-vtm-") {
  const dataDir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), prefix)));
  t.after(() => fs.rmSync(dataDir, { recursive: true, force: true }));
  return dataDir;
}

/** Writes the seeded tokens in file mode and closes the databases. */
export function seedFileMode(dataDir, { planeKey = PLANE_KEY } = {}) {
  const tickets = new TicketStore({ dataDir });
  const plane = tickets.createConnection({
    name: "Plane",
    baseUrl: `${PLANE_ORIGIN}/`,
    workspaceSlug: "acme",
    token: planeKey,
  });
  const channels = new ChannelStore({ dataDir });
  const channel = channels.create({
    assistantId: "assistant-one",
    conversationId: "conversation-one",
    botId: 123456,
    username: "fixture_bot",
    token: BOT_TOKEN,
  });
  channels.close();
  const speech = new SpeechConnections({ dataDir });
  speech.voice.save({
    revision: 0,
    openaiApiKey: OPENAI_KEY,
    elevenlabsApiKey: ELEVEN_KEY,
  });
  speech.close();
  return { planeId: plane.id, channelId: channel.id };
}

/** The three stores opened on `dataDir`; closed after the test. */
export function openStores(t, dataDir, tokens) {
  const options = tokens ? { tokens } : {};
  const tickets = new TicketStore({ dataDir, ...options });
  const channels = new ChannelStore({ dataDir, ...options });
  const speech = new SpeechConnections({ dataDir, ...options });
  t.after(() => {
    channels.close();
    speech.close();
  });
  return {
    tickets,
    channels,
    speech,
    adapters: () => [
      tickets.tokenStore(),
      channels.tokenStore(),
      speech.voice.tokenStore(),
    ],
    use(backend) {
      tickets.tokens = backend;
      channels.tokens = backend;
      speech.voice.tokens = backend;
    },
  };
}

/** Every file below `folder` (recursively), with its bytes. */
export function filesBelow(folder) {
  const found = [];
  for (const entry of fs.readdirSync(folder, { withFileTypes: true })) {
    const file = path.join(folder, entry.name);
    if (entry.isDirectory()) found.push(...filesBelow(file));
    else if (entry.isFile()) found.push({ file, bytes: fs.readFileSync(file) });
  }
  return found;
}

/** A log that keeps every line, so a test can prove no token reached it. */
export function collector() {
  const lines = [];
  return {
    lines,
    warn: (line) => lines.push(String(line)),
    info: (line) => lines.push(String(line)),
    error: (line) => lines.push(String(line)),
  };
}
