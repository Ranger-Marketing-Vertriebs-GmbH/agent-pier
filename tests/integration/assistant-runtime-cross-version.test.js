import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import { DatabaseSync } from "node:sqlite";
import os from "node:os";
import path from "node:path";
import { GuardedRuntimeSupervisor as RuntimeSupervisor } from "../helpers/process-guard.js";
import { RuntimeUpdates } from "../../server/features/assistants/runtime-updates.js";
import { AssistantMaintenance } from "../../server/features/assistants/assistant-maintenance.js";
import { AssistantStore } from "../../server/features/assistants/assistant-store.js";
import { RequestLedger } from "../../server/features/assistants/request-ledger.js";
import { AssistantConfig } from "../../server/features/assistants/assistant-config.js";
import { NativeMemory } from "../../server/features/assistants/native-memory.js";
import { DreamingBackups } from "../../server/features/assistants/dreaming-backups.js";
import { DreamingService } from "../../server/features/assistants/dreaming-service.js";
import { DreamingSettings } from "../../server/features/assistants/dreaming-settings.js";
import { provisionTeamPlugin } from "../../server/features/assistants/team-plugin-install.js";
import { readJSON, writePrivate } from "../../server/lib/storage.js";
import { assistantRoutineModel } from "../helpers/assistant-routine-model.js";
import { createGatewaySession } from "../../server/features/assistants/runtimes/openclaw/session-create.js";
import { testPhases } from "../helpers/test-phases.js";
import { runtimeFor } from "../../server/features/assistants/runtimes/runtime-for.js";

const previousRoot = process.env.AGENTPIER_ASSISTANT_PREVIOUS_RUNTIME;
const candidateRoot = process.env.AGENTPIER_ASSISTANT_UPDATE_RUNTIME;
function descriptor(root) {
  const manifest = readJSON(path.join(root, "app/node_modules/openclaw/package.json"));
  return {
    version: manifest.version,
    nodePath: path.join(root, "node/bin/node"),
    entryPath: path.join(root, "app/node_modules/openclaw/openclaw.mjs"),
  };
}
// Every agent's own OpenClaw database in the runtime's state directory.
const agentDatabases = (paths) => {
  const agents = path.join(paths.state, "agents");
  return fs
    .readdirSync(agents)
    .map((id) => path.join(agents, id, "agent", "openclaw-agent.sqlite"))
    .filter((file) => fs.existsSync(file));
};
// The agent database schema of the rollback target and the pin.
const agentSchemas = { "2026.12.18": 48, "2026.12.26": 48 };
const schemas = (paths) =>
  Object.fromEntries(
    agentDatabases(paths).map((file) => {
      const db = new DatabaseSync(file, { readOnly: true });
      try {
        return [file, db.prepare("PRAGMA user_version").get().user_version];
      } finally {
        db.close();
      }
    }),
  );
