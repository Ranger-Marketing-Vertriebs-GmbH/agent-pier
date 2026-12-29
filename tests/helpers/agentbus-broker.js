import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import http from "node:http";
import { spawn } from "node:child_process";
import { once } from "node:events";
import { AgentBus } from "../../server/features/agentbus/agent-bus.js";
import { AccountStore } from "../../server/features/accounts/account-store.js";
import {
  register,
  registerPeer,
} from "../../server/features/agentbus/agentbus-runtime.js";

/** Registers `session` as the conversation `native`, as its hook or the host would. */
export function hostRegister(f, session, native, name) {
  f.natives.set(session.id, native);
  const ctx = f.bus.broker.access.record(session.id);
  const peer = registerPeer(ctx, native, { pid: session.native.pid });
  if (name) peer.name = name;
  register(ctx.h, { ...peer, brokerGeneration: ctx.record.generation });
  return peer;
}

export async function busFixture(t) {
  const root = fs.realpathSync(
    fs.mkdtempSync(path.join(os.tmpdir(), "agentpier-broker-")),
  );
  const home = path.join(root, "home"),
    cwd = path.join(root, "project"),
    dataDir = path.join(root, "data");
  fs.mkdirSync(home);
  fs.mkdirSync(cwd);
  const accounts = new AccountStore({ dataDir, home });
  const rows = new Map(),
    children = [];
  const sessions = {
    list: async () => [...rows.values()],
    get: async (id) => {
      const row = rows.get(id);
      if (!row) throw Error("Missing fixture session");
      return row;
    },
    target: (id) => id,
    tmux: async (args) =>
      String(rows.get(args[args.indexOf("-t") + 1].split(":")[0])?.pid || ""),
  };
  // The conversation each OpenCode session shows, as its launch reported it, the prompts
  // its launch took, and the sessions whose launch has no connection to the host.
  const natives = new Map(),
    prompts = [],
    offline = new Set();
  const bindings = {
    resolve: async ({ id, tool, pid }) =>
      tool === "opencode" && natives.has(id) ? { id: natives.get(id), pid } : null,
  };
  const commands = {
    connected: (id) => natives.has(id) && !offline.has(id),
    send: async (id, command) => {
      if (!commands.connected(id)) throw Error("No connection to the session");
      prompts.push({ id, ...command });
      return { ok: true };
    },
  };
  const f = { root, home, cwd, dataDir, accounts, sessions, rows, children };
  Object.assign(f, { natives, prompts, offline, bindings, commands });
  f.bus = new AgentBus(f);
  t.after(async () => {
    await f.bus.close();
    for (const child of children) {
      child.kill();
      await child.done;
    }
    fs.rmSync(root, { recursive: true, force: true });
  });
  await f.bus.ready;
  f.prepare = async (id, tool = "opencode", project = cwd, env = {}) => {
    const account = accounts.create({ name: id, tool });
    const native = spawn(process.execPath, ["-e", "setInterval(()=>{},1000)"], {
      stdio: "ignore",
      env: { PATH: process.env.PATH },
    });
    native.done = once(native, "exit");
    children.push(native);
    await once(native, "spawn");
    const launch = await f.bus.prepare({
      id,
      account,
      cwd: project,
      launch: {
        command: process.execPath,
        args: [],
        env: { HOME: home, PATH: process.env.PATH, ...env },
      },
    });
    rows.set(id, {
      id,
      accountId: account.id,
      tool,
      cwd: project,
      status: "running",
      agentbus: launch.agentbus,
      pid: native.pid,
    });
    return {
      launch,
      native,
      id,
      /** Names the conversation in a tool call, as OpenCode does; empty for others. */
      get caller() {
        return tool === "opencode"
          ? { _meta: { "ai.opencode/sessionID": natives.get(id) } }
          : {};
      },
    };
  };
  return f;
}

/**
 * Changes what the host recorded for a session's launch, the way the server itself
 * would have at launch: in its own copy and in the record the session can read.
 */
export function provisionLaunch(f, id, changes) {
  const ctx = f.bus.broker.access.record(id);
  const active = path.join(f.bus.root, "sessions", id, "active.json");
  const record = JSON.parse(fs.readFileSync(active, "utf8"));
  fs.writeFileSync(
    active,
    JSON.stringify({ ...record, launch: { ...record.launch, ...changes } }),
  );
  const written = path.join(ctx.h, "launches", `${id}.json`);
  fs.writeFileSync(
    written,
    JSON.stringify({ ...JSON.parse(fs.readFileSync(written, "utf8")), ...changes }),
  );
}

export function requestBus(env, method, params = {}, tokenOverride) {
  const credential =
    tokenOverride || JSON.parse(fs.readFileSync(env.AGENTPIER_AGENTBUS_CAPABILITY_FILE));
  return new Promise((resolve, reject) => {
    const body = JSON.stringify({ jsonrpc: "2.0", id: 1, method, params });
    const req = http.request(
      {
        socketPath: env.AGENTPIER_AGENTBUS_SOCKET,
        agent: false,
        path: "/mcp",
        method: "POST",
        headers: {
          connection: "keep-alive",
          "content-type": "application/json",
          "content-length": Buffer.byteLength(body),
          authorization: `Bearer ${credential.sessionId}.${credential.token}`,
        },
      },
      (res) => {
        let text = "";
        res.setEncoding("utf8");
        res.on("data", (chunk) => (text += chunk));
        res.on("end", () => {
          try {
            resolve(JSON.parse(text));
          } catch {
            reject(Error(`HTTP ${res.statusCode}`));
          }
        });
        res.on("error", reject);
      },
    );
    req.on("error", reject);
    req.end(body);
  });
}
