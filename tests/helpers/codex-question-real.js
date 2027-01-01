// The installed Codex in AgentPier's own launch, asked by a loopback Responses API to use
// `request_user_input_async`. Signed out, with a disposable CODEX_HOME and the fixture's
// private tmux server: no file and no login of the owner is read.
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { randomUUID } from "node:crypto";
import fs from "node:fs";
import http from "node:http";
import path from "node:path";
import { stripVTControlCharacters } from "node:util";
import { applicationFixture } from "./application.js";
import { isolatedHome } from "./cli-contract.js";
import { codexModelCatalog } from "../../server/features/providers/native-config.js";
import { parseCliVersion } from "../../server/features/tools/cli-version.js";

/** Polls until `check()` is truthy; `what()` describes the state of a timeout. */
export async function until(check, what, timeout = 30000) {
  for (const deadline = Date.now() + timeout; Date.now() < deadline;) {
    const value = await check();
    if (value) return value;
    await new Promise((resolve) => setTimeout(resolve, 50));
  }
  assert.fail(`timed out waiting for ${await what()}`);
}

const textOf = (item) =>
  typeof item?.content === "string"
    ? item.content
    : (item?.content ?? []).map((part) => part.text ?? "").join("");

/**
 * A scripted Responses API. "ASK" in the last user text calls the question tool with
 * `questions`, and the turn then ends; "ASKHOLD" keeps it working until `release()` or
 * the client hangs up. Anything else is answered with "Noted.". `users` holds the user
 * texts of the newest request.
 */
async function questionModel(questions) {
  const state = { users: [], held: new Set() };
  let count = 0;
  const server = http.createServer(async (req, res) => {
    let body = "";
    for await (const chunk of req) body += chunk;
    const input = JSON.parse(body || "{}").input ?? [];
    state.users = input.filter((item) => item.role === "user").map(textOf);
    const last = state.users.at(-1) ?? "";
    const id = `resp_${++count}`;
    res.writeHead(200, { "content-type": "text/event-stream" });
    const emit = (type, data) =>
      res.write(`event: ${type}\ndata: ${JSON.stringify({ type, ...data })}\n\n`);
    const response = { id, object: "response" };
    emit("response.created", {
      response: { ...response, status: "in_progress", output: [] },
    });
    const complete = (item) => {
      emit("response.output_item.added", { output_index: 0, item });
      emit("response.output_item.done", { output_index: 0, item });
      const usage = { input_tokens: 10, output_tokens: 5, total_tokens: 15 };
      emit("response.completed", {
        response: { ...response, status: "completed", output: [item], usage },
      });
      res.end();
    };
    if (/ASK/.test(last) && input.at(-1)?.type !== "function_call_output")
      return complete({
        type: "function_call",
        id: `fc_${count}`,
        call_id: `call_question${count}`,
        name: "request_user_input_async",
        arguments: JSON.stringify({ questions }),
      });
    if (last.includes("ASKHOLD"))
      await new Promise((resolve) => {
        state.held.add(resolve);
        res.once("close", resolve);
      });
    if (res.destroyed) return;
    complete({
      type: "message",
      id: `msg_${count}`,
      role: "assistant",
      status: "completed",
      content: [{ type: "output_text", text: "Noted.", annotations: [] }],
    });
  });
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  return Object.assign(state, {
    url: `http://127.0.0.1:${server.address().port}`,
    release() {
      for (const resolve of state.held) resolve();
      state.held.clear();
    },
    close: () =>
      new Promise((resolve) => {
        server.close(resolve);
        server.closeAllConnections();
      }),
  });
}

/** One session of the real Codex whose model asks `questions`. */
export async function askingCodex(t, { bin, questions }) {
  const cleanups = [];
  const fixture = await applicationFixture(t);
  t.after(async () => {
    for (const cleanup of cleanups.reverse()) await cleanup();
  });
  const isolated = isolatedHome({ after: (cleanup) => cleanups.push(cleanup) });
  const model = await questionModel(questions);
  cleanups.push(() => model.close());
  const version = parseCliVersion(
    execFileSync(bin, ["--version"], { env: isolated.env, encoding: "utf8" }),
  );
  const prepare = (app) => {
    app.bindings.processOptions.executable = bin;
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
  };
  prepare(fixture.application);
  const account = fixture.application.accounts.create({ name: "Asking", tool: "codex" });
  const home = fixture.application.accounts.environment(account.id).CODEX_HOME;
  fs.mkdirSync(home, { recursive: true });
  const catalog = codexModelCatalog(
    { modelId: "probe", label: "Probe" },
    { contextTokens: 272000, description: "Isolated probe", reasoning: false },
  );
  // Codex offers the tool only to models whose catalog entry names it.
  catalog.models[0].experimental_supported_tools = ["request_user_input_async"];
  const catalogFile = path.join(home, "models.json");
  fs.writeFileSync(catalogFile, JSON.stringify(catalog));
  fs.writeFileSync(
    path.join(home, "config.toml"),
    `model="probe"
model_provider="probe"
model_catalog_json=${JSON.stringify(catalogFile)}
check_for_update_on_startup=false
[model_providers.probe]
name="probe"
base_url="${model.url}/v1"
wire_api="responses"
requires_openai_auth=false
[projects.${JSON.stringify(fixture.project)}]
trust_level="trusted"
`,
  );
  const session = await fixture.application.launch({
    accountId: account.id,
    cwd: fixture.project,
    agentbus: false,
  });
  const target = () => `${fixture.application.sessions.target(session.id)}:0.0`;
  const tmux = (...args) => fixture.application.sessions.tmux(args);
  const screen = async () =>
    stripVTControlCharacters(await tmux("capture-pane", "-p", "-t", target()));
  const keys = (...names) => tmux("send-keys", "-t", target(), ...names);
  const shown = async () => `the screen; it shows:\n${await screen()}`;
  // The disposable home does not know AgentPier's own hooks yet: trust them.
  await until(async () => /1\. Review hooks/.test(await screen()), shown, 60000);
  await until(async () => {
    if (/› 2\. Trust all/.test(await screen())) return true;
    await keys("Down");
    await new Promise((resolve) => setTimeout(resolve, 500));
    return false;
  }, shown);
  await keys("Enter");
  const ready = async () => {
    const text = await screen();
    return /Ask Codex to do anything/.test(text) && !/Trust all/.test(text);
  };
  await until(ready, shown, 60000);
  const api = async (method, route, body) => {
    const response = await fixture.request(`/api/sessions/${session.id}${route}`, {
      method,
      ...(body && { body }),
    });
    const result = await response.json();
    assert.ok(response.ok, `${method} ${route}: ${JSON.stringify(result)}`);
    return result;
  };
  const scope = JSON.stringify([session.id, account.id, "codex", session.createdAt]);
  const rows = async () => (await api("GET", "/chat")).messages;
  return {
    fixture,
    model,
    session,
    screen,
    shown,
    keys,
    api,
    rows,
    ready,
    /** Restarts AgentPier; the session and its Codex go on. */
    async restart() {
      await fixture.restart();
      prepare(fixture.application);
    },
    state: async () => (await api("GET", "/reload")).activity.state,
    /** Hands `text` over as the composer does and waits until Codex has taken it. */
    async send(text, deliveryId = randomUUID()) {
      await api("POST", "/input", {
        deliveryId,
        deliveryScope: scope,
        text,
        submit: true,
      });
      const route = `/input/${deliveryId}?scope=${encodeURIComponent(scope)}`;
      return until(async () => {
        const receipt = await api("GET", route);
        return receipt.status === "accepted" && receipt;
      }, shown);
    },
  };
}
