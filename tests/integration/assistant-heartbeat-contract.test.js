import test from "node:test";
import { contractTimeout } from "../helpers/contract-timeout.js";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { randomUUID } from "node:crypto";
import { setTimeout as delay } from "node:timers/promises";
import { GuardedRuntimeSupervisor as RuntimeSupervisor } from "../helpers/process-guard.js";
import { AssistantConfig } from "../../server/features/assistants/assistant-config.js";
import { NativeReminders } from "../../server/features/assistants/native-reminders.js";
import { NativeHeartbeats } from "../../server/features/assistants/native-heartbeats.js";
import { NativeMemory } from "../../server/features/assistants/native-memory.js";
import { provisionTeamPlugin } from "../../server/features/assistants/team-plugin-install.js";
import { telegramMessages } from "../../server/features/assistant-channels/telegram-messages.js";
import { channelFixture } from "../helpers/assistant-channel-fixture.js";
import { stepPolicyBridge } from "../helpers/assistant-step-policy-bridge.js";
import {
  fixtureModels,
  proactivityModel,
} from "../helpers/assistant-proactivity-model.js";
import { resetRotated } from "../../server/features/assistants/run-reconciler.js";
import { cronJobs } from "../helpers/native-cron-jobs.js";
import { grantedToolNames } from "../helpers/assistant-model-server.js";
import { waitForRun } from "../helpers/assistant-run-wait.js";

const installed = process.env.AGENTPIER_PROACTIVITY_CONTRACT_RUNTIME;
// The installed OpenClaw: the pin, or its rollback target 2026.11.3, which the same
// AgentPier build still starts until the owner activates the pin.
const runtimeVersion =
  installed &&
  JSON.parse(
    fs.readFileSync(
      path.join(installed, "app/node_modules/openclaw/package.json"),
      "utf8",
    ),
  ).version;
const long = { timeoutMs: 60000 };
const text = (request) => JSON.stringify(request.messages);
const isCheckIn = (request) =>
  text(request).includes("scheduled check-in from AgentPier");
// Every run here is forced. One daily check-in, twelve hours from now, so the schedule
// never fires during the test: an hourly one fired at the top of the hour beside a
// forced run and committed a second check-in (v2.20.0-rc.6 release run).
const scheduledHour = (new Date().getUTCHours() + 12) % 24;
const heartbeat = {
  enabled: true,
  interval: "daily",
  start: scheduledHour,
  end: scheduledHour + 1,
  timeZone: "UTC",
};

