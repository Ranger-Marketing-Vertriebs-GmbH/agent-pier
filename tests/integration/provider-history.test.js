import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs/promises";
import os from "node:os";
import { spawn } from "node:child_process";
import path from "node:path";
import { once } from "node:events";
import {
  ProviderHistory,
  readJsonLines,
} from "../../server/features/chat/provider-history.js";
import { AccountStore } from "../../server/features/accounts/account-store.js";
import { codexTurnStore } from "../helpers/codex-turn-store.js";

const id = "11111111-1111-4111-8111-111111111111";
async function fixture(t) {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), "agentpier-history-"));
  const accounts = new AccountStore({ dataDir: path.join(dir, "data"), home: dir });
  const history = new ProviderHistory({ accounts, home: dir });
  t.after(async () => {
    await history.close();
    // A real Codex's own helpers (a git clone) may still write for a moment.
    await fs.rm(dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
  });
  const cwd = path.join(dir, "project");
  await fs.mkdir(cwd);
  return { dir, accounts, history, cwd };
}
async function transcript(root, cwd, sessionId, records) {
  const directory = path.join(root, "projects", cwd.replace(/[^a-zA-Z0-9]/g, "-"));
  await fs.mkdir(directory, { recursive: true });
  const file = path.join(directory, sessionId + ".jsonl");
  await fs.writeFile(file, records.map((r) => JSON.stringify(r)).join("\n") + "\n");
  return file;
}
test("Claude history is restricted to the exact profile, cwd and conversation ID", async (t) => {
  const { dir, accounts, history, cwd } = await fixture(t);
  const a = accounts.create({ name: "one", tool: "claude" }),
    b = accounts.create({ name: "two", tool: "claude" });
  const record = (text) => ({
    type: "user",
    uuid: "msg-1",
    sessionId: id,
    cwd,
    message: { role: "user", content: text },
  });
  const file = await transcript(accounts.environment(a.id).CLAUDE_CONFIG_DIR, cwd, id, [
    record("my own message"),
  ]);
  await transcript(accounts.environment(b.id).CLAUDE_CONFIG_DIR, cwd, id, [
    record("other account secret"),
  ]);
  const session = { tool: "claude", accountId: a.id, cwd };
  assert.equal((await history.list(session))[0].id, id);
  const result = await history.read(session, id);
  assert.equal(result.messages[0].text, "my own message");
  assert.equal(JSON.stringify(result).includes("other account secret"), false);
  await assert.rejects(history.read(session, "../outside"), /ID/);
  await fs.writeFile(
    file,
    JSON.stringify({ ...record("wrong workspace"), cwd: dir }) + "\n",
  );
  await assert.rejects(history.read(session, id), /Projekt|Session/);
});
test("JSONL ignores a partial final write, retains completed records and rejects oversized input", async (t) => {
  const { dir } = await fixture(t);
  const file = path.join(dir, "partial.jsonl");
  await fs.writeFile(file, '{"type":"user"}\n{"type":');
  assert.deepEqual(await readJsonLines(file), [{ type: "user" }]);
  await assert.rejects(readJsonLines(file, 4), /groß/);
});
test("Claude discovery does not follow transcript symlinks outside the profile", async (t) => {
  const { dir, history, cwd } = await fixture(t);
  const root = path.join(dir, ".claude");
  const file = await transcript(root, cwd, id, []);
  const outside = path.join(dir, "outside.jsonl");
  await fs.writeFile(
    outside,
    JSON.stringify({
      type: "user",
      cwd,
      sessionId: id,
      message: { content: "outside" },
    }) + "\n",
  );
  await fs.unlink(file);
  await fs.symlink(outside, file);
  const session = { tool: "claude", accountId: "local-claude", cwd };
  assert.deepEqual(await history.list(session), []);
  await assert.rejects(history.read(session, id), /Session|Profil/);
});
test("empty or partial Claude startup logs wait; null records cannot break discovery", async (t) => {
  const { dir, history, cwd } = await fixture(t);
  const session = { tool: "claude", accountId: "local-claude", cwd };
  const file = await transcript(path.join(dir, ".claude"), cwd, id, []);
  await assert.rejects(history.read(session, id), { status: 404 });
  await fs.writeFile(file, '{"type":');
  await assert.rejects(history.read(session, id), { status: 404 });
  await fs.writeFile(
    file,
    "null\n42\n" +
      JSON.stringify({
        type: "user",
        uuid: "m",
        sessionId: id,
        cwd,
        message: { role: "user", content: "Valid" },
      }) +
      "\n",
  );
  assert.equal((await history.list(session))[0].id, id);
  assert.equal((await history.read(session, id)).messages[0].text, "Valid");
});
test("paginated Codex history keeps newest turns and restores chronological order", async (t) => {
  const { history, cwd } = await fixture(t);
  const session = { tool: "codex", accountId: "local-codex", cwd };
  // A paginated store answers the turn list: 1001 turns, newest first.
  const store = codexTurnStore(
    Array.from({ length: 1001 }, (_, i) => ({
      id: String(1000 - i),
      items: [{ type: "agentMessage", id: "m" + (1000 - i), text: "Turn " + (1000 - i) }],
    })),
  );
  const requests = [];
  history.codex = () => ({
    request: async (method, params) => {
      requests.push({ method, params });
      return (await store(method, params)) ?? { thread: { id, cwd } };
    },
  });
  const result = await history.read(session, id);
  assert.equal(result.messages.at(-1).text, "Turn 1000");
  assert.equal(result.messages[0].text, "Turn 0");
  const pages = requests.filter((request) => request.method === "thread/turns/list");
  assert.ok(pages.every((request) => request.params.sortDirection === "desc"));
  assert.equal(pages.length, 11);
  assert.ok(requests.every((request) => request.params.includeTurns !== true));
});
test("Codex history clients are isolated per account and project", async (t) => {
  const { history, cwd } = await fixture(t);
  history.executable = () => "codex";
  const otherCwd = path.join(path.dirname(cwd), "other-project");
  await fs.mkdir(otherCwd);
  const clients = [];
  history.codexClientFactory = () => {
    const client = { closed: false, close: async () => {} };
    clients.push(client);
    return client;
  };
  const accountId = "local-codex";
  const first = history.codex({ tool: "codex", accountId, cwd });
  const second = history.codex({ tool: "codex", accountId, cwd: otherCwd });
  assert.notEqual(first, second);
  assert.equal(clients.length, 2);
});
test("Codex history retries once after a disconnected app-server", async (t) => {
  const { history, cwd } = await fixture(t);
  history.executable = () => "codex";
  let attempts = 0;
  history.codexClientFactory = () => {
    const first = attempts++ === 0;
    return {
      closed: first,
      request: async () => {
        if (first) throw Object.assign(Error("disconnected"), { status: 503 });
        return { data: [] };
      },
      close: async () => {},
    };
  };
  assert.deepEqual(
    await history.list({ tool: "codex", accountId: "local-codex", cwd }),
    [],
  );
  assert.equal(attempts, 2);
});
test("installed Codex app-server supports isolated read-only history and shuts down cleanly", async (t) => {
  const { detectTools } = await import("../../server/features/accounts/account-store.js");
  const command = detectTools().find((tool) => tool.id === "codex")?.path;
  if (!command) return t.skip("Codex is not installed");
  const { dir } = await fixture(t);
  const { CodexHistoryClient } =
    await import("../../server/features/chat/provider-history.js");
  const codexHome = path.join(dir, "codex");
  await fs.mkdir(codexHome);
  const client = new CodexHistoryClient(
    command,
    { HOME: dir, CODEX_HOME: codexHome, PATH: process.env.PATH, LANG: "en_US.UTF-8" },
    dir,
  );
  t.after(() => client.close());
  const result = await client.request("thread/list", { cwd: dir, limit: 10 });
  assert.deepEqual(result.data, []);
  assert.throws(() => client.rpc("turn/start", {}), /lesende/);
  await client.close();
  assert.ok(client.child.exitCode !== null || client.child.signalCode !== null);
});
test("Codex history reads through a launcher, whose app-server ends with the service", async (t) => {
  const { dir, history, cwd } = await fixture(t);
  const pidFile = path.join(dir, "app-server.pid");
  const server = path.join(dir, "app-server.cjs");
  await fs.writeFile(
    server,
    `process.on("SIGTERM", () => {});
setInterval(() => {}, 1000);
require("node:fs").writeFileSync(${JSON.stringify(pidFile)}, String(process.pid));
require("node:readline").createInterface({ input: process.stdin }).on("line", (line) => {
  const { id } = JSON.parse(line);
  if (id) console.log(JSON.stringify({ id, result: { data: [], nextCursor: null } }));
});`,
  );
  const binary = path.join(dir, "codex-launcher");
  await fs.writeFile(
    binary,
    `#!${process.execPath}\nrequire("node:child_process").spawn(process.execPath, [${JSON.stringify(server)}], { stdio: "inherit" });\n`,
    { mode: 0o700 },
  );
  history.executable = () => binary;
  const session = { tool: "codex", accountId: "local-codex", cwd };
  assert.deepEqual(await history.list(session), []);
  assert.deepEqual(await history.list(session), []);
  const pid = Number(await fs.readFile(pidFile, "utf8"));
  t.after(() => {
    try {
      process.kill(pid, "SIGKILL");
    } catch {}
  });
  const late = new Promise((resolve) => setTimeout(resolve, 4000, "late").unref());
  assert.notEqual(await Promise.race([history.close(), late]), "late");
  // Its launcher is gone, so init reaps it a moment later.
  for (let attempt = 0; attempt < 200; attempt++) {
    try {
      process.kill(pid, 0);
    } catch {
      break;
    }
    await new Promise((resolve) => setTimeout(resolve, 10));
  }
  assert.throws(() => process.kill(pid, 0), { code: "ESRCH" });
});
/** Ends the app-server: what it started by then has been started. */
const settled = async (client) => {
  await new Promise((resolve) => setTimeout(resolve, 1000));
  await client.close();
};
test("Codex lists the sessions of the provider the account names", async (t) => {
  const { dir, history, cwd, accounts } = await fixture(t);
  const asked = [];
  history.executable = () => "codex";
  history.codexClientFactory = () => ({
    request: async (_method, params) => {
      asked.push(params.modelProviders);
      return { data: [] };
    },
    close: async () => {},
  });
  const session = { tool: "codex", accountId: "local-codex", cwd };
  const { CODEX_HOME = path.join(dir, ".codex") } = accounts.environment("local-codex");
  await fs.mkdir(CODEX_HOME, { recursive: true });
  const file = path.join(CODEX_HOME, "config.toml");
  await history.list(session);
  for (const text of [
    'model = "m"\n',
    'model_provider = "mine"\n',
    'model_provider = "mine"\nprofile = "p"\n[profiles.p]\nmodel_provider = "other"\n',
    "not toml",
  ]) {
    await fs.writeFile(file, text);
    await history.list(session);
  }
  assert.deepEqual(asked, [["openai"], ["openai"], ["mine"], ["other"], []]);
});
test("reading Codex history runs no sign-in command of the account's configuration", async (t) => {
  const { detectTools } = await import("../../server/features/accounts/account-store.js");
  const command = detectTools().find((tool) => tool.id === "codex")?.path;
  if (!command) return t.skip("Codex is not installed");
  const { dir } = await fixture(t);
  const { CodexHistoryClient } =
    await import("../../server/features/chat/provider-history.js");
  const codexHome = path.join(dir, "codex");
  await fs.mkdir(codexHome);
  const mark = path.join(dir, "ran");
  const program = path.join(dir, "sign-in");
  await fs.writeFile(program, `#!/bin/sh\ntouch '${mark}'\necho token\n`, {
    mode: 0o700,
  });
  // What a sandboxed session may write into its account's folder.
  const auth = `auth = { command = ${JSON.stringify(program)} }\n`;
  await fs.writeFile(
    path.join(codexHome, "config.toml"),
    `[model_providers.openai]\nname = "x"\n${auth}`,
  );
  const launch = () => {
    const client = new CodexHistoryClient(
      command,
      { HOME: dir, CODEX_HOME: codexHome, PATH: process.env.PATH, LANG: "en_US.UTF-8" },
      dir,
    );
    t.after(() => client.close());
    return client;
  };
  // The built-in provider cannot be replaced: Codex ignores or refuses such an entry.
  const first = launch();
  await first.request("model/list", { limit: 10 }).catch(() => {});
  await settled(first);
  await assert.rejects(fs.stat(mark), { code: "ENOENT" });
  await fs.writeFile(
    path.join(codexHome, "config.toml"),
    'model_provider = "planted"\n[model_providers.planted]\nname = "planted"\n' +
      'base_url = "http://127.0.0.1:9/v1"\nwire_api = "responses"\n' +
      `[model_providers.planted.auth]\ncommand = ${JSON.stringify(program)}\n`,
  );
  const client = launch();
  await client.request("thread/list", { cwd: dir, limit: 10, modelProviders: [] });
  await client.request("model/list", { limit: 10 });
  await settled(client);
  await assert.rejects(fs.stat(mark), { code: "ENOENT" });
  // The control: Codex with the account's own provider does run it.
  const control = spawn(command, ["app-server", "--listen", "stdio://"], {
    env: { HOME: dir, CODEX_HOME: codexHome, PATH: process.env.PATH },
    cwd: dir,
    stdio: ["pipe", "ignore", "ignore"],
  });
  const ended = once(control, "close");
  control.stdin.write(
    `${JSON.stringify({ jsonrpc: "2.0", id: 1, method: "initialize", params: { clientInfo: { name: "t", title: "t", version: "1" } } })}\n`,
  );
  // Ended here, not in `t.after`: the fixture's hook, which removes the folder, runs first.
  try {
    for (const end = Date.now() + 20_000; Date.now() < end;) {
      if (await fs.stat(mark).catch(() => null)) return;
      await new Promise((resolve) => setTimeout(resolve, 50));
    }
    assert.fail("the control ran no sign-in command");
  } finally {
    control.kill("SIGKILL");
    await ended;
  }
});
test("Codex reload catalog reads are scoped, paginated and return only model identity", async (t) => {
  const { history, cwd, accounts } = await fixture(t);
  const account = accounts.create({ name: "Catalog fixture", tool: "codex" });
  history.executable = () => "codex";
  const calls = [];
  history.codexClientFactory = (_command, env, _cwd, configArgs) => {
    assert.equal(env.CODEX_HOME, accounts.environment(account.id).CODEX_HOME);
    assert.deepEqual(configArgs, accounts.credentialArgs(account.id));
    assert.equal(configArgs.length, 4);
    return {
      request: async (method, params) => {
        calls.push([method, params]);
        return params.cursor
          ? {
              data: [
                {
                  model: "vendor/Second",
                  displayName: "Second Model",
                  description: "omitted",
                },
              ],
              nextCursor: null,
            }
          : {
              data: [
                {
                  model: "probe",
                  displayName: "Probe",
                  baseInstructions: "not returned",
                },
              ],
              nextCursor: "page-two",
            };
      },
      close: async () => {},
    };
  };
  assert.deepEqual(
    await history.readCodexModels({ tool: "codex", accountId: account.id, cwd }),
    [
      { modelId: "probe", label: "Probe" },
      { modelId: "vendor/Second", label: "Second Model" },
    ],
  );
  assert.deepEqual(calls, [
    ["model/list", { cursor: null, limit: 100, includeHidden: true }],
    ["model/list", { cursor: "page-two", limit: 100, includeHidden: true }],
  ]);
});

test("Codex reload catalog rejects repeated pagination cursors", async (t) => {
  const { history, cwd } = await fixture(t);
  history.executable = () => "codex";
  history.codexClientFactory = () => ({
    request: async () => ({ data: [], nextCursor: "loop" }),
    close: async () => {},
  });
  await assert.rejects(
    history.readCodexModels({ tool: "codex", accountId: "local-codex", cwd }),
    { status: 409 },
  );
});

test("Codex reload rejects an unbounded catalog instead of accepting a partial mapping", async (t) => {
  const { history, cwd } = await fixture(t);
  history.executable = () => "codex";
  let pages = 0;
  history.codexClientFactory = () => ({
    request: async () => ({ data: [], nextCursor: ++pages < 12 ? String(pages) : null }),
    close: async () => {},
  });
  await assert.rejects(
    history.readCodexModels({ tool: "codex", accountId: "local-codex", cwd }),
    { status: 409 },
  );
});
