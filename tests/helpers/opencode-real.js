// A real OpenCode 2 in a disposable home with a scripted model. The binary comes from
// AGENTPIER_TEST_OPENCODE. The home, the XDG folders and the stubs for browser and
// keychain are those of the CLI contract tests (cli-contract.js); the model is a
// loopback Chat Completions stand-in in the test process, configured through
// OPENCODE_CONFIG_CONTENT. Never start a one-shot command without `--standalone`: it
// would start OpenCode's per-user background service.
import fs from "node:fs";
import http from "node:http";
import path from "node:path";
import { spawn, spawnSync } from "node:child_process";
import { once } from "node:events";
import { randomBytes } from "node:crypto";
import { openCodeClient } from "../../server/features/clis/opencode/server-client.js";
import { parseCliVersion } from "../../server/features/tools/cli-version.js";
import { isolatedHome } from "./cli-contract.js";
import { guardProcess } from "./process-guard.js";
import { freePort } from "./ssh-openssh-fixture.js";

export const MODEL = { providerID: "spike", id: "spike-model" };
export const OTHER_MODEL = { providerID: "spike", id: "other-model" };
/** The variant `OTHER_MODEL` has. */
export const VARIANT = "high";
const SLOW_MS = 6000;
/** The pieces a prompt with `STREAM` is answered in, one every `STREAM_STEP_MS`. */
export const STREAM_PARTS = Array.from({ length: 12 }, (_, i) => `part${i + 1} `);
const STREAM_STEP_MS = 250;

const textOf = (message) =>
  typeof message?.content === "string"
    ? message.content
    : (message?.content ?? []).map((part) => part.text ?? "").join("");

/**
 * The scripted provider. The last message steers it: a user text `TOOL:<name> <json>`
 * answers with that tool call (only where tools are offered, so a title request does
 * not call one), a user text with `SLOW` waits 6 s, one with `STREAM` is answered bit by
 * bit (`STREAM_PARTS`), a tool result answers `TOOL-DONE`, anything else `SPIKE-OK`. `requests` records every completion asked.
 */
async function scriptedProvider() {
  const requests = [];
  let calls = 0;
  const server = http.createServer(async (req, res) => {
    const chunks = [];
    for await (const chunk of req) chunks.push(chunk);
    const body = JSON.parse(Buffer.concat(chunks).toString("utf8") || "{}");
    if (req.url.endsWith("/models")) {
      res.writeHead(200, { "content-type": "application/json" });
      return res.end(
        JSON.stringify({ object: "list", data: [{ id: MODEL.id, object: "model" }] }),
      );
    }
    const last = body.messages?.at(-1);
    const text = textOf(last);
    const tools = (body.tools ?? []).map((tool) => tool.function?.name);
    const { authorization } = req.headers;
    const messages = (body.messages ?? []).map((message) => ({
      role: message.role,
      text: textOf(message),
    }));
    const { model } = body;
    requests.push({ model, role: last?.role, text, messages, tools, authorization });
    const frame = (value) =>
      res.write(
        `data: ${JSON.stringify({
          id: "chatcmpl-spike",
          object: "chat.completion.chunk",
          created: 1,
          model: body.model,
          ...value,
        })}\n\n`,
      );
    const choice = (delta, finish = null) =>
      frame({ choices: [{ index: 0, delta, finish_reason: finish }] });
    res.writeHead(200, { "content-type": "text/event-stream" });
    choice({ role: "assistant", content: "" });
    const asked = last?.role === "user";
    if (asked && text.includes("SLOW"))
      await new Promise((resolve) => setTimeout(resolve, SLOW_MS).unref());
    const tool = asked && tools.length && /TOOL:(\S+)\s*(.*)$/s.exec(text);
    if (tool) {
      const call = { name: tool[1], arguments: tool[2] || "{}" };
      choice({
        tool_calls: [
          { index: 0, id: `call_spike${++calls}`, type: "function", function: call },
        ],
      });
      choice({}, "tool_calls");
    } else if (asked && tools.length && text.includes("STREAM")) {
      for (const content of STREAM_PARTS) {
        choice({ content });
        await new Promise((resolve) => setTimeout(resolve, STREAM_STEP_MS));
      }
      choice({}, "stop");
    } else {
      choice({ content: last?.role === "tool" ? "TOOL-DONE" : "SPIKE-OK" });
      choice({}, "stop");
    }
    frame({
      choices: [],
      usage: { prompt_tokens: 12, completion_tokens: 3, total_tokens: 15 },
    });
    res.end("data: [DONE]\n\n");
  });
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  return {
    url: `http://127.0.0.1:${server.address().port}/v1`,
    requests,
    async close() {
      server.closeAllConnections();
      await new Promise((resolve) => server.close(resolve));
    },
  };
}