test(
  "pinned native check-ins run in the agent's conversation and reach only the paired chat",
  { skip: !installed, timeout: contractTimeout(300000) },
  async (t) => {
    assert.ok(path.isAbsolute(installed));
    let runtime, reminders, model, bridge;
    t.after(async () => {
      await runtime?.close();
      await reminders?.close();
      await model?.close();
      await bridge?.close();
    });
    const f = channelFixture(t, { language: () => "en" }),
      id = f.channel.assistantId;
    f.store.updateAssistant(
      id,
      {
        instructions: "INSTRUCTIONTOKEN Keep replies short.",
        capabilities: { memory: true, reminders: false },
        heartbeat,
      },
      1,
    );
    model = await proactivityModel();
    let checkIn = "Your dentist moved to Friday. HEARTBEATCONTRACT";
    // A check-in first reads MEMORY.md, as its prompt asks: a detached run gets no
    // workspace notes in its prompt (see the diagnostic below).
    model.reply = (request) =>
      isCheckIn(request) && !request.messages.some((m) => m.role === "tool")
        ? { tool: { name: "memory_get", arguments: { path: "MEMORY.md" } } }
        : isCheckIn(request)
          ? { text: checkIn }
          : text(request).includes("SLOWTURN")
            ? { text: "Slow owner answer.", delayMs: 6000 }
            : { text: "Hi." };
    runtime = new RuntimeSupervisor({
      dataDir: f.dataDir,
      install: async () => ({
        version: runtimeVersion,
        nodePath: path.join(installed, "node/bin/node"),
        entryPath: path.join(installed, "app/node_modules/openclaw/openclaw.mjs"),
      }),
    });
    f.assistants.runtime = runtime;
    f.assistants.requireReady = () => assert.ok(runtime.client?.ready);
    f.assistants.admit = (fn) => Promise.resolve().then(fn);
    reminders = new NativeReminders({
      assistants: f.assistants,
      channels: f.service,
      dataDir: f.dataDir,
    });
    f.assistants.reminders = reminders;
    const pushes = [],
      received = [];
    const heartbeats = new NativeHeartbeats({
      reminders,
      notifications: { notify: async (input) => pushes.push(input) },
    });
    const complete = heartbeats.complete.bind(heartbeats);
    heartbeats.complete = (binding, event) => {
      received.push(event.summary);
      return complete(binding, event);
    };
    const connection = await reminders.start();
    // The compiled native configuration: memory-core, cron and the webhook policy.
    const plugin = provisionTeamPlugin({
      paths: runtime.paths,
      runtimeVersion,
    });
    // Every native tool call asks the bridge whether it runs in a memory step.
    bridge = await stepPolicyBridge("heartbeat-fixture");
    runtime.teamConfiguration = async () => ({
      directory: plugin.directory,
      connection: bridge.connection,
      hostMaxConcurrent: 4,
      native: { token: connection.token },
      profiles: f.store.listAssistants(),
    });
    await runtime.start();
    f.assistants.config = new AssistantConfig({
      runtime,
      store: f.store,
      workspaces: runtime.paths.workspaces,
      models: fixtureModels(model),
    });
    f.assistants.config.nativeReady = () => true;
    await f.assistants.config.apply(id);
    await new NativeMemory(f.assistants).write(id, {
      name: "MEMORY.md",
      content: "MEMORYTOKEN The owner sees the dentist every spring.\n",
      expectedMissing: true,
    });
    // The paired conversation as AgentPier opens it: one native session per agent.
    const agent = f.store.getAssistant(id);
    const session = await runtime.client.call(
      "sessions.create",
      { agentId: agent.runtimeAgentId, label: `AgentPier ${id}` },
      long,
    );
    const conversation = f.store.getConversation(f.channel.conversationId);
    f.store.db
      .prepare("UPDATE conversations SET session_key=?, body=? WHERE id=?")
      .run(
        session.key,
        JSON.stringify({ ...conversation, runtimeSessionKey: session.key }),
        conversation.id,
      );
    const send = async (message) =>
      runtime.client.call(
        "sessions.send",
        { key: session.key, message, idempotencyKey: randomUUID() },
        long,
      );
    // A turn sent while the chat still has work, a check-in's commit just ending for
    // example, is queued, and `agent.wait` answers `pending` at once: asked again
    // until the run has ended (assistant-run-wait.js).
    const wait = async (sent) => waitForRun(runtime.client, sent.runId);
    const history = async () =>
      (await runtime.client.call("chat.history", { sessionKey: session.key }, long))
        .messages;
    const visible = async () =>
      (await history()).map((m) =>
        [m.role, JSON.stringify(m.content).includes("HEARTBEATCONTRACT")].join(":"),
      );
    assert.equal(
      (await wait(await send("CONVERSATIONTOKEN I fly to Rome."))).status,
      "ok",
    );

    await heartbeats.sync(id);
    const [job] = (await cronJobs(runtime, agent.runtimeAgentId)).filter((j) =>
      j.declarationKey?.startsWith("agentpier-reminder:"),
    );
    assert.equal(job.sessionTarget, "current");
    assert.equal(job.sessionKey, session.key);
    assert.equal(job.schedule.expr, `0 ${scheduledHour} * * *`);
    // Armed, but not due before the test ends: only forced runs commit here.
    assert.ok(
      job.state.nextRunAtMs > Date.now() + contractTimeout(300000),
      "the daily schedule is armed outside the test",
    );
    // AgentPier reads the same job as its routine model (routine-definition.js).
    const read = (await reminders.jobs(agent)).find((r) => r.id === job.id);
    assert.deepEqual(read.target, { kind: "chat", sessionKey: session.key });
    assert.equal(read.runState.nextRunAtMs, job.state.nextRunAtMs);
    // OpenClaw's own per-agent heartbeat stays off: `every: "0m"` on 2026.11.3, retired
    // (and the key removed) since 2026.11.6 (heartbeatDefault, locked-core.js).
    const compiled = JSON.parse(fs.readFileSync(runtime.paths.config, "utf8"));
    assert.deepEqual(
      compiled.agents.defaults.heartbeat,
      /^2026\.11\.[0-5]$/.test(runtimeVersion) ? { every: "0m" } : undefined,
      runtimeVersion,
    );
    assert.ok(
      (await cronJobs(runtime, agent.runtimeAgentId))
        .filter((j) => j.declarationKey === `heartbeat:${agent.runtimeAgentId}`)
        .every((j) => j.enabled === false),
    );
    // The binding's job: a reset of the chat gives it a new one (chat-rebind.js).
    const bindingId = reminders.bindings.list(id).find((b) => b.nativeId === job.id).id;
    const jobId = () => reminders.bindings.get(bindingId).nativeId;
    const finished = async (count, id = jobId()) => {
      const deadline = Date.now() + 90000;
      while (Date.now() < deadline) {
        const entries = (await runtime.client.call("cron.runs", { id, limit: 20 }, long))
          .entries;
        if (entries.filter((e) => e.action === "finished").length >= count)
          return entries;
        await delay(250);
      }
      assert.fail(`check-in run ${count} did not finish`);
    };
    // OpenClaw logs a run "finished" before it clears the job's active marker
    // (finalizeCompletedCronRunOutcomes), so a force right after the previous run may
    // still be refused as already running (AGENTPIER-198).
    const force = async () => {
      const deadline = Date.now() + 10000;
      for (;;) {
        const result = await runtime.client.call(
          "cron.run",
          { id: jobId(), mode: "force" },
          long,
        );
        if (result?.reason !== "already-running" || Date.now() > deadline)
          return assert.equal(result?.enqueued, true, JSON.stringify(result));
        await delay(200);
      }
    };

    // 1. A check-in with content, full context, into the conversation and the chat.
    let offset = model.requests.length;
    await force();
    await finished(1);
    const outboxDeadline = Date.now() + 30000;
    while (!f.service.outbox.all(f.channel.id).length && Date.now() < outboxDeadline)
      await delay(200);
    const runRequests = model.requests.slice(offset).filter(isCheckIn);
    const runRequest = runRequests[0];
    assert.match(
      JSON.stringify(runRequests.at(-1).messages.filter((m) => m.role === "tool")),
      /MEMORYTOKEN/,
      "the check-in reads the agent's MEMORY.md",
    );
    assert.ok(
      bridge.calls.some((c) => c.url === "/step-policy" && c.authorized),
      "the check-in's tool call asked the bridge's step policy",
    );
    assert.match(text(runRequest), /MEMORY\.md/, "the prompt asks for MEMORY.md");
    assert.ok(runRequest, "the check-in prompt reached the model");
    assert.match(text(runRequest), /INSTRUCTIONTOKEN/, "the agent's instructions");
    assert.match(text(runRequest), /CONVERSATIONTOKEN/, "the recent conversation");
    // MEMORY.md is not part of any turn's prompt here (skipBootstrap): check-ins,
    // like chat turns, reach notes through memory_search and memory_get.
    const memoryInPrompt = JSON.stringify(
      model.requests.map((r) => [
        isCheckIn(r) ? "check-in" : text(r).slice(-80),
        text(r).includes("MEMORYTOKEN"),
      ]),
    );
    assert.deepEqual(
      grantedToolNames(runRequest).sort(),
      ["memory_get", "memory_search"],
      "memory is reachable, read-only",
    );
    const [delivered] = f.service.outbox.all(f.channel.id);
    assert.equal(delivered.kind, "heartbeat");
    assert.equal(
      delivered.text,
      `${telegramMessages(f.channel).heartbeatPrefix} ${checkIn}`,
    );
    assert.equal(delivered.chatId, f.channel.chatId);
    assert.deepEqual(await visible(), [
      "user:false",
      "assistant:false",
      "assistant:true",
    ]);
    offset = model.requests.length;
    assert.equal((await wait(await send("Thanks, move it then."))).status, "ok");
    assert.ok(
      model.requests.slice(offset).some((r) => text(r).includes("HEARTBEATCONTRACT")),
      "the owner's reply turn sees the check-in",
    );
    const pushDeadline = Date.now() + 10000;
    while (!pushes.length && Date.now() < pushDeadline) await delay(100);
    assert.deepEqual(
      pushes.map((p) => p.kind),
      ["agent-checkin"],
    );

    // 2. NO_REPLY: nothing in the conversation, nothing sent. Its run also proves
    // fresh context: the owner's reply was sent after the job was created.
    const before = await visible();
    checkIn = "NO_REPLY";
    offset = model.requests.length;
    await force();
    const runs = await finished(2);
    assert.ok(
      model.requests
        .slice(offset)
        .filter(isCheckIn)
        .some((r) => text(r).includes("Thanks, move it then.")),
      "each run reads the conversation as it is now, not as it was at creation",
    );
    await delay(1000);
    assert.deepEqual(await visible(), before, "NO_REPLY leaves no visible message");
    assert.equal(f.service.outbox.all(f.channel.id).length, 1);

    // 3. Due while the owner's turn runs: since OpenClaw 2026.11.2 (openclaw#181506)
    // the result is committed during that turn, between its question and its answer,
    // and reaches the conversation and the chat exactly once.
    checkIn = "MIDTURN check-in HEARTBEATCONTRACT";
    const slow = await send("SLOWTURN please think it over");
    await delay(500);
    await force();
    assert.equal((await wait(slow)).status, "ok");
    const after = await finished(3);
    const roles = (await history()).map((m) =>
      JSON.stringify(m.content).includes("MIDTURN")
        ? "check-in"
        : JSON.stringify(m.content).includes("Slow owner answer")
          ? "owner-answer"
          : JSON.stringify(m.content).includes("SLOWTURN")
            ? "owner-question"
            : "other",
    );
    assert.deepEqual(
      roles.filter((r) => r !== "other"),
      ["owner-question", "check-in", "owner-answer"],
      "the check-in is committed inside the running turn, once",
    );
    const midTurnDeadline = Date.now() + 10000;
    const midTurn = () =>
      f.service.outbox.all(f.channel.id).filter((e) => e.text?.includes("MIDTURN"));
    while (!midTurn().length && Date.now() < midTurnDeadline) await delay(100);
    await delay(1000);
    assert.equal(midTurn().length, 1, "the chat receives the check-in once");
    // 4. After an owner /reset and /new (from Telegram) the check-in reads the new
    // session and commits into it. OpenClaw 2026.11.6 and later follow the chat
    // themselves (openclaw#199512), so the job stays as it is; on 2026.11.3
    // chat-rebind.js re-created it (below).
    const commit = async (marker, command) => {
      checkIn = `${marker} check-in HEARTBEATCONTRACT`;
      offset = model.requests.length;
      const sent = f.service.outbox.all(f.channel.id).length;
      // The job is kept across the command, so its earlier runs count too.
      const done = (
        await runtime.client.call("cron.runs", { id: jobId(), limit: 20 }, long)
      ).entries.filter((e) => e.action === "finished").length;
      await force();
      const entries = await finished(done + 1);
      const request = model.requests.slice(offset).find(isCheckIn);
      assert.match(text(request), new RegExp(marker), `${command}: fresh session read`);
      assert.doesNotMatch(
        text(request),
        /CONVERSATIONTOKEN/,
        `${command}: old one dropped`,
      );
      assert.equal(entries[0].deliveryStatus, "delivered", `${command}: committed`);
      assert.ok(
        JSON.stringify(await history()).includes(`${marker} check-in`),
        `${command}: in the conversation`,
      );
      const deadline = Date.now() + 10000;
      while (f.service.outbox.all(f.channel.id).length === sent && Date.now() < deadline)
        await delay(100);
      assert.equal(f.service.outbox.all(f.channel.id).length, sent + 1);
    };
    // 2026.11.13 ends the command's own run with "session changed before
    // sessions.send" once it rotated the session; AgentPier counts that as done
    // (run-reconciler.js resetRotated).
    const done = (result, text) =>
      result.status === "ok" || resetRotated({ text }, result);
    const first = jobId();
    // 2026.11.3 keeps the chat as it was when the job was created and refuses a later
    // one ("session rebound"): AgentPier re-creates the job after the command's turn,
    // as the run reconciler does, or once a reset refused a commit.
    const rebinds = /^2026\.11\.[0-5]$/.test(runtimeVersion);
    assert.ok(done(await wait(await send("/reset")), "/reset"));
    assert.equal((await wait(await send("AFTERRESETTOKEN a new topic."))).status, "ok");
    assert.equal(await reminders.followChat(f.channel.conversationId), rebinds ? 1 : 0);
    if (rebinds) assert.notEqual(jobId(), first, "/reset: the job is re-created");
    await commit("AFTERRESETTOKEN", "/reset");
    assert.ok(done(await wait(await send("/new")), "/new"));
    assert.equal((await wait(await send("AFTERNEWTOKEN a new topic."))).status, "ok");
    if (rebinds) {
      // /new without that step: the refused commit re-creates the job.
      const stale = jobId();
      const sentBefore = f.service.outbox.all(f.channel.id).length;
      checkIn = "AFTERNEWTOKEN refused check-in HEARTBEATCONTRACT";
      await force();
      // Read on the job that ran: the refusal may re-create it before this returns.
      const [refused] = await finished(2, stale);
      assert.equal(refused.deliveryStatus, "not-delivered");
      assert.match(refused.deliveryError, /^session rebound for sessionKey/);
      const rebindDeadline = Date.now() + 15000;
      while (jobId() === stale && Date.now() < rebindDeadline) await delay(100);
      assert.notEqual(jobId(), stale, "/new: the refused commit re-creates the job");
      assert.equal(f.service.outbox.all(f.channel.id).length, sentBefore, "nothing sent");
    }
    await commit("AFTERNEWTOKEN", "/new");
    if (!rebinds) assert.equal(jobId(), first, "the job is never re-created");
    t.diagnostic(
      `MEMORY.md in any prompt: ${memoryInPrompt}; webhook summaries: ${JSON.stringify(received)}; run delivery statuses: ${JSON.stringify(after.map((e) => e.deliveryStatus))}; NO_REPLY run: ${JSON.stringify(runs.find((e) => e.summary === "NO_REPLY") || null).slice(0, 300)}.`,
    );

    // Switching check-ins off removes the native job.
    f.store.updateAssistant(
      id,
      { heartbeat: { ...agent.heartbeat, enabled: false } },
      f.store.getAssistant(id).revision,
    );
    await heartbeats.sync(id);
    assert.deepEqual(
      (await cronJobs(runtime, f.store.getAssistant(id).runtimeAgentId)).filter((j) =>
        j.declarationKey?.startsWith("agentpier-reminder:"),
      ),
      [],
    );
  },
);
