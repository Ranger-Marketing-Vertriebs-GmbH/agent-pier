import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { ChannelService } from "../../server/features/assistant-channels/channel-service.js";
import { SpeechConnections } from "../../server/features/speech/speech-connections.js";
import { AssistantStore } from "../../server/features/assistants/assistant-store.js";
import { RequestLedger } from "../../server/features/assistants/request-ledger.js";
import { chatProblem } from "../../server/features/assistants/agent-chats.js";
import { AgentAttachments } from "../../server/features/assistants/agent-attachments.js";
// As refuseClosedChat: a missing chat is left to the ledger.
function archived(store, id) {
  try {
    return !!store.getConversation(id).archivedAt;
  } catch {
    return false;
  }
}
// `language` is the owner's interface language, stored on the created channel.
// `userId` binds the channel to that restricted user's chat instead of the owner's.
export function channelFixture(t, { language = () => "de", userId, ...options } = {}) {
  const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), "channel-worker-"));
  t.after(() => fs.rmSync(dataDir, { recursive: true, force: true }));
  const store = new AssistantStore({ dataDir }),
    ledger = new RequestLedger(store.db);
  const assistant = store.createAssistant({
    name: "Home",
    model: { connectionId: "test", modelId: "fixture" },
  });
  const conversation = store.saveConversation({
    assistantId: assistant.id,
    runtimeSessionKey: "session",
    ...(userId && { userId }),
  });
  // The real attachment pipeline, writing into a disposable workspace root.
  const workspaces = path.join(dataDir, "workspaces");
  fs.mkdirSync(workspaces, { mode: 0o700 });
  const attachments = new AgentAttachments({ store, config: { workspaces } });
  let ready = true;
  const sent = [],
    contexts = [];
  const assistants = {
    store,
    ledger,
    attachments,
    admit: (operation) => Promise.resolve().then(operation),
    changed() {},
    runtime: {
      client: {
        get ready() {
          return ready;
        },
      },
    },
    openConversation: async () => conversation,
    send: async (id, input, context) => {
      if (!ready) throw Object.assign(Error(), { status: 503 });
      // As sendTurn: an archived chat (a restarted main chat) takes no new turn.
      if (archived(store, id)) throw chatProblem("CHAT_ARCHIVED");
      const request = ledger.accept(id, input);
      let attempt = ledger.attemptFor(request.id);
      attachments.claim(id, input.attachments, request.id, !!attempt);
      if (!attempt) {
        sent.push(input);
        contexts.push(context);
        attempt = ledger.recordAttempt(request.id);
        ledger.transition(attempt.id, "accepted");
      }
      return { request, attempt };
    },
    history: async () => ({ messages: [], stale: false }),
  };
  const speech = new SpeechConnections({ dataDir });
  const client = {
    identity: async () => ({ id: 123456, username: "fixture_bot" }),
    call: async () => [],
  };
  const service = new ChannelService({
    dataDir,
    assistants,
    speech,
    clientFactory: () => client,
    ...options,
  });
  t.after(async () => {
    await service.close();
    speech.close();
    store.close();
  });
  const channel = service.store.create({
    assistantId: assistant.id,
    conversationId: conversation.id,
    botId: 123456,
    username: "fixture_bot",
    token: "123456:abcdefghijklmnopqrstuv",
    language: language(),
  });
  const pair = service.store.pairing(channel.id, channel.revision);
  service.store.acceptPair(channel.id, {
    chat: { id: 42, type: "private" },
    from: { id: 42, is_bot: false },
    text: `/start ${pair.code}`,
  });
  return {
    dataDir,
    workspaces,
    store,
    assistants,
    speech,
    service,
    client,
    channel: service.store.get(channel.id),
    sent,
    // The trusted turn context of each sent input.
    contexts,
    setReady: (v) => {
      ready = v;
    },
  };
}
export const telegramMessage = (updateId, text = "Hello") => ({
  update_id: updateId,
  message: {
    message_id: updateId,
    date: 1,
    chat: { id: 42, type: "private" },
    from: { id: 42, is_bot: false },
    text,
  },
});