// What Doctor keeps for its own recovery: none of it may outlive an activation.
const doctorLeftovers = (paths) => [
  ...[...agentDatabases(paths).map(path.dirname), path.join(paths.state, "state")]
    .filter((folder) => fs.existsSync(folder))
    .flatMap((folder) =>
      fs.readdirSync(folder).filter((name) => name.includes(".pre-startup-migration-")),
    ),
  ...(fs.existsSync(`${paths.state}.update-captures`) ? ["state.update-captures"] : []),
];
// An agent that dreamed: the notes memory-core's sweep leaves in its workspace (the
// update keeps them) and its machine files (the candidate deletes them).
const dreamingOn = { enabled: true, hour: 3, timeZone: "Europe/Berlin" };
// 03:00 in Berlin of the day after tomorrow: no night this test runs in.
const nightAfter = new Date(
  Math.ceil(Date.now() / 86400000 + 1) * 86400000 + 2 * 3600000,
);
const dreamNotes = {
  "DREAMS.md": "# Dream Diary\n\nCROSS_VERSION_DREAM\n",
  "memory/dreaming/light/2026-12-30.md": "# Light Sleep\n\n- Orchids.\n",
};
// Doctor deletes only what has the sweep's own format.
const dreamMachineFile = "memory/.dreams/session-corpus/2026-12-30.txt";
const dreamMachineText = "[main/sessions/chat.jsonl#L1] User: I water the orchids.\n";
const variants = {
  upgrade: "activation retains memory, schedules, history and receipts",
  reject: "validation failure restores previous runtime and state",
  legacyRoster: "activation canonicalizes a legacy agents.list roster",
  authRefresh: "activation admits every agent despite a login reload once ready",
};
for (const [variant, title] of Object.entries(variants))
  test(
    `native cross-version ${title}`,
    { skip: !previousRoot || !candidateRoot, timeout: 180000 },
    async (t) => {
      const phase = testPhases(t);
      const rejectCandidate = variant === "reject";
      const dataDir = fs.mkdtempSync(
        path.join(os.tmpdir(), "assistant-version-contract-"),
      );
      const previous = descriptor(previousRoot),
        candidate = descriptor(candidateRoot);
      assert.notEqual(
        previous.version,
        candidate.version,
        "requires two actual package versions",
      );
      const store = new AssistantStore({ dataDir }),
        ledger = new RequestLedger(store.db);
      const model = await assistantRoutineModel();
      // The owner's switch, on before the update as her install holds it.
      const settings = new DreamingSettings({ dataDir });
      settings.save(dreamingOn, settings.get().revision);
      let runtime;
      // Also when the test times out: node:test starts the next test while a
      // timed-out body still runs, and its Gateway would compete with the next one.
      t.after(async () => {
        try {
          await runtime?.close();
        } finally {
          settings.close();
          store.close();
          await model.close();
          fs.rmSync(dataDir, { recursive: true, force: true });
        }
      });
      runtime = new RuntimeSupervisor({
        dataDir,
        install: async () => readJSON(path.join(runtime.paths.root, "runtime.json")),
      });
      const selection = path.join(runtime.paths.root, "runtime.json");
      writePrivate(selection, previous);
      const a = store.createAssistant({
        name: "Version fixture",
        model: { connectionId: "fixture", modelId: "fixture-model" },
        capabilities: { memory: true, reminders: true },
      });
      const assistants = {
        store,
        ledger,
        runtime,
        locks: new Map(),
        maintenance: false,
        changed() {},
        admit: (fn) => Promise.resolve().then(fn),
        requireReady() {
          assert.ok(runtime.client?.ready);
        },
        reconcile: async () => {},
      };
      runtime.maintenance = () => assistants.maintenance;
      runtime.teamConfiguration = async (installed) => ({
        directory: provisionTeamPlugin({
          paths: runtime.paths,
          runtimeVersion: installed.version,
        }).directory,
        connection: { url: "http://127.0.0.1:1", token: "fixture" },
        native: { token: "fixture-webhook" },
        hostMaxConcurrent: 4,
        profiles: store.listAssistants(),
        // Only the rollback target still dreams itself.
        dreaming: assistants.dreaming.compiled(installed.version),
      });
      assistants.dreaming = new DreamingService({ settings, assistants });
      const { agentDreams } = new DreamingBackups({ settings, assistants });
      phase(`start ${previous.version}`);
      await runtime.start();
      phase("apply the configuration");
      assistants.config = new AssistantConfig({
        runtime,
        store,
        workspaces: runtime.paths.workspaces,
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
                  maxTokens: 4096,
                },
              ],
            },
            release() {},
          }),
        },
      });
      assistants.config.nativeReady = () => true;
      await assistants.config.apply(a.id);
      const memory = new NativeMemory(assistants),
        note = await memory.read(a.id, "MEMORY.md");
      await memory.write(a.id, {
        name: "MEMORY.md",
        content: "CROSS_VERSION_NOTE_4729",
        ...(note.missing ? { expectedMissing: true } : { expectedHash: note.hash }),
      });
      assert.deepEqual(agentDreams.due(nightAfter), [], "OpenClaw dreams for it");
      const workspace = path.join(runtime.paths.workspaces, a.id);
      for (const [name, text] of Object.entries({
        ...dreamNotes,
        [dreamMachineFile]: dreamMachineText,
      })) {
        fs.mkdirSync(path.dirname(path.join(workspace, name)), { recursive: true });
        fs.writeFileSync(path.join(workspace, name), text);
      }
      phase("model turn");
      const chat = await createGatewaySession(runtime.client, {
        agentId: a.runtimeAgentId,
      });
      const conversation = store.saveConversation({
        assistantId: a.id,
        runtimeSessionKey: chat.key,
      });
      const input = {
        clientRequestId: "cross-version-turn",
        text: "CROSS_VERSION_HISTORY_4729",
      };
      const request = ledger.accept(conversation.id, input),
        attempt = ledger.recordAttempt(request.id);
      const sent = await runtime.client.call("sessions.send", {
        key: chat.key,
        message: input.text,
        idempotencyKey: attempt.id,
      });
      const result = await runtime.client.call(
        "agent.wait",
        { runId: sent.runId, timeoutMs: 45000 },
        { timeoutMs: 50000 },
      );
      assert.equal(result.status, "ok");
      ledger.transition(attempt.id, "accepted", { runtimeRunId: sent.runId });
      ledger.transition(attempt.id, "completed");
      const job = await runtime.client.call("cron.add", {
        name: "Version schedule",
        enabled: false,
        deleteAfterRun: false,
        schedule: { kind: "cron", expr: "0 9 * * *", tz: "Europe/Berlin" },
        sessionTarget: "main",
        wakeMode: "next-heartbeat",
        payload: { kind: "systemEvent", text: "CROSS_VERSION_SCHEDULE" },
      });
      if (variant === "legacyRoster") {
        phase("restart with a legacy roster");
        // An older install persisted the roster as an `agents.list` array with a
        // `default` marker and without explicit ownership.
        await runtime.stop();
        const c = readJSON(runtime.paths.config);
        c.agents.list = Object.entries(c.agents.entries).map(([id, e]) => ({
          id,
          ...e,
          ...(id === "main" && { default: true }),
        }));
        delete c.agents.entries;
        delete c.agents.ownership;
        delete c.agents.defaults?.systemAgent;
        delete c.talk;
        writePrivate(runtime.paths.config, c);
        await runtime.start();
      }
      const callsBefore = model.requests.length;
      const services = {
        assistants,
        assistantRuntime: runtime,
        assistantChannels: {
          pause: async () => {},
          resume() {},
          store: { list: () => [] },
        },
        assistantReminders: {
          webhook: { jobs: new Set() },
          hasRunning: async () => false,
        },
      };
      const maintenance = new AssistantMaintenance(services),
        validate = maintenance.validate.bind(maintenance);
      let candidateObserved = false;
      maintenance.validate = async () => {
        await validate();
        if (runtime.status().version === candidate.version) {
          candidateObserved = true;
          if (rejectCandidate) {
            const current = await runtime.client.call("agents.files.get", {
              agentId: a.runtimeAgentId,
              name: "MEMORY.md",
            });
            await runtime.client.call("agents.files.set", {
              agentId: a.runtimeAgentId,
              name: "MEMORY.md",
              content: "CANDIDATE_MUTATION",
              expectedHash: current.file.hash,
            });
            throw Error("Injected candidate validation failure");
          }
        }
      };
      const updates = new RuntimeUpdates({
        dataDir,
        runtime,
        maintenance,
        stage: async () => candidate,
      });
      // AgentPier reloads OpenClaw's logins once a Gateway is ready (assistant-graph.js
      // afterReady). After the Doctor migration the candidate publishes each agent once
      // it listens, and on 2026.11.3 a models.authRefresh meanwhile left the agent being
      // published degraded: the reload waits for admission (openclaw-models.js), and
      // OpenClaw retries such a publication since 2026.11.6.
      const reloads = [];
      if (variant === "authRefresh")
        runtime.afterReady = async () => {
          reloads.push(runtimeFor(null, runtime).models.reload());
        };
      phase("stage");
      await updates.stage();
      assert.equal(runtime.status().version, previous.version);
      const previousSchemas = schemas(runtime.paths);
      phase(`activate ${candidate.version}`);
      if (rejectCandidate)
        await assert.rejects(updates.activate(), { code: "UPDATE_ROLLED_BACK" });
      else await updates.activate();
      assert.equal(candidateObserved, true);
      assert.equal(updates.status().phase, rejectCandidate ? "rolled_back" : "complete");
      const expected = rejectCandidate ? previous : candidate;
      assert.equal(runtime.status().version, expected.version);
      assert.equal(readJSON(selection).version, expected.version);
      assert.equal(assistants.maintenance, false);
      phase("restart");
      await runtime.restart();
      phase("check the retained state");
      assert.equal(runtime.status().version, expected.version);
      const restored = await runtime.client.call("agents.files.get", {
        agentId: a.runtimeAgentId,
        name: "MEMORY.md",
      });
      assert.equal(restored.file.content, "CROSS_VERSION_NOTE_4729");
      const jobs = await runtime.client.call("cron.list", {
        includeDisabled: true,
        limit: 200,
      });
      const retained = jobs.jobs.find((j) => j.id === job.id);
      assert.equal(retained.enabled, false);
      assert.equal(retained.schedule.tz, "Europe/Berlin");
      // OpenClaw 2026.12.26 has no dreaming: its job goes, what it wrote stays. A
      // rollback has the job again, and the workspace as the snapshot took it.
      const dreaming = jobs.jobs.filter(
        (j) => j.declarationKey === "memory-core:memory-dreaming-promotion",
      );
      assert.equal(dreaming.length, rejectCandidate ? 1 : 0);
      for (const [name, text] of Object.entries(dreamNotes))
        assert.equal(fs.readFileSync(path.join(workspace, name), "utf8"), text, name);
      const machine = fs.existsSync(path.join(workspace, dreamMachineFile));
      assert.equal(machine, rejectCandidate, "deleted, or restored with the snapshot");
      const history = await runtime.client.call("chat.history", {
        sessionKey: chat.key,
        limit: 50,
      });
      assert.ok(JSON.stringify(history.messages).includes(input.text));
      assert.ok(JSON.stringify(history.messages).includes("A useful assistant reply."));
      // OpenClaw 2026.12.26 keeps the agent database schema 48 of 2026.12.18. A pin that
      // raises it changes the map above: a committed activation must have migrated.
      if (!rejectCandidate) {
        const files = agentDatabases(runtime.paths);
        assert.ok(
          files.some((file) =>
            file.includes(`${path.sep}${a.runtimeAgentId}${path.sep}`),
          ),
          `the fixture agent's database is among ${files}`,
        );
        for (const file of files) {
          const db = new DatabaseSync(file, { readOnly: true });
          try {
            assert.equal(
              db.prepare("PRAGMA user_version").get().user_version,
              agentSchemas[candidate.version],
              file,
            );
          } finally {
            db.close();
          }
          // Doctor's migration keeps them private and leaves no plain copies.
          for (const copy of [file, `${file}-wal`, `${file}-shm`])
            if (fs.existsSync(copy))
              assert.equal(fs.statSync(copy).mode & 0o077, 0, copy);
          const folder = fs.readdirSync(path.dirname(file));
          assert.equal(folder.filter((name) => name.endsWith(".bak")).length, 0);
        }
        assert.equal(fs.existsSync(`${runtime.paths.state}.update-captures`), false);
      }
      if (rejectCandidate) {
        // The rollback after Doctor's run restores the previous schema and leaves
        // none of Doctor's copies behind.
        assert.deepEqual(schemas(runtime.paths), previousSchemas);
        for (const version of Object.values(previousSchemas))
          assert.equal(version, agentSchemas[previous.version]);
        assert.deepEqual(doctorLeftovers(runtime.paths), []);
      }
      // Doctor never sees the provider key; openclaw.json keeps it either way.
      assert.equal(
        readJSON(runtime.paths.config).models.providers.fixture.apiKey,
        "fixture-key",
      );
      assert.equal(ledger.getAttempt(attempt.id).state, "completed");
      assert.equal(ledger.requests(conversation.id).length, 1);
      assert.equal(
        model.requests.length,
        callsBefore,
        "upgrade, rollback and restart must not replay model turns",
      );
      // The switch needs nothing of the owner: OpenClaw's sweep is over, AgentPier's own
      // dream takes the agent from the next night on. After a rollback OpenClaw has it.
      assert.equal(settings.get().enabled, true);
      assert.deepEqual(
        agentDreams.due(nightAfter).map((agent) => agent.id),
        rejectCandidate ? [] : [a.id],
      );
      if (variant === "upgrade") {
        phase("dream");
        const note = path.join(workspace, "memory", "2026-12-31.md");
        fs.writeFileSync(note, "- The orchids moved.\n");
        const evening = new Date(nightAfter.getTime() - 3600000);
        fs.utimesSync(note, evening, evening);
        model.reply = JSON.stringify({
          "MEMORY.md": [{ text: "The orchids moved." }],
          summary: "Added the move.",
        });
        const [entry] = await agentDreams.tick(nightAfter);
        assert.equal(entry.outcome, "applied", JSON.stringify(entry));
        assert.equal(
          (await memory.read(a.id, "MEMORY.md")).content,
          "CROSS_VERSION_NOTE_4729\n\nThe orchids moved.\n",
        );
      }
      if (variant === "authRefresh") {
        assert.ok(reloads.length >= 2, "the candidate and the restart reloaded");
        await Promise.all(reloads);
        const listed = await runtime.client.call("agents.list", {});
        assert.deepEqual(
          (listed.agents || []).filter((agent) => agent.admissionRefusal),
          [],
        );
      }
      if (variant === "legacyRoster") {
        const config = readJSON(runtime.paths.config);
        assert.equal(config.agents.list, undefined);
        for (const id of ["main", a.runtimeAgentId]) {
          assert.ok(config.agents.entries[id], `roster keeps ${id}`);
          assert.equal(config.agents.entries[id].default, undefined);
        }
        assert.equal(config.agents.ownership, "explicit");
        assert.equal(config.agents.defaults.systemAgent.agentId, "main");
        assert.equal(config.talk.agentId, "main");
        const listed = await runtime.client.call("agents.list", {});
        const ids = (listed.agents || []).map((agent) => agent.id);
        assert.ok(ids.includes("main"), `agents.list returns main: ${ids}`);
        assert.ok(ids.includes(a.runtimeAgentId), `agents.list returns ${ids}`);
      }
    },
  );
