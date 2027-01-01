// The installed Codex in AgentPier's own launch: a fixture app with its private tmux
// server, a disposable CODEX_HOME and a loopback Responses API. Signed out: the
// provider needs no login, and no file of the owner is read.
import fs from "node:fs";
import http from "node:http";
import path from "node:path";
import { execFileSync } from "node:child_process";
import { stripVTControlCharacters } from "node:util";
import { applicationFixture } from "./application.js";
import { until } from "./claude-real.js";
import { isolatedHome } from "./cli-contract.js";
import { codexModelCatalog } from "../../server/features/providers/native-config.js";
import { parseCliVersion } from "../../server/features/tools/cli-version.js";

const textOf = (item) =>
  typeof item?.content === "string"
    ? item.content
    : (item?.content ?? []).map((part) => part.text ?? "").join("");

/**
 * A scripted Responses API. The last user text steers it: HOLD streams its first words
 * and then nothing until the client hangs up (MUTE: not even those), ASKRUN calls `exec_command` with
 * `command`, anything else is answered with `Answer to: <text>`. `requests` keeps the
 * user texts of every request.
 */
async function scriptedResponses({ command = "sleep 30", escalate = false } = {}) {
  const requests = [];
  const server = http.createServer(async (req, res) => {
    let body = "";
    for await (const chunk of req) body += chunk;
    const input = JSON.parse(body || "{}").input ?? [];
    const users = input.filter((item) => item.role === "user").map(textOf);
    const last = users.at(-1) ?? "";
    const answered = input.at(-1)?.type === "function_call_output";
    requests.push({ users, last });
    res.writeHead(200, { "content-type": "text/event-stream" });
    const emit = (type, data) =>
      res.write(`event: ${type}\ndata: ${JSON.stringify({ type, ...data })}\n\n`);
    const id = `resp_${requests.length}`;
    emit("response.created", {
      response: { id, object: "response", status: "in_progress", output: [] },
    });
    const complete = (item) => {
      emit("response.output_item.done", { output_index: 0, item });
      const usage = { input_tokens: 10, output_tokens: 5, total_tokens: 15 };
      emit("response.completed", {
        response: { id, object: "response", status: "completed", output: [item], usage },
      });
      res.end();
    };
    if (last.includes("ASKRUN") && !answered) {
      const call = `call_${requests.length}`;
      const item = {
        type: "function_call",
        id: call,
        call_id: call,
        name: "exec_command",
        arguments: JSON.stringify({
          cmd: command,
          ...(escalate
            ? { sandbox_permissions: "require_escalated", justification: "May I?" }
            : {}),
        }),
      };
      emit("response.output_item.added", { output_index: 0, item });
      return complete(item);
    }
    const message = (status, content) => ({
      id: `msg_${requests.length}`,
      type: "message",
      role: "assistant",
      status,
      content,
    });
    emit("response.output_item.added", {
      output_index: 0,
      item: message("in_progress", []),
    });
    const delta = (value) =>
      emit("response.output_text.delta", {
        item_id: `msg_${requests.length}`,
        output_index: 0,
        content_index: 0,
        delta: value,
      });
    if (/HOLD|MUTE/.test(last)) {
      if (last.includes("HOLD")) delta("First words of the answer.\n\n");
      await new Promise((resolve) => res.once("close", resolve));
      return;
    }
    const text = `Answer to: ${last}`;
    delta(text);
    complete(message("completed", [{ type: "output_text", text, annotations: [] }]));
  });
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  return {
    url: `http://127.0.0.1:${server.address().port}`,
    requests,
    close: () =>
      new Promise((resolve) => {
        server.close(resolve);
        server.closeAllConnections();
      }),
  };
}

/** One running session of a real Codex: `{ app, session, api, version, screen() }`. */
export async function realCodex(t, { bin, provider = {} }) {
  const cleanups = [];
  const f = await applicationFixture(t);
  t.after(async () => {
    for (const cleanup of cleanups.reverse()) await cleanup();
  });
  const isolated = isolatedHome({ after: (cleanup) => cleanups.push(cleanup) });
  const api = await scriptedResponses(provider);
  cleanups.push(() => api.close());
  const version = parseCliVersion(
    execFileSync(bin, ["--version"], { env: isolated.env, encoding: "utf8" }),
  );
  const app = f.application;
  app.bindings.processOptions.executable = bin;
  const account = app.accounts.create({ name: "Real", tool: "codex" });
  const home = app.accounts.environment(account.id).CODEX_HOME;
  fs.mkdirSync(home, { recursive: true });
  const catalog = path.join(home, "models.json");
  fs.writeFileSync(
    catalog,
    JSON.stringify(
      codexModelCatalog(
        { modelId: "probe", label: "Probe" },
        { contextTokens: 272000, description: "Isolated probe", reasoning: false },
      ),
    ),
  );
  fs.writeFileSync(
    path.join(home, "config.toml"),
    `model="probe"
model_provider="probe"
model_catalog_json=${JSON.stringify(catalog)}
check_for_update_on_startup=false
[model_providers.probe]
name="probe"
base_url="${api.url}/v1"
wire_api="responses"
requires_openai_auth=false
[projects.${JSON.stringify(f.project)}]
trust_level="trusted"
`,
  );
  const command = app.accounts.command.bind(app.accounts);
  app.accounts.command = async (id, _binaries, login, mode, options) => {
    const made = await command(id, { codex: bin }, login, mode, {
      ...options,
      cliVersion: version,
    });
    const { PATH, BROWSER } = isolated.env;
    Object.assign(made.env, { PATH, BROWSER, TERM: "xterm-256color" });
    return made;
  };
  const session = await app.launch({
    accountId: account.id,
    cwd: f.project,
    agentbus: false,
  });
  const target = `${app.sessions.target(session.id)}:0.0`;
  const screen = async () =>
    stripVTControlCharacters(
      await app.sessions.tmux(["capture-pane", "-p", "-t", target]),
    );
  const shown = async () => `the screen; it shows:\n${await screen()}`;
  // The disposable home does not know AgentPier's own hooks yet: trust them.
  const keys = (...names) => app.sessions.tmux(["send-keys", "-t", target, ...names]);
  await until(async () => /1\. Review hooks/.test(await screen()), shown, 60000);
  // A key pressed while the dialog is still being drawn is lost.
  await until(async () => {
    if (/› 2\. Trust all/.test(await screen())) return true;
    await keys("Down");
    await new Promise((resolve) => setTimeout(resolve, 500));
    return false;
  }, shown);
  await keys("Enter");
  await until(
    async () => {
      const text = await screen();
      return /Ask Codex to do anything/.test(text) && !/Trust all/.test(text);
    },
    shown,
    60000,
  );
  return { ...f, fixture: f, app, session, api, version, screen, shown, keys };
}
