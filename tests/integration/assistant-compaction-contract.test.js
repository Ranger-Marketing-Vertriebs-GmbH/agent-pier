import test from "node:test";
import { contractTimeout } from "../helpers/contract-timeout.js";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import http from "node:http";
import { GuardedRuntimeSupervisor as RuntimeSupervisor } from "../helpers/process-guard.js";
import { AssistantStore } from "../../server/features/assistants/assistant-store.js";
import { RequestLedger } from "../../server/features/assistants/request-ledger.js";
import { TeamBridge } from "../../server/features/assistants/team-bridge.js";
import { AssistantConfig } from "../../server/features/assistants/assistant-config.js";
import { provisionTeamPlugin } from "../../server/features/assistants/team-plugin-install.js";
import { patchConfig } from "../../server/features/assistants/runtimes/openclaw/live-patch.js";
import { GatewayEventHub } from "../../server/features/assistants/gateway-event-hub.js";
import { MemoryFlushes } from "../../server/features/assistants/memory-flushes.js";
import { Compactions } from "../../server/features/assistants/compactions.js";
import { publicMessages } from "../../server/features/assistants/conversations.js";
import { withOpenClawEntries } from "../../server/features/assistants/runtimes/openclaw/openclaw-sessions.js";
import { createGatewaySession } from "../../server/features/assistants/runtimes/openclaw/session-create.js";
import { asksForCheckpoint, checkpointReply } from "../helpers/openclaw-checkpoint.js";

// OpenClaw 2026.12.18 compacts into a context checkpoint of nine fixed headings
// (../helpers/openclaw-checkpoint.js) and compacts nothing when one is missing. The
// fixture answers as a capable model does: every heading, with what the owner said
// recorded as done.
function compliantSummary(body) {
  const said = body.messages
    .filter((m) => m.role === "user")
    .map((m) =>
      typeof m.content === "string"
        ? m.content
        : m.content.map((part) => part.text ?? "").join(""),
    )
    .flatMap((text) => text.match(/10\.0\.0\.\d+/g) ?? []);
  const lines = [...new Set(said)].map((address) => `- ${address}`);
  return checkpointReply({
    Done: ["- The owner described the network."],
    "Exact identifiers": lines.length ? lines : ["(none)"],
  });
}

// Answers every turn near the context window, so the next one compacts first. It
// notes for each request whether it was the memory flush, the compaction's summary
// call or a turn, and whether AgentPier showed the session as summarising then.
async function compactingModel(seen, summarising) {
  const server = http.createServer(async (req, res) => {
    let raw = "";
    for await (const part of req) raw += part;
    const body = JSON.parse(raw);
    const all = JSON.stringify(body.messages);
    const kind = all.includes("Pre-compaction memory flush")
      ? "flush"
      : asksForCheckpoint(body)
        ? "summary"
        : "turn";
    seen.push({ kind, summarising: summarising() });
    const content =
      kind === "flush"
        ? "NO_REPLY"
        : kind === "summary"
          ? compliantSummary(body)
          : `Noted. ${"padding ".repeat(200)}`;
    res.writeHead(200, { "content-type": "text/event-stream" });
    for (const item of [
      { choices: [{ index: 0, delta: { content }, finish_reason: null }] },
      {
        choices: [{ index: 0, delta: {}, finish_reason: "stop" }],
        usage: { prompt_tokens: 29000, completion_tokens: 50, total_tokens: 29050 },
      },
    ])
      res.write(
        `data: ${JSON.stringify({ id: "compaction", object: "chat.completion.chunk", model: body.model, ...item })}\n\n`,
      );
    res.end("data: [DONE]\n\n");
  });
  await new Promise((r) => server.listen(0, "127.0.0.1", r));
  return {
    url: `http://127.0.0.1:${server.address().port}/v1`,
    close: () =>
      new Promise((r) => {
        server.closeAllConnections();
        server.close(r);
      }),
  };
}

