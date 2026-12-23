import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import http from "node:http";
import { once } from "node:events";
import os from "node:os";
import path from "node:path";
import { randomUUID } from "node:crypto";
import { setTimeout as delay } from "node:timers/promises";
import { contractTimeout } from "../helpers/contract-timeout.js";
import { GuardedRuntimeSupervisor as RuntimeSupervisor } from "../helpers/process-guard.js";
import { AssistantStore } from "../../server/features/assistants/assistant-store.js";
import { AssistantConfig } from "../../server/features/assistants/assistant-config.js";
import { AssistantModels } from "../../server/features/assistants/assistant-models.js";
import { ProviderConnections } from "../../server/features/providers/provider-connections.js";
import { runtimeManifest } from "../../server/features/assistants/runtimes/openclaw/runtime-manifest.js";
import { createGatewaySession } from "../../server/features/assistants/runtimes/openclaw/session-create.js";
import { patchConfig } from "../../server/features/assistants/runtimes/openclaw/live-patch.js";
import {
  degradedAgents,
  pendingAdmission,
  settledAdmission,
} from "../../server/features/assistants/runtimes/openclaw/agent-admission.js";

// AGENTPIER-238 on the pinned runtime: after an unclean stop (a stale lease) the
// Gateway admits its agent databases in the background once it listens. Up to
// 2026.10.9 a configuration change meanwhile superseded that admission for good, so
// AgentPier's writes wait for it and every agent is admitted. 2026.11.2 admits an
// agent written to anyway as well, and a restart still admits every agent. On 2026.11.6
// such a write may fail the Gateway's start instead; the restarted Gateway admits them.
// 2026.12.18 inspects the databases of an unclean stop in its start
// (`admission.database-readiness`) before it listens, so the roster of this contract
// answers with every agent admitted; the background admission and its refusal code
// are still in the package, and AgentPier's writes still wait for it. A turn sent
// right after a write into the start may be refused while the start goes on
// ("startup-sidecars"), which the Gateway client repeats (gateway-retry.js).

async function echoModelServer() {
  const server = http.createServer(async (req, res) => {
    let bytes = "";
    for await (const part of req) bytes += part;
    if (req.method !== "POST" || !bytes) return res.writeHead(404).end();
    const input = JSON.parse(bytes);
    res.writeHead(200, { "content-type": "text/event-stream" });
    const chunk = (delta, finish_reason = null) =>
      res.write(
        `data: ${JSON.stringify({
          id: "agent-admission-contract",
          object: "chat.completion.chunk",
          model: input.model,
          choices: [{ index: 0, delta, finish_reason }],
        })}\n\n`,
      );
    chunk({ content: "Noted" });
    chunk({}, "stop");
    res.end("data: [DONE]\n\n");
  });
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  return {
    origin: `http://127.0.0.1:${server.address().port}`,
    close: () =>
      new Promise((resolve) => {
        server.closeAllConnections();
        server.close(resolve);
      }),
  };
}

