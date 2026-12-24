import test from "node:test";
import { contractTimeout } from "../helpers/contract-timeout.js";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { GuardedRuntimeSupervisor as RuntimeSupervisor } from "../helpers/process-guard.js";
import { AssistantStore } from "../../server/features/assistants/assistant-store.js";
import { AssistantConfig } from "../../server/features/assistants/assistant-config.js";
import { AssistantModels } from "../../server/features/assistants/assistant-models.js";
import { ProviderConnections } from "../../server/features/providers/provider-connections.js";
import { runtimeManifest } from "../../server/features/assistants/runtimes/openclaw/runtime-manifest.js";
import { assistantProviderServer } from "../helpers/assistant-provider-server.js";
import { createGatewaySession } from "../../server/features/assistants/runtimes/openclaw/session-create.js";
import { GATEWAY_OWNER_NAME } from "../../server/features/assistants/runtimes/openclaw/gateway-owner-name.js";

// The name OpenClaw 2026.12.18 reads for the Gateway owner's profile (its
// host-account-name.ts): the account's full name, unless it is empty or equals the
// login. Read at run time and never printed: a failure names only which value leaked.
function hostAccountName() {
  const { username } = os.userInfo();
  const read = (command, args) => {
    try {
      return execFileSync(command, args, { encoding: "utf8", timeout: 2000 });
    } catch {
      return "";
    }
  };
  const named = (value) => {
    const name = String(value ?? "").trim();
    return name && name.toLowerCase() !== username.toLowerCase() ? name : null;
  };
  if (process.platform === "darwin")
    return (
      named(read("/usr/bin/id", ["-F"])) ||
      named(
        read("/usr/bin/dscl", [".", "-read", `/Users/${username}`, "RealName"]).replace(
          /^RealName:\s*/u,
          "",
        ),
      )
    );
  let passwd = read("getent", ["passwd", username]);
  try {
    passwd ||= fs.readFileSync("/etc/passwd", "utf8");
  } catch {
    /* No account database to read: the Gateway finds no name either. */
  }
  const entry = passwd.split("\n").find((line) => line.split(":", 1)[0] === username);
  return named(entry?.split(":")[4]?.split(",", 1)[0]);
}
function* texts(value) {
  if (typeof value === "string") yield value;
  else if (value && typeof value === "object")
    for (const item of Object.values(value)) yield* texts(item);
}
// Every name a request tells the model about who sent the turn or asked for it.
function senderNames(input) {
  const names = [];
  for (const text of texts(input))
    for (const [, name] of text.matchAll(
      /"(?:sender|requester_profile)":\{[^{}]*?"(?:name|display_name)":("(?:[^"\\]|\\.)*")/g,
    ))
      names.push(JSON.parse(name));
  return names;
}

