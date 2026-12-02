import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { contractTimeout } from "../helpers/contract-timeout.js";
import { GuardedRuntimeSupervisor as RuntimeSupervisor } from "../helpers/process-guard.js";
import { assistantModelServer } from "../helpers/assistant-model-server.js";
import { AssistantService } from "../../server/features/assistants/assistant-service.js";
import { AssistantStore } from "../../server/features/assistants/assistant-store.js";
import { AssistantConfig } from "../../server/features/assistants/assistant-config.js";
import { runtimeManifest } from "../../server/features/assistants/runtimes/openclaw/runtime-manifest.js";
import { admissionDone } from "../../server/features/assistants/runtimes/openclaw/agent-admission.js";

// An owner turn a Gateway restart or crash interrupts is taken up again by OpenClaw
// after the start ("The Gateway restarted while you were working. Resume your work",
// docs/assistant-gateway.md "Interrupted turns after a restart"): AgentPier adopts
// the resumed run into the turn (resume-adoption.js), which ends with that run's
// outcome and reply, without sending it again or asking the owner to review it.
const installed = process.env.AGENTPIER_SHELL_CONTRACT_RUNTIME;
const resumeText = "The Gateway restarted while you were working";
const resumedReply = "RESUMED_REPLY_MARKER";

test(
  "an owner turn a restart or crash interrupted ends with OpenClaw's resumed run",
  {
    skip: !installed && "set AGENTPIER_SHELL_CONTRACT_RUNTIME",
    timeout: contractTimeout(360000),
  },
  async (t) => {
    const dataDir = fs.realpathSync(
      fs.mkdtempSync(path.join(os.tmpdir(), "restart-resume-")),
    );
    // The user turns of a request, OpenClaw's runtime context included.
    const userText = (input) =>
      JSON.stringify(
        (input.messages || []).filter((m) => m.role === "user").map((m) => m.content),
      );
    // A held turn's model call never answers; the resume of its chat is answered.
    const model = await assistantModelServer({
      tool: null,
      reply: (input) =>
        userText(input).includes(resumeText)
          ? resumedReply
          : userText(input).includes("HOLD_FOR_RESTART")
            ? { hang: true }
            : undefined,
    });
    const runtime = new RuntimeSupervisor({
      dataDir,
      install: async () => ({
        version: runtimeManifest.version,
        nodePath: path.join(installed, "node/bin/node"),
        entryPath: path.join(installed, "app/node_modules/openclaw/openclaw.mjs"),
      }),
    });
    const store = new AssistantStore({ dataDir });
    let service;
    t.after(async () => {
      if (service) await service.close();
      else {
        await runtime.close();
        store.close();
      }
      await model.close();
      fs.rmSync(dataDir, { recursive: true, force: true });
    });
    await runtime.start();
    const models = {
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
              maxTokens: 4096,
            },
          ],
        },
        release() {},
      }),
      listCapabilities: () => [],
    };
    const config = new AssistantConfig({
      runtime,
      models,
      store,
      workspaces: runtime.paths.workspaces,
    });
    const agent = store.createAssistant({
      name: "Resume",
      instructions: "Answer briefly.",
      model: { connectionId: "fixture", modelId: "fixture-model" },
    });
    await config.apply(agent.id);
    service = new AssistantService({ store, models, runtime, config });

    const asked = (marker, from = 0) =>
      model.requests.slice(from).filter((r) => userText(r).includes(marker));
    // Opens a new chat and sends a turn whose model call hangs; resolves once it hangs.
    const hold = async (name) => {
      const conversation = await service.chats.create(agent.id);
      const marker = `HOLD_FOR_RESTART ${name}`;
      const { attempt } = await service.send(conversation.id, {
        clientRequestId: name,
        text: marker,
      });
      for (let n = 0; n < 150 && !asked(marker).length; n++) await delay(100);
      assert.equal(asked(marker).length, 1, `${name}: the turn reached the model`);
      return { conversation, attempt, marker };
    };
    const crash = async () => {
      const oldPid = runtime.child.pid;
      runtime.child.kill("SIGKILL");
      const deadline = Date.now() + 150000;
      while (
        Date.now() < deadline &&
        (runtime.child?.pid === oldPid || !runtime.client?.ready)
      )
        await delay(100);
      assert.ok(runtime.client?.ready, "the Gateway started again");
    };
    // The chat's turn adopted OpenClaw's run and completed with its reply; nothing
    // was sent again.
    const resumed = async ({ conversation, attempt, marker }, from, name) => {
      for (
        let n = 0;
        n < 300 && service.ledger.getAttempt(attempt.id).state !== "completed";
        n++
      ) {
        await delay(100);
        if (n % 10 === 0) await service.reconcile().catch(() => {});
      }
      const settled = service.ledger.getAttempt(attempt.id);
      assert.deepEqual(
        [settled.state, settled.reviewedAt, settled.runtimeRunId !== attempt.id],
        ["completed", null, true],
        `${name}: ${JSON.stringify(settled)}`,
      );
      // OpenClaw's own resume turn, in this chat: the held turn's text in its history.
      const resumes = asked(resumeText, from).filter((r) => userText(r).includes(marker));
      assert.equal(resumes.length, 1, `${name}: one resume`);
      // The held turn went to the model once: AgentPier sent nothing again.
      assert.equal(
        asked(marker).filter((r) => !userText(r).includes(resumeText)).length,
        1,
        `${name}: not sent again`,
      );
      let history;
      for (let n = 0; n < 100; n++) {
        history = await service.history(conversation.id);
        if (history.messages.some((m) => m.text === resumedReply)) break;
        await delay(100);
      }
      const reply = history.messages.find((m) => m.text === resumedReply);
      assert.ok(reply, `${name}: the resumed reply reaches the chat`);
      assert.equal(reply.runId, settled.runtimeRunId, `${name}: the adopted run's reply`);
      assert.equal(
        history.messages.some((m) => m.text.includes(resumeText)),
        false,
        `${name}: OpenClaw's resume turn is no owner message`,
      );
      assert.equal(service.ledger.unresolved().length, 0, `${name}: nothing waits`);
    };

    // A graceful restart (an owner's restart, a forced maintenance window).
    const graceful = await hold("graceful");
    let from = model.requests.length;
    await runtime.restart();
    await admissionDone(runtime.client);
    await resumed(graceful, from, "graceful");

    // A crash: the supervisor starts the Gateway again.
    const crashed = await hold("crash");
    from = model.requests.length;
    await crash();
    await admissionDone(runtime.client);
    await resumed(crashed, from, "crash");
  },
);