const installed = process.env.AGENTPIER_ASSISTANT_PROVIDER_RUNTIME;
test(
  "config writes wait for the background admission; an agent written to anyway is admitted",
  { skip: !installed, timeout: contractTimeout(420000) },
  async (t) => {
    assert.equal(
      JSON.parse(
        fs.readFileSync(
          path.join(installed, "app/node_modules/openclaw/package.json"),
          "utf8",
        ),
      ).version,
      runtimeManifest.version,
    );
    const dataDir = fs.mkdtempSync(
      path.join(fs.realpathSync(os.tmpdir()), "assistant-agent-admission-"),
    );
    const runtime = new RuntimeSupervisor({
      dataDir,
      install: async () => ({
        version: runtimeManifest.version,
        nodePath: path.join(installed, "node/bin/node"),
        entryPath: path.join(installed, "app/node_modules/openclaw/openclaw.mjs"),
      }),
    });
    const store = new AssistantStore({ dataDir });
    const server = await echoModelServer();
    t.after(async () => {
      try {
        await runtime.close();
        store.close();
        await server.close();
      } finally {
        fs.rmSync(dataDir, { recursive: true, force: true });
      }
    });
    const connections = new ProviderConnections({ dataDir });
    const models = new AssistantModels({ connections });
    await runtime.start();
    const configFor = () =>
      new AssistantConfig({
        runtime,
        models,
        store,
        workspaces: runtime.paths.workspaces,
      });
    const c = connections.create({
      providerId: "endpoint",
      name: "echo",
      endpoint: {
        preset: "custom",
        openaiBaseUrl: `${server.origin}/v1`,
        authHeader: null,
        protocols: { messages: false, responses: false, chatCompletions: true },
        models: [
          {
            modelId: "echo-model",
            source: "manual",
            contextTokens: 32768,
            outputTokens: 4096,
          },
        ],
      },
    });
    const turn = async (key) => {
      const sent = await runtime.client.call("sessions.send", {
        key,
        message: "Hello",
        idempotencyKey: randomUUID(),
      });
      const result = await runtime.client.call(
        "agent.wait",
        { runId: sent.runId, timeoutMs: 45000 },
        { timeoutMs: 50000 },
      );
      assert.equal(result.status, "ok", JSON.stringify(result));
    };
    // Two agents with a database each: the next unclean start admits them late.
    let config = configFor();
    const agents = [];
    for (const name of ["First", "Second"]) {
      const a = store.createAssistant({
        name,
        instructions: "Reply briefly.",
        model: { connectionId: c.id, modelId: "echo-model" },
      });
      await config.apply(a.id);
      const { key } = await createGatewaySession(runtime.client, {
        agentId: a.runtimeAgentId,
        label: `AgentPier ${a.id} chat`,
      });
      await turn(key);
      agents.push({ ...a, key });
    }
    const roster = async () =>
      (await runtime.client.call("agents.list", {})).agents.filter((a) =>
        agents.some((own) => own.runtimeAgentId === a.id),
      );
    // As the Gateway dies uncleanly; the supervisor starts it again.
    const crash = async () => {
      const before = runtime.client;
      runtime.child.kill("SIGKILL");
      while (!(runtime.client !== before && runtime.client?.ready)) await delay(20);
      const listed = await roster();
      t.diagnostic(JSON.stringify(listed.map((a) => a.admissionRefusal?.code ?? "ok")));
      // Up to 2026.11.13 the admission ran after the Gateway answered (some agent was
      // pending here); 2026.12.18 answers with both agents admitted.
      assert.equal(listed.length, agents.length);
      assert.ok(
        listed.every((a) =>
          [undefined, pendingAdmission].includes(a.admissionRefusal?.code),
        ),
        JSON.stringify(listed.map((a) => a.admissionRefusal)),
      );
    };

    // A burst of writes right after the start, as a reconnect's re-apply makes:
    // they wait for the admission, and every agent is admitted.
    await crash();
    config = configFor();
    // The concurrent writers of a start (the agents' re-apply, MCP, Telegram, the
    // shell level) wait for the admission together and then write one after the
    // other (live-patch.js), so none races another's base hash.
    await Promise.all([
      ...[21, 22, 23].map((n) =>
        patchConfig(runtime.client, () => ({
          patch: { agents: { defaults: { maxConcurrent: n } } },
        })),
      ),
      ...agents.map((a) => config.apply(a.id)),
    ]);
    assert.deepEqual(
      (await roster()).filter((a) => a.status === "degraded"),
      [],
    );
    assert.equal(degradedAgents(runtime.client).size, 0);
    for (const a of agents) await turn(a.key);

    // A write that does not wait superseded the admission for good up to 2026.10.9
    // (AGENTPIER-238). Since 2026.11.2 the Gateway admits the agent anyway: none is
    // refused, and each takes a turn. AgentPier's writes still wait, for the rollback
    // targets.
    await crash();
    let client = runtime.client;
    // 2026.11.6 admits the agents before its startup settles (`/startupz` answers 503
    // until both are done), so a write during the admission is a write into the
    // Gateway's start, which AgentPier never sends (the supervisor waits for
    // `/startupz`, every write for the admission). Such a write can supersede a model
    // runtime publication of the start itself, and the Gateway then fails its start
    // ("gateway startup failed", seen on Linux runners): the supervisor starts it
    // again, and that start admits every agent.
    let failedStart = false;
    client.subscribe((frame) => {
      if (
        frame?.event === "shutdown" &&
        frame.payload?.reason === "gateway startup failed"
      )
        failedStart = true;
    });
    let written = 0;
    try {
      for (let n = 0; n < 10; n++) {
        const { hash } = await client.call("config.get", {});
        // 2026.11.6 may answer such an early write as persisted but not yet applied.
        // Its answer waits for the Gateway's start: longer than the client's 10 s on a
        // macOS runner (2026-12-16). AgentPier's own writes await a late answer instead
        // (live-patch.js).
        await client
          .call(
            "config.patch",
            {
              baseHash: hash,
              raw: JSON.stringify({ agents: { defaults: { maxConcurrent: 30 + n } } }),
            },
            { timeoutMs: contractTimeout(60000) },
          )
          .catch((error) => {
            if (error.persisted?.outcome !== "unclaimed") throw error;
          });
        written++;
        if (!(await roster()).some((a) => a.admissionRefusal?.code === pendingAdmission))
          break;
        await delay(300);
      }
    } catch (error) {
      // A call can be refused while the Gateway shuts down, before it closes.
      if (!failedStart && client.ready)
        await Promise.race([once(client, "disconnected").catch(() => {}), delay(5000)]);
      if (!failedStart) throw error;
      while (!(runtime.client !== client && runtime.client?.ready)) await delay(20);
      client = runtime.client;
    }
    await settledAdmission(client);
    const refused = agents.filter((a) => degradedAgents(client).has(a.runtimeAgentId));
    t.diagnostic(JSON.stringify({ written, failedStart, degraded: refused.length }));
    assert.ok(written > 0);
    assert.deepEqual(refused, []);
    assert.deepEqual(
      (await roster()).filter((a) => a.status === "degraded"),
      [],
    );
    for (const a of agents) await turn(a.key);

    // Restarting the agent service, the recovery offered on the rollback targets,
    // admits every agent too.
    await runtime.restart();
    while (!(runtime.client !== client && runtime.client?.ready)) await delay(20);
    await settledAdmission(runtime.client);
    assert.equal(degradedAgents(runtime.client).size, 0);
    assert.deepEqual(
      (await roster()).filter((a) => a.status === "degraded"),
      [],
    );
    for (const a of agents) await turn(a.key);
  },
);