// Reuse only immutable app/node binaries. Every state, account and config path is
// freshly generated; this test never opens an installed runtime's user data.
const installed = process.env.AGENTPIER_ASSISTANT_PROVIDER_RUNTIME;
test(
  "pinned Gateway never tells the model the name of the operating system account",
  { skip: !installed, timeout: contractTimeout(300000) },
  async (t) => {
    assert.ok(path.isAbsolute(installed));
    assert.equal(
      JSON.parse(
        fs.readFileSync(
          path.join(installed, "app/node_modules/openclaw/package.json"),
          "utf8",
        ),
      ).version,
      runtimeManifest.version,
    );
    const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), "assistant-owner-name-"));
    const runtime = new RuntimeSupervisor({
      dataDir,
      install: async () => ({
        version: runtimeManifest.version,
        nodePath: path.join(installed, "node/bin/node"),
        entryPath: path.join(installed, "app/node_modules/openclaw/openclaw.mjs"),
      }),
    });
    const store = new AssistantStore({ dataDir });
    const server = await assistantProviderServer();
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
    const config = new AssistantConfig({
      runtime,
      models,
      store,
      workspaces: runtime.paths.workspaces,
    });
    const connection = connections.create({
      providerId: "endpoint",
      name: "owner-name",
      endpoint: {
        preset: "custom",
        openaiBaseUrl: `${server.origin}/v1`,
        authHeader: null,
        protocols: { messages: false, responses: false, chatCompletions: true },
        models: [
          {
            modelId: "owner-name-model",
            source: "manual",
            contextTokens: 32768,
            outputTokens: 4096,
          },
        ],
      },
    });
    const assistant = store.createAssistant({
      name: "Owner name",
      instructions: "Reply briefly.",
      model: { connectionId: connection.id, modelId: "owner-name-model" },
    });
    const hostName = hostAccountName();
    // A runner's account often has no full name of its own; an installation that
    // ran 2026.12.18 before this fix is then simulated with this one.
    const storedName = "Quentin Hostaccount-Fixture";
    const owner = async () => (await runtime.client.call("users.self", {})).profile;
    // Compared, not shown: a failure must not print the account's name into a log.
    const assertOwnerName = async (expected, label) =>
      assert.equal(
        (await owner()).displayName === expected,
        true,
        `${label}: the owner profile has another display name`,
      );
    // One turn through the Gateway; returns what the model was sent for it.
    const turn = async () => {
      await config.apply(assistant.id);
      const chat = await createGatewaySession(runtime.client, {
        agentId: assistant.runtimeAgentId,
      });
      const offset = server.requests.length;
      const sent = await runtime.client.call("sessions.send", {
        key: chat.key,
        message: "Say hello.",
        idempotencyKey: crypto.randomUUID(),
      });
      const result = await runtime.client.call(
        "agent.wait",
        { runId: sent.runId, timeoutMs: 45000 },
        { timeoutMs: 50000 },
      );
      assert.equal(result.status, "ok", JSON.stringify(result));
      const requests = server.requests.slice(offset);
      assert.ok(requests.length > 0, "the turn reached the model");
      return requests.map(({ input }) => input);
    };
    const assertNoAccountName = (inputs, label) => {
      for (const input of inputs) {
        const sent = JSON.stringify(input);
        // `includes` on the JSON text: a name with quotes or non-ASCII letters is
        // compared in its escaped form as well.
        for (const [kind, name] of [
          ["the host account's name", hostName],
          ["the stored profile name", storedName],
        ])
          if (name)
            assert.equal(
              sent.includes(name) || sent.includes(JSON.stringify(name).slice(1, -1)),
              false,
              `${label}: the model request holds ${kind}`,
            );
        const foreign = senderNames(input).filter((name) => name !== GATEWAY_OWNER_NAME);
        assert.equal(
          foreign.length,
          0,
          `${label}: the model request names ${foreign.length} sender(s) other than AgentPier's name`,
        );
      }
      // 2026.12.18 names the sender in every turn: the check above saw that block.
      assert.ok(
        inputs.some((input) => senderNames(input).includes(GATEWAY_OWNER_NAME)),
        `${label}: the turn carries AgentPier's name for the sender`,
      );
    };

    await t.test("fresh state", async () => {
      await runtime.start();
      // Whatever the Gateway stored at its start or at our connection is replaced
      // before the client is ready, so before any turn.
      assertNoAccountName(await turn(), "fresh state");
      await assertOwnerName(GATEWAY_OWNER_NAME, "fresh state");
    });

    await t.test("state that already stores a name", async () => {
      const { id } = await owner();
      await runtime.client.call("users.setDisplayName", {
        profileId: id,
        displayName: storedName,
      });
      await assertOwnerName(storedName, "seeded");
      await runtime.stop();
      await runtime.start();
      assertNoAccountName(await turn(), "stored name");
      await assertOwnerName(GATEWAY_OWNER_NAME, "stored name");
      // The name is AgentPier's: nothing is written again while it stands.
      const before = (await owner()).updatedAt;
      runtime.client.close();
      await runtime.client.connect();
      await assertOwnerName(GATEWAY_OWNER_NAME, "reconnected");
      assert.equal((await owner()).updatedAt, before);
    });
  },
);