const packageRoot = process.env.AGENTPIER_ASSISTANT_MEMORY_RUNTIME;
test(
  "pinned runtime: a long chat is compacted before the next turn and shown as summarising",
  { skip: !packageRoot, timeout: contractTimeout(180000) },
  async (t) => {
    const runtimeVersion = JSON.parse(
      fs.readFileSync(
        path.join(packageRoot, "app/node_modules/openclaw/package.json"),
        "utf8",
      ),
    ).version;
    const dataDir = fs.mkdtempSync(
      path.join(
        process.env.AGENTPIER_ASSISTANT_CONTRACT_DIR || os.tmpdir(),
        "compaction-",
      ),
    );
    const store = new AssistantStore({ dataDir }),
      ledger = new RequestLedger(store.db),
      contexts = new Map();
    const seen = [];
    const model = await compactingModel(seen, () => current());
    let agent = store.createAssistant({
      name: "Flusher",
      instructions: "Owner instructions.",
      model: { connectionId: "fixture", modelId: "fixture-model" },
    });
    agent = store.updateAssistant(
      agent.id,
      { capabilities: { memory: true, reminders: false } },
      agent.revision,
    );
    const runtime = new RuntimeSupervisor({
      dataDir,
      install: async () => ({
        version: runtimeVersion,
        nodePath: path.join(packageRoot, "node/bin/node"),
        entryPath: path.join(packageRoot, "app/node_modules/openclaw/openclaw.mjs"),
        teamPlugin: provisionTeamPlugin({ paths: runtime.paths, runtimeVersion }),
      }),
    });
    // As AssistantService wires it: Gateway `agent` events report the flush phase.
    const memoryFlushes = new MemoryFlushes(),
      gatewayEvents = new GatewayEventHub();
    gatewayEvents.on("agent", (payload) => memoryFlushes.observe(payload));
    // As AssistantService wires it, and the frames themselves for the order.
    const compactions = new Compactions(),
      frames = [];
    let current = () => false;
    gatewayEvents.on("agent", (payload) => {
      compactions.observe(payload);
      if (["run_status", "compaction", "lifecycle"].includes(payload?.stream))
        frames.push({
          stream: payload.stream,
          phase: payload.data?.phase,
          runId: payload.runId,
          sessionKey: payload.sessionKey,
        });
    });
    const bridge = new TeamBridge({
      assistants: { store, ledger, runtime, memoryFlushes },
      generation: () => runtime.generation,
      teams: { store: { context: (id) => contexts.get(id) || { kind: "unknown" } } },
    });
    t.after(async () => {
      await runtime.close();
      await bridge.close();
      await model.close();
      store.close();
      if (!process.env.AGENTPIER_KEEP_CONTRACT_DIR)
        fs.rmSync(dataDir, { recursive: true, force: true });
    });
    runtime.teamConfiguration = async (installed) => ({
      directory: installed.teamPlugin.directory,
      connection: { ...(await bridge.start()), guardReportMs: 1000 },
      hostMaxConcurrent: 4,
      native: { token: "compaction-fixture" },
      profiles: store.listAssistants(),
    });
    await runtime.start();
    gatewayEvents.bind(runtime.client);
    const config = new AssistantConfig({
      store,
      workspaces: runtime.paths.workspaces,
      runtime,
      teamReady: () => bridge.status().ready,
      models: {
        resolve: () => ({
          providerId: "fixture",
          modelRef: "fixture/fixture-model",
          provider: {
            baseUrl: model.url,
            api: "openai-completions",
            apiKey: "fixture-key",
            models: [
              {
                id: "fixture-model",
                name: "Fixture",
                contextWindow: 32768,
                maxTokens: 1024,
              },
            ],
          },
          release() {},
        }),
      },
    });
    config.nativeReady = () => true;
    config.writeGuard = () => bridge.guardLive();
    for (let n = 0; n < 200 && !bridge.guardLive(); n++)
      await new Promise((r) => setTimeout(r, 50));
    assert.equal(bridge.guardLive(), true, "the started Gateway reports its guard");
    await config.apply(agent.id);
    // Any transcript forces the flush, so the second owner turn runs one. 2026.12.18
    // keeps the newest 20,000 tokens out of a checkpoint (keepRecentTokens), which
    // is this whole chat; the fixture lowers that so the first turn is compacted.
    await patchConfig(runtime.client, () => ({
      patch: {
        agents: {
          defaults: {
            compaction: {
              keepRecentTokens: 1,
              memoryFlush: { forceFlushTranscriptBytes: 1 },
            },
          },
        },
      },
    }));
    const created = await createGatewaySession(runtime.client, {
      agentId: agent.runtimeAgentId,
      label: "Compaction contract",
    });
    const chat = store.saveConversation({
      assistantId: agent.id,
      runtimeSessionKey: created.key,
    });
    current = () => compactions.active(created.key);
    async function turn(text, context) {
      const request = ledger.accept(chat.id, {
          clientRequestId: crypto.randomUUID(),
          text,
        }),
        attempt = ledger.recordAttempt(request.id);
      contexts.set(request.id, context);
      await config.apply(agent.id);
      const sent = await runtime.client.call("sessions.send", {
        key: created.key,
        message: text,
        idempotencyKey: attempt.id,
      });
      ledger.transition(attempt.id, "accepted", { runtimeRunId: sent.runId });
      // OpenClaw answers a run queued behind the session's compaction at once as
      // pending; it is awaited again until it ran.
      let done;
      for (let n = 0; n < 240; n++) {
        done = await runtime.client.call(
          "agent.wait",
          { runId: sent.runId, timeoutMs: 60000 },
          { timeoutMs: 65000 },
        );
        if (done.status !== "pending") break;
        await new Promise((r) => setTimeout(r, 250));
      }
      ledger.transition(attempt.id, "completed");
      return done;
    }
    await turn("My router lives at 10.0.0.1.", { kind: "owner" });
    const before = seen.length,
      firstFrames = frames.length;
    await turn("And the DNS server at 10.0.0.53.", { kind: "owner" });
    const second = seen.slice(before);
    // OpenClaw 2026.12.18 flushes memory as silent maintenance and then compacts
    // inside the second turn's run, before its model request: one request for the
    // checkpoint, the session's own with one more message (2026.11.13 made two
    // summary requests between the turns, unreported). That request must fit the
    // context window with its output, so the fixture reports a prompt below it and a
    // small output limit.
    assert.deepEqual(
      second.map((s) => s.kind),
      ["flush", "summary", "turn"],
      JSON.stringify(second),
    );
    // The run reports its compaction on the `compaction` stream, so AgentPier shows
    // the chat as summarising while the checkpoint is written, and only then.
    assert.deepEqual(
      second.map((s) => s.summarising),
      [false, true, false],
      JSON.stringify(second),
    );
    assert.equal(compactions.active(created.key), false, "over once the run is");
    // The checkpoint was accepted the first time and committed.
    assert.doesNotMatch(
      fs.readFileSync(path.join(runtime.paths.logs, "gateway-console.log"), "utf8"),
      /auto-compaction failed|compaction committed nothing|degraded/,
    );
    const later = frames.slice(firstFrames);
    // The flush stays unreported: no run_status `memory_flushing`.
    assert.deepEqual(
      later.filter((f) => f.stream === "run_status" && f.phase === "memory_flushing"),
      [],
      JSON.stringify(later),
    );
    // The compaction's frames belong to the turn's run, with the checkpoint request
    // (`starting_model`) between its start and its end.
    const own = later
      .filter(
        (f) =>
          f.stream === "compaction" ||
          (f.stream === "run_status" && f.phase === "starting_model"),
      )
      .map((f) => `${f.stream}:${f.phase}`);
    assert.deepEqual(
      own.slice(0, 3),
      ["compaction:start", "run_status:starting_model", "compaction:end"],
      JSON.stringify(later),
    );
    assert.equal(new Set(later.map((f) => f.runId)).size, 1, JSON.stringify(later));
    // The finished compaction is a marker in the history with its token counts.
    const history = await runtime.client.call("chat.history", {
      sessionKey: created.key,
      limit: 100,
    });
    const notes = publicMessages(withOpenClawEntries(history.messages), {
      compactions: true,
    }).filter((m) => m.event === "compaction");
    assert.ok(notes.length >= 1, JSON.stringify(history.messages.map((m) => m.role)));
    assert.ok(
      notes.every((n) => n.tokensBefore > 0 && n.tokensAfter > 0),
      JSON.stringify(notes),
    );
  },
);