/** Ends the server's process group and waits for the server itself. */
async function end(child) {
  // A binary that could not be spawned has no process and never exits.
  if (!child.pid) return;
  const signal = (name) => {
    try {
      process.kill(-child.pid, name);
    } catch {
      /* Gone already. */
    }
  };
  const running = () => child.exitCode === null && child.signalCode === null;
  const exited = running() ? once(child, "exit") : null;
  signal("SIGTERM");
  const timer = setTimeout(() => signal("SIGKILL"), 5000);
  await exited;
  clearTimeout(timer);
  signal("SIGKILL");
}

/**
 * Sets up one isolated OpenCode, or skips `t` and returns null without
 * AGENTPIER_TEST_OPENCODE. `env` is for one-shot commands (`env1` for those of an
 * OpenCode 1); `serve()` starts a private
 * server in `work` and resolves `{ url, password, client, stop() }`; `version` is what
 * the binary says of itself. `config` is
 * merged over the inline configuration. Servers, provider and folders go with `t`.
 */
export async function realOpenCode(t, { config = {} } = {}) {
  if (!process.env.AGENTPIER_TEST_OPENCODE) {
    t.skip("AGENTPIER_TEST_OPENCODE names no OpenCode binary");
    return null;
  }
  const bin = path.resolve(process.env.AGENTPIER_TEST_OPENCODE);
  const cleanups = [];
  // One hook in this order: the servers end before their folders are removed.
  const servers = new Set();
  t.after(async () => {
    for (const server of servers) await server.stop();
    for (const cleanup of cleanups.reverse()) await cleanup();
  });
  const isolated = isolatedHome({ after: (cleanup) => cleanups.push(cleanup) });
  const provider = await scriptedProvider();
  cleanups.push(() => provider.close());
  const work = path.join(fs.realpathSync(isolated.root), "work");
  fs.mkdirSync(work);
  const limit = { context: 100000, output: 4000 };
  const apiKey = "{env:SPIKE_KEY}";
  const inline = (values) =>
    JSON.stringify({ $schema: "https://opencode.ai/config.json", ...values });
  const env = {
    ...isolated.env,
    SPIKE_KEY: "sk-spike",
    OPENCODE_DISABLE_AUTOUPDATE: "true",
    OPENCODE_DISABLE_MODELS_FETCH: "true",
    // The format AgentPier writes (clis/opencode/config-format.js).
    OPENCODE_CONFIG_CONTENT: inline({
      model: { providerID: MODEL.providerID, model: MODEL.id },
      providers: {
        [MODEL.providerID]: {
          name: "Spike provider",
          package: "aisdk:@ai-sdk/openai-compatible",
          settings: { baseURL: provider.url, apiKey },
          models: {
            [MODEL.id]: { name: "Spike", limit },
            [OTHER_MODEL.id]: { name: "Other", limit, variants: [{ id: VARIANT }] },
          },
        },
      },
      ...config,
    }),
  };
  // For an OpenCode 1 binary, which reads only its own format.
  const env1 = {
    ...env,
    OPENCODE_CONFIG_CONTENT: inline({
      model: `${MODEL.providerID}/${MODEL.id}`,
      provider: {
        [MODEL.providerID]: {
          npm: "@ai-sdk/openai-compatible",
          options: { baseURL: provider.url, apiKey },
          models: { [MODEL.id]: { name: "Spike", limit } },
        },
      },
    }),
  };

  async function serve() {
    const port = await freePort();
    const password = randomBytes(18).toString("base64url");
    const log = path.join(isolated.root, `server-${port}.log`);
    const fd = fs.openSync(log, "w");
    const child = spawn(
      bin,
      ["serve", "--hostname", "127.0.0.1", "--port", String(port)],
      {
        cwd: work,
        env: { ...env, OPENCODE_SERVER_PASSWORD: password },
        stdio: ["ignore", fd, fd],
        detached: true,
      },
    );
    fs.closeSync(fd);
    let spawnError;
    child.on("error", (error) => (spawnError = error));
    guardProcess(null, child, { group: true });
    const url = `http://127.0.0.1:${port}`;
    const client = openCodeClient({ url, password });
    const server = {
      url,
      password,
      client,
      async stop() {
        servers.delete(server);
        await end(child);
      },
    };
    servers.add(server);
    for (const deadline = Date.now() + 30000; ;) {
      try {
        await client.get("/api/info");
        return server;
      } catch (error) {
        if (spawnError || child.exitCode !== null || Date.now() > deadline)
          throw new Error(
            `OpenCode did not start: ${(spawnError ?? error).message}\n${fs.readFileSync(log, "utf8").slice(-2000)}`,
          );
      }
      await new Promise((resolve) => setTimeout(resolve, 100));
    }
  }

  const answer = spawnSync(bin, ["--version"], { env, encoding: "utf8", timeout: 20000 });
  const version = parseCliVersion(answer.stdout);
  // A binary the system cannot start has no version; `serve()` then says why.
  if (!version && answer.pid)
    throw new Error(
      `${bin} --version gave no version: ${answer.error?.message ?? answer.stderr}`,
    );
  return { bin, version, env, env1, home: isolated.home, work, serve, provider };
}
