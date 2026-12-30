import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import fs from "node:fs/promises";
import path from "node:path";
import { randomUUID } from "node:crypto";
import { applicationFixture } from "../helpers/application.js";
import { serverMessages } from "../../server/lib/i18n/de.js";
import { hangGuard } from "../helpers/hang-guard.js";
import { fixtureCliVersion } from "../helpers/cli-version-fixture.js";

// A turn ends after four Node.js processes started one after another (launcher, group
// keeper, its watchdog, the CLI), the owned group's 1 s TERM grace and tmux reaping the
// pane. A loaded host stretches every start, so a wall-clock budget per turn measured
// the host, not the turn. The wait follows the turn instead: a session that is gone or
// failed returns at once and fails the "completed" assertions; one that never ends
// fails on the test's hang guard.
async function ended(driver, identity) {
  for (;;) {
    const result = await driver.inspect(identity);
    if (result.status !== "running") return result;
    await new Promise((r) => setTimeout(r, 25));
  }
}
// What OpenCode 2.7.0 printed for one turn with a shell call, under the turn's id.
const recorded = readFileSync(
  new URL("../fixtures/opencode2/run-tool.jsonl", import.meta.url),
  "utf8",
);
const recordedRun = (nativeId) =>
  recorded
    .trim()
    .split("\n")
    .map((line) => line.replaceAll(JSON.parse(line).sessionID, nativeId));
function assertAutonomous(tool, args) {
  if (tool === "codex") {
    assert.ok(args.includes("--dangerously-bypass-approvals-and-sandbox"));
    assert.ok(args.includes("--dangerously-bypass-hook-trust"));
  } else if (tool === "claude") {
    assert.equal(args[args.indexOf("--permission-mode") + 1], "bypassPermissions");
  } else assert.ok(args.includes("--auto"));
}
for (const providerId of [null, "openrouter", "zai", "zai-coding-plan"])
  for (const [tool, mode, prefix] of [
    ["codex", "never", "exec"],
    ["claude", "acceptEdits", "--print"],
    ["opencode", "ask", "run"],
  ])
    test(
      `${providerId || "native"}/${tool} pipeline uses normal account lifecycle and exact native resume across real owned tmux turns`,
      hangGuard,
      async (t) => {
        const app = await applicationFixture(t),
          application = app.application;
        const account = application.accounts.create({ name: `Fixture ${tool}`, tool });
        const cli = path.join(app.root, `synthetic-${tool}.cjs`),
          capture = path.join(app.root, `${tool}-argv.json`),
          nativeId = randomUUID();
        await fs.writeFile(
          cli,
          `#!${process.execPath}\nconst fs=require('node:fs');const args=process.argv.slice(2);if(args.includes('--version')){console.log('2.1.340');process.exit(0)}let prompt='';process.stdin.on('data',c=>prompt+=c);process.stdin.on('end',()=>{fs.writeFileSync(${JSON.stringify(capture)},JSON.stringify({args,prompt,memory:!!process.env.AGENTPIER_MEMORY_CAPABILITY_FILE,keyRotated:Object.values(process.env).includes("synthetic-rotated-key")}));if(${JSON.stringify(tool)}==='opencode'){for(const line of ${JSON.stringify(recordedRun(nativeId))})console.log(line);return;}const event=${JSON.stringify(tool)}==='codex'?{type:'thread.started',thread_id:${JSON.stringify(nativeId)}}:{type:'system',session_id:${JSON.stringify(nativeId)}};console.log(JSON.stringify(event));console.log(JSON.stringify(${JSON.stringify(tool)}==='codex'?{type:'turn.completed',usage:{input_tokens:12,output_tokens:3}}:{type:'result',session_id:${JSON.stringify(nativeId)},is_error:false,usage:{input_tokens:12,output_tokens:3}}));});`,
          { mode: 0o700 },
        );
        const command = application.accounts.command.bind(application.accounts);
        // The launch gets the version handed in and does not ask the fixture for it.
        application.accounts.command = (id, _binaries, login, launchMode, options) =>
          command(id, { [tool]: cli }, login, launchMode, {
            ...options,
            cliVersion: fixtureCliVersion(tool),
          });
        const connection = providerId
          ? application.providerConnections.create({
              name: "Pipeline connection",
              providerId,
              apiKey: "synthetic-first-key",
              ...(providerId !== "openrouter" ? { responsesAccess: true } : {}),
            })
          : null;
        const modelId = providerId
          ? application.providerCatalog.list({ providerId, tool })[0].modelId
          : "";
        let profile = {
          id: "fixture",
          name: "Fixture",
          enabled: true,
          accountSnapshot: { id: account.id, tool, kind: account.kind },
          config: {
            accountId: account.id,
            cliTool: tool,
            ...(connection ? { providerConnectionId: connection.id } : {}),
            models: { available: [modelId], default: modelId },
            prompts: { role: "Role retained", kickoff: "Task", params: [] },
            permissions: { mode },
            run: { autonomous: true },
          },
        };
        const saved = application.pipelineDefinitions.saveProfile(profile);
        const pipeline = application.pipelineDefinitions.savePipeline({
          name: "Fixture",
          graph: {
            entry: "work",
            nodes: [{ id: "work", kind: "profile", profileId: saved.id }],
            edges: [],
          },
        });
        profile = application.pipelineDefinitions.snapshot(pipeline.id).profiles[
          saved.id
        ];
        const identity = {
          runId: randomUUID(),
          nodeId: "work",
          attemptId: randomUUID(),
          turnId: randomUUID(),
          sessionId: randomUUID(),
        };
        await application.pipelineDriver.start({
          ...identity,
          profileSnapshot: profile,
          cwd: app.project,
          prompt: "First task",
          kind: "kickoff",
        });
        const first = await ended(application.pipelineDriver, identity);
        assert.equal(first.status, "completed");
        assert.equal(first.exitCode, 0);
        assert.equal(first.nativeId, nativeId);
        assert.equal(first.quiesced, true);
        assert.equal(first.quiescenceScope, "owned-process-group");
        if (tool === "opencode")
          assert.deepEqual(first.usage, { inputTokens: 24, outputTokens: 6 });
        const session = await application.sessions.get(identity.sessionId);
        assert.equal(session.memory.enabled, true);
        assert.equal(session.pipeline.turnId, identity.turnId);
        // A headless pipeline turn gets no chat attachment grant: no chat UI
        // will ever attach to it, and the flag must never reach a native argv.
        assert.equal(session.attachments, undefined);
        assert.equal(
          await fs
            .access(
              path.join(app.dataDir, "chat-attachments", session.accountId, session.id),
            )
            .then(
              () => true,
              () => false,
            ),
          false,
        );
        const argv = JSON.parse(await fs.readFile(capture, "utf8"));
        assert.equal(argv.args[0], prefix);
        assertAutonomous(tool, argv.args);
        assert.equal(argv.args.includes("--add-dir"), false);
        if (tool === "claude") assert.equal(argv.args.includes("--settings"), false);
        assert.match(argv.prompt, /Role retained/);
        const binding = JSON.parse(
          await fs.readFile(
            path.join(app.dataDir, "chat", `${identity.sessionId}.binding.json`),
            "utf8",
          ),
        );
        assert.equal(binding.providerSessionId, nativeId);
        if (connection) {
          assert.equal(session.access.providerConnectionId, connection.id);
          assert.equal(session.access.sourceAccountId, account.id);
          assert.equal(session.provider.requestedModelId, modelId);
          assert.equal(
            session.provider.contextTokens,
            application.providerCatalog.get(providerId, modelId, { tool }).contextTokens,
          );
          assert.notEqual(session.accountId, account.id);
          await assert.rejects(
            fs.access(
              path.join(application.accounts.profile(session.accountId), "secret.json"),
            ),
          );
          application.providerConnections.update(connection.id, {
            apiKey: "synthetic-rotated-key",
            name: "Renamed connection",
          });
          const replacement = application.providerConnections.create({
            name: "Other",
            providerId,
            apiKey: "synthetic-other-key",
            ...(providerId !== "openrouter" ? { responsesAccess: true } : {}),
          });
          application.pipelineDefinitions.saveProfile(
            {
              ...saved,
              expectedRevision: saved.revision,
              config: { ...saved.config, providerConnectionId: replacement.id },
            },
            saved.id,
          );
        }
        if (providerId === "openrouter") {
          application.providerCatalog.fetch = async () =>
            new Response(
              JSON.stringify({
                data: [
                  {
                    id: modelId,
                    name: "Refreshed fixture",
                    context_length: 128000,
                    top_provider: { context_length: 64000, max_completion_tokens: 8000 },
                    architecture: {
                      input_modalities: ["text"],
                      output_modalities: ["text"],
                    },
                    supported_parameters: ["tools"],
                  },
                ],
              }),
            );
          await application.providerCatalog.refresh(providerId);
        }
        const next = { ...identity, turnId: randomUUID(), sessionId: randomUUID() };
        await application.pipelineDriver.start({
          ...next,
          profileSnapshot: profile,
          cwd: app.project,
          prompt: "Follow-up",
          kind: "gate-feedback",
          resumeNativeId: nativeId,
        });
        assert.equal((await ended(application.pipelineDriver, next)).status, "completed");
        const resumed = JSON.parse(await fs.readFile(capture, "utf8"));
        assertAutonomous(tool, resumed.args);
        assert.equal(resumed.args.includes(nativeId), true);
        assert.equal(resumed.args.includes("--continue"), false);
        if (tool === "claude") {
          assert.equal(resumed.args.includes("--session-id"), false);
          assert.equal(resumed.args.includes("--fork-session"), false);
        }
        if (connection) {
          const resumedSession = await application.sessions.get(next.sessionId);
          assert.equal(
            resumedSession.accountId,
            session.accountId,
            "rotation and profile editing preserve native history identity",
          );
          assert.equal(resumedSession.access.providerConnectionId, connection.id);
          assert.equal(
            resumed.keyRotated,
            true,
            "native process reads the rotated central credential",
          );
          assert.equal(resumedSession.provider.requestedModelId, modelId);
          if (providerId === "openrouter") {
            assert.equal(resumedSession.provider.contextTokens, 128000);
            assert.equal(resumedSession.provider.routingContextTokens, 64000);
            assert.notEqual(
              session.provider.contextTokens,
              resumedSession.provider.contextTokens,
            );
          }
          application.providerConnections.remove(connection.id);
          await assert.rejects(
            application.pipelineDriver.start({
              ...next,
              sessionId: randomUUID(),
              profileSnapshot: profile,
              cwd: app.project,
              prompt: "Deleted connection",
              resumeNativeId: nativeId,
            }),
            { message: serverMessages.providers.connectionNotFound },
          );
          assert.equal(
            application.accounts.get(session.accountId).id,
            session.accountId,
            "connection removal retains history profile",
          );
        }
        const screen = await application.sessions.screen(next.sessionId);
        assert.match(screen, new RegExp(nativeId));
      },
    );
