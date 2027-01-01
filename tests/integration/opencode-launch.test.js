import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import net from "node:net";
import os from "node:os";
import path from "node:path";
import { spawn } from "node:child_process";
import { once } from "node:events";
import { fileURLToPath } from "node:url";
import { nativePushValue } from "../../server/features/requests/native-push.js";
import { messages, send } from "../../server/features/requests/wire.js";
import { cliDriver } from "../../server/features/clis/drivers.js";
import { openCodeClient } from "../../server/features/clis/opencode/server-client.js";
import { runOpenCodeLaunch } from "../../server/features/requests/opencode-launch.js";
import { chatInputSnapshot } from "../../server/features/sessions/session-chat-input.js";
import { applicationFixture } from "../helpers/application.js";
import { guardProcess } from "../helpers/process-guard.js";

const at = (relative) => fileURLToPath(new URL(relative, import.meta.url));
const wrapper = at("../../server/features/requests/opencode-launch.js");
const fixture = new URL("../helpers/opencode-server-fixture.js", import.meta.url).href;
const PASSWORD = "OPENCODE_SERVER_PASSWORD";
// A case starts a chain of Node processes; every state is polled, never slept for.
const settleMs = 20_000;
const caseTimeout = { timeout: 3 * settleMs };

const alive = (pid) => {
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
};
// A killed process stays visible until the system has collected it.
const gone = (pid) => until(() => !alive(pid), `the end of process ${pid}`);
async function until(check, what) {
  for (const end = Date.now() + settleMs; Date.now() < end;) {
    const value = check();
    if (value) return value;
    await new Promise((resolve) => setTimeout(resolve, 20));
  }
  assert.fail(`timed out waiting for ${what}`);
}
const readJson = (file) => {
  try {
    return JSON.parse(fs.readFileSync(file, "utf8"));
  } catch {
    return null;
  }
};

// Stands in for `opencode`: `serve` answers as the fake server (or never, `silent`;
// or finds its port taken as often as `busy` says; without plugins while the file
// `loading` exists; not on the path `stalled` holds) and prints `log`, anything else is
// the terminal UI, which stays until the file `quit` appears and ignores signals when
// `stubborn`. Both record their process, arguments and environment, and `serve` the
// last path it was `asked`.
const cliSource = `#!${process.execPath}
import fs from "node:fs";
import path from "node:path";
const dir = path.dirname(process.argv[1]);
const at = (name) => path.join(dir, name);
const args = process.argv.slice(2);
const serving = args[0] === "serve";
fs.writeFileSync(at(serving ? "serve.tmp" : "tui.tmp"), JSON.stringify({
  pid: process.pid, parent: process.ppid, args, cwd: process.cwd(),
  password: process.env.${PASSWORD},
  username: process.env.OPENCODE_SERVER_USERNAME ?? null,
  config: process.env.OPENCODE_CONFIG_CONTENT,
  cli: process.env.OPENCODE_CLI_CONFIG_CONTENT,
}));
if (serving) {
  process.on("SIGTERM", () => { fs.writeFileSync(at("serve.term"), ""); process.exit(0); });
  fs.appendFileSync(at("attempts"), args.at(-1) + " " + process.env.${PASSWORD} + "\\n");
  const attempts = fs.readFileSync(at("attempts"), "utf8").trim().split("\\n").length;
  if (attempts <= Number(fs.readFileSync(at("busy"), "utf8"))) {
    console.error("Error: Failed to start server. Is port " + args.at(-1) + " in use?");
    process.exit(1);
  }
  process.stderr.write(
    fs.readFileSync(at("log"), "utf8").replaceAll("PASSWORD", process.env.${PASSWORD}),
  );
  if (!fs.existsSync(at("silent"))) {
    const { fakeOpenCodeServer } = await import(${JSON.stringify(fixture)});
    const server = await fakeOpenCodeServer({
      port: Number(args[args.indexOf("--port") + 1]),
      password: process.env.${PASSWORD},
      directory: process.cwd(),
    });
    if (fs.existsSync(at("stalled")))
      server.stalled.add(fs.readFileSync(at("stalled"), "utf8"));
    setInterval(() => {
      const last = server.requests.at(-1);
      if (last) fs.writeFileSync(at("asked"), last.path);
    }, 10);
    const loaded = server.plugins.splice(0);
    const load = () => {
      if (fs.existsSync(at("loading"))) return void setTimeout(load, 10);
      server.plugins.push(...loaded);
    };
    load();
    // Sends each line [type, data] appended to the file "events"; "fixture.session"
    // sets a session of the server instead.
    let sent = 0;
    setInterval(() => {
      if (!server.openStreams() || !fs.existsSync(at("events"))) return;
      const lines = fs.readFileSync(at("events"), "utf8").split("\\n").slice(0, -1);
      for (; sent < lines.length; sent++) {
        const [type, data] = JSON.parse(lines[sent]);
        if (type === "fixture.session")
          server.sessions.set(data.info.id, {
            messages: [], permissions: [], forms: [], inbox: [], running: false, ...data,
          });
        else server.emit(type, data);
      }
    }, 10);
  }
  fs.renameSync(at("serve.tmp"), at("serve.json"));
  setInterval(() => {}, 1000);
} else {
  if (fs.existsSync(at("stubborn")))
    for (const signal of ["SIGTERM", "SIGHUP"]) process.on(signal, () => {});
  else
    process.on("SIGTERM", () => { process.stderr.write("TUI closed\\n"); process.exit(0); });
  fs.renameSync(at("tui.tmp"), at("tui.json"));
  setInterval(() => { if (fs.existsSync(at("quit"))) process.exit(0); }, 10);
}
`;

/** Stands in for AgentPier's broker: `state()` is what the open channel reported. */
function listen(t, socketPath) {
  const reported = [];
  const claims = [];
  let current = null;
  const server = net.createServer((socket) => {
    let own = null;
    socket.on("error", () => {});
    messages(socket, (message) => {
      if (message.type === "hello") return void send(socket, { type: "ready" });
      if (message.type === "binding") {
        claims.push(message);
        return void send(socket, { type: "binding-result", ok: true });
      }
      if (message.type !== "server") return;
      const { type: _type, ...state } = nativePushValue(message);
      reported.push(state);
      current = own = state;
    });
    socket.once("close", () => {
      if (current === own) current = null;
    });
  });
  server.listen(socketPath);
  t.after(() => server.close());
  return { reported, claims, state: () => current };
}

function setup(
  t,
  {
    args = ["--session", "ses_pinned"],
    silent = false,
    stubborn = false,
    busy = 0,
    loading = false,
    stalled = null,
    log = "private server log\n",
    listening = true,
  } = {},
) {
  const dir = fs.realpathSync(
    fs.mkdtempSync(path.join(os.tmpdir(), "agentpier-opencode-launch-")),
  );
  const command = path.join(dir, "opencode.mjs");
  fs.writeFileSync(command, cliSource, { mode: 0o700 });
  if (silent) fs.writeFileSync(path.join(dir, "silent"), "");
  if (stubborn) fs.writeFileSync(path.join(dir, "stubborn"), "");
  if (stalled) fs.writeFileSync(path.join(dir, "stalled"), stalled);
  if (loading) fs.writeFileSync(path.join(dir, "loading"), "");
  fs.writeFileSync(path.join(dir, "busy"), String(busy));
  fs.writeFileSync(path.join(dir, "log"), log);
  const file = path.join(dir, "s1.launch.json");
  const socketPath = path.join(dir, "s");
  const broker = listening ? listen(t, socketPath) : { state: () => null };
  const launch = { token: "fixture", command, args, cwd: dir, socketPath };
  fs.writeFileSync(file, JSON.stringify(launch));
  const recorded = (name) => readJson(path.join(dir, `${name}.json`));
  const asked = (route) => {
    const file = path.join(dir, "asked");
    return fs.existsSync(file) && fs.readFileSync(file, "utf8") === route;
  };
  t.after(() => {
    for (const name of ["serve", "tui"]) {
      const pid = recorded(name)?.pid;
      if (pid && alive(pid)) process.kill(pid, "SIGKILL");
    }
    fs.rmSync(dir, { recursive: true, force: true });
  });
  const env = {
    PATH: process.env.PATH,
    AGENTPIER_REQUEST_FILE: file,
    AGENTPIER_REQUEST_TOKEN: "fixture",
    OPENCODE_SERVER_USERNAME: "someone",
  };
  return {
    dir,
    file,
    env,
    recorded,
    asked,
    ...broker,
    has: (name) => fs.existsSync(path.join(dir, name)),
    /** `[port, password]` of every server started. */
    attempts: () =>
      fs
        .readFileSync(path.join(dir, "attempts"), "utf8")
        .trim()
        .split("\n")
        .map((line) => line.split(" ")),
    /** The server's plugins are loaded from now on. */
    loaded: () => fs.rmSync(path.join(dir, "loading")),
    quit: () => fs.writeFileSync(path.join(dir, "quit"), ""),
    /** Has the running server send one event. */
    emit: (type, data) =>
      fs.appendFileSync(path.join(dir, "events"), `${JSON.stringify([type, data])}\n`),
    start() {
      const child = spawn(process.execPath, [wrapper, file], {
        env,
        stdio: ["ignore", "pipe", "pipe"],
      });
      guardProcess(t, child);
      const run = { child, output: "", closed: once(child, "close") };
      for (const stream of [child.stdout, child.stderr])
        stream.on("data", (chunk) => (run.output += chunk));
      return run;
    },
  };
}

test(
  "the terminal UI attaches to a private server that ends with it",
  caseTimeout,
  async (t) => {
    const f = setup(t);
    const run = f.start();
    const tui = await until(() => f.recorded("tui"), "the terminal UI");
    const server = f.recorded("serve");

    const state = await until(f.state, "the server's address");
    assert.deepEqual(Object.keys(state).sort(), ["password", "pid", "url"]);
    assert.match(state.url, /^http:\/\/127\.0\.0\.1:\d+$/);
    assert.match(state.password, /^[0-9a-f]{64}$/);
    assert.equal(state.pid, server.pid);
    const client = openCodeClient(state);
    assert.equal((await client.get("/api/info")).data.pid, server.pid);
    // Exists before the terminal UI's first prompt.
    assert.equal((await client.get("/api/session/ses_pinned")).data.id, "ses_pinned");

    const { port } = new URL(state.url);
    assert.deepEqual(server.args, ["serve", "--hostname", "127.0.0.1", "--port", port]);
    assert.deepEqual(tui.args, ["--server", state.url, "--session", "ses_pinned"]);
    // The delivery of chat messages relies on the terminal's title (tui.titledConfig).
    assert.deepEqual(JSON.parse(tui.cli), { terminal: { title: true } });
    assert.equal(server.cli, undefined);
    for (const side of [server, tui]) {
      assert.equal(side.password, state.password);
      // The server would take another user name from here than the client uses.
      assert.equal(side.username, null);
      assert.equal(side.cwd, f.dir);
      assert.ok(!side.args.join(" ").includes(state.password));
    }

    f.quit();
    const [code] = await run.closed;
    assert.equal(code, 0, run.output);
    assert.equal(f.has("serve.term"), true, "the server got SIGTERM");
    await gone(server.pid);
    await until(() => !f.state(), "the end of the report");
    assert.deepEqual(
      fs.readdirSync(f.dir).filter((name) => name.includes("opencode-server")),
      [],
    );
    assert.equal(run.output, "", "server output stays out of the terminal");
  },
);

test("a server that stops first ends the terminal UI", caseTimeout, async (t) => {
  const f = setup(t);
  const run = f.start();
  await until(() => f.recorded("tui"), "the terminal UI");
  process.kill(f.recorded("serve").pid, "SIGKILL");
  const [code] = await run.closed;
  assert.notEqual(code, 0);
  assert.equal(run.output, "TUI closed\nThe OpenCode server stopped unexpectedly.\n");
  await until(() => !f.state(), "the end of the report");
});

test("a server that never answers ends the launch with 127", caseTimeout, async (t) => {
  const log = ["with PASSWORD", ...Array.from({ length: 25 }, (_, i) => `line ${i}`)];
  log.push("\u001b[31mpassword PASSWORD\u001b[0m");
  const f = setup(t, { silent: true, log: `${log.join("\n")}\n` });
  const written = t.mock.method(process.stderr, "write", () => true);
  const code = await runOpenCodeLaunch(f.file, { env: f.env, waitMs: 1500 });
  const output = written.mock.calls.map((call) => call.arguments[0]).join("");
  written.mock.restore();
  assert.equal(code, 127);
  // The last 20 lines of the server's output, without its password.
  const tail = [...log.slice(7, -1), "password [password]"];
  assert.equal(tail.length, 20);
  assert.equal(output, `${tail.join("\n")}\nThe OpenCode server did not start.\n`);
  assert.equal(f.attempts().length, 1, "only a taken port is tried again");
  assert.equal(f.recorded("tui"), null, "no terminal UI without a server");
  assert.deepEqual(f.reported, []);
  await gone(f.recorded("serve").pid);
});

test(
  "a command that cannot start ends the launch without the wait",
  caseTimeout,
  async (t) => {
    const f = setup(t);
    fs.rmSync(path.join(f.dir, "opencode.mjs"));
    const run = f.start();
    const [code] = await run.closed;
    assert.equal(code, 127);
    assert.equal(run.output, "The OpenCode server did not start.\n");
  },
);

// Until then the server lists OpenCode's own models without the configured one.
test(
  "the terminal UI and AgentPier get the server once its plugins are loaded",
  caseTimeout,
  async (t) => {
    const f = setup(t, { loading: true });
    const run = f.start();
    await until(() => f.recorded("serve"), "the server");
    // Several times what a launch takes that does not wait.
    await new Promise((resolve) => setTimeout(resolve, 1500));
    assert.equal(f.recorded("tui"), null);
    assert.deepEqual(f.reported, []);
    f.loaded();
    await until(() => f.recorded("tui"), "the terminal UI");
    await until(f.state, "the server's address");
    f.quit();
    assert.equal((await run.closed)[0], 0, run.output);
  },
);

test(
  "a plugin that never loads does not keep the terminal UI away",
  caseTimeout,
  async (t) => {
    const f = setup(t, { loading: true });
    const running = runOpenCodeLaunch(f.file, { env: f.env, pluginMs: 300 });
    await until(() => f.recorded("tui"), "the terminal UI");
    f.quit();
    assert.equal(await running, 0);
  },
);

test("a taken port is tried again with a new password", caseTimeout, async (t) => {
  const f = setup(t, { busy: 2 });
  const run = f.start();
  await until(() => f.recorded("tui"), "the terminal UI");
  const attempts = f.attempts();
  assert.equal(attempts.length, 3);
  assert.equal(new Set(attempts.map(([, password]) => password)).size, 3);
  const state = await until(f.state, "the server's address");
  assert.equal(f.reported.length, 1);
  assert.deepEqual([new URL(state.url).port, state.password], attempts[2]);
  f.quit();
  const [code] = await run.closed;
  assert.equal(code, 0);
  assert.equal(run.output, "");
});

test("a launch serves on the port its sandbox opened", caseTimeout, async (t) => {
  const reserved = net.createServer();
  await new Promise((resolve) => reserved.listen(0, "127.0.0.1", resolve));
  const { port } = reserved.address();
  await new Promise((resolve) => reserved.close(resolve));
  const f = setup(t);
  f.env.AGENTPIER_OPENCODE_PORT = String(port);
  const run = f.start();
  const state = await until(f.state, "the server's address");
  assert.equal(state.url, `http://127.0.0.1:${port}`);
  await until(() => f.recorded("tui"), "the terminal UI");
  f.quit();
  const [code] = await run.closed;
  assert.equal(code, 0, run.output);
});

// A profile that blocks the network opens one port only: a port that was taken for a
// moment is tried again before another one.
for (const [busy, kept] of [
  [1, true],
  [2, false],
])
  test(`a taken sandbox port: ${busy} failed attempt(s)`, caseTimeout, async (t) => {
    const reserved = net.createServer();
    await new Promise((resolve) => reserved.listen(0, "127.0.0.1", resolve));
    const { port } = reserved.address();
    await new Promise((resolve) => reserved.close(resolve));
    const f = setup(t, { busy });
    f.env.AGENTPIER_OPENCODE_PORT = String(port);
    const run = f.start();
    const state = await until(f.state, "the server's address");
    assert.equal(state.url === `http://127.0.0.1:${port}`, kept);
    await until(() => f.recorded("tui"), "the terminal UI");
    f.quit();
    const [code] = await run.closed;
    assert.equal(code, 0, run.output);
  });

// A nono sandbox denies `ps`, so the wrapper cannot write the receipt of a session
// the user opened in the terminal UI: the server outside does, told the terminal UI's
// process, which runs below the wrapper.
test("a switched conversation is claimed where ps cannot run", caseTimeout, async (t) => {
  const f = setup(t);
  const folder = path.join(f.dir, "native-sessions", "s1");
  fs.mkdirSync(folder, { recursive: true });
  const record = path.join(folder, "s1.launch.json");
  fs.writeFileSync(
    record,
    JSON.stringify({ id: "s1", token: "bind", tool: "opencode", cwd: f.dir }),
  );
  Object.assign(f.env, {
    AGENTPIER_NATIVE_BINDING_FILE: record,
    AGENTPIER_NATIVE_BINDING_TOKEN: "bind",
    PATH: path.join(f.dir, "no-programs"),
  });
  const run = f.start();
  await until(() => f.recorded("tui"), "the terminal UI");
  await until(f.state, "the server's address");
  f.emit("fixture.session", {
    info: { id: "ses_second", location: { directory: f.dir } },
  });
  f.emit("session.viewed", { sessionID: "ses_second" });
  const claim = await until(() => f.claims[0], "the claim");
  assert.equal(claim.providerSessionId, "ses_second");
  assert.equal(claim.token, "bind");
  assert.equal(claim.pid, f.recorded("tui").pid);
  f.quit();
  const [code] = await run.closed;
  assert.equal(code, 0, run.output);
});

test("three taken ports end the launch", caseTimeout, async (t) => {
  const f = setup(t, { busy: 9 });
  const run = f.start();
  const [code] = await run.closed;
  assert.equal(code, 127);
  assert.equal(f.attempts().length, 3);
  assert.match(run.output, /^Error: .* in use\?\nThe OpenCode server did not start\.\n$/);
});

test("a refused session is named and left to the terminal UI", caseTimeout, async (t) => {
  const f = setup(t, { args: ["--session", "bad"] });
  const run = f.start();
  await until(() => f.recorded("tui"), "the terminal UI");
  f.quit();
  const [code] = await run.closed;
  assert.equal(code, 0);
  assert.equal(
    run.output,
    "OpenCode did not create the session (400 InvalidRequestError).\n",
  );
});

test("a launch does not wait for AgentPier", caseTimeout, async (t) => {
  const f = setup(t, { listening: false });
  const run = f.start();
  await until(() => f.recorded("tui"), "the terminal UI");
  f.quit();
  const [code] = await run.closed;
  assert.equal(code, 0, run.output);
});

test("a launch that cannot report runs the terminal UI", caseTimeout, async (t) => {
  const f = setup(t);
  const { socketPath, ...launch } = readJson(f.file);
  assert.ok(socketPath);
  fs.writeFileSync(f.file, JSON.stringify(launch));
  const run = f.start();
  await until(() => f.recorded("tui"), "the terminal UI");
  f.quit();
  const [code] = await run.closed;
  assert.equal(code, 0);
  assert.equal(run.output, "This session cannot report its activity to AgentPier.\n");
});

for (const signal of ["SIGTERM", "SIGHUP"])
  test(`a terminal UI that ignores ${signal} is killed`, caseTimeout, async (t) => {
    const f = setup(t, { stubborn: true });
    const run = f.start();
    const tui = await until(() => f.recorded("tui"), "the terminal UI");
    const { pid } = f.recorded("serve");
    run.child.kill(signal);
    // The server does not wait for the terminal UI.
    await until(() => !alive(pid), "the server's end");
    const [code] = await run.closed;
    assert.notEqual(code, 0);
    assert.equal(alive(tui.pid), false);
    await until(() => !f.state(), "the end of the report");
  });

test("a wrong token starts nothing", async (t) => {
  const f = setup(t);
  await assert.rejects(
    runOpenCodeLaunch(f.file, { env: { ...f.env, AGENTPIER_REQUEST_TOKEN: "wrong" } }),
    /Invalid OpenCode launch/,
  );
  await assert.rejects(
    runOpenCodeLaunch(f.file, { env: { PATH: f.env.PATH } }),
    /Invalid OpenCode launch/,
  );
  assert.equal(f.recorded("serve"), null);
});

for (const signal of ["SIGTERM", "SIGHUP", "SIGKILL"])
  test(`no server outlives a wrapper ended by ${signal}`, caseTimeout, async (t) => {
    const f = setup(t);
    const run = f.start();
    const tui = await until(() => f.recorded("tui"), "the terminal UI");
    const { pid } = f.recorded("serve");
    run.child.kill(signal);
    await until(() => !alive(pid), "the server's end");
    await until(() => !f.state(), "the end of the report");
    if (signal === "SIGKILL") return; // Nobody is left to end the terminal UI.
    await run.closed;
    assert.equal(alive(tui.pid), false);
    assert.doesNotMatch(run.output, /unexpectedly/);
  });

test("a stop during the start opens no terminal UI", caseTimeout, async (t) => {
  const f = setup(t, { silent: true });
  const run = f.start();
  const { pid } = await until(() => f.recorded("serve"), "the server process");
  run.child.kill("SIGTERM");
  const [code] = await run.closed;
  assert.notEqual(code, 0);
  assert.equal(run.output, "");
  assert.equal(f.recorded("tui"), null);
  await gone(pid);
});

for (const signal of ["SIGHUP", "SIGTERM"])
  for (const [step, route, options] of [
    ["its session is created", "/api/session", { stalled: "/api/session" }],
    ["its plugins load", "/api/plugin", { loading: true }],
  ])
    test(`${signal} while ${step} leaves nothing`, caseTimeout, async (t) => {
      const f = setup(t, options);
      const run = f.start();
      await until(() => f.asked(route), route);
      const { pid, parent } = f.recorded("serve");
      const started = Date.now();
      run.child.kill(signal);
      const [code] = await run.closed;
      // At once: neither step is waited for.
      assert.ok(Date.now() - started < 5000);
      assert.notEqual(code, 0);
      assert.equal(run.output, "");
      await gone(pid);
      await gone(parent);
      assert.equal(f.recorded("tui"), null);
      assert.deepEqual(f.reported, []);
    });

/**
 * Stops the session and waits until its whole launch has ended. The leader of the
 * server's group outlives the server by the second its other processes get to end.
 */
async function stopLaunch(app, session, cli) {
  const pane = ["display-message", "-p", "-t", `${app.sessions.target(session.id)}:0.0`];
  const launcher = Number(await app.sessions.tmux([...pane, "#{pane_pid}"]));
  const { pid, parent } = cli.recorded("serve");
  // The launcher runs the wrapper, which the terminal UI names as its parent.
  const wrapper = cli.recorded("tui")?.parent;
  const started = [launcher, wrapper, parent, pid].filter(Boolean);
  assert.ok(started.every(alive));
  await app.sessions.stop(session.id);
  await until(() => !started.some(alive), "the launch's end");
}

test("a session closed while its plugins load leaves nothing", caseTimeout, async (t) => {
  const f = await applicationFixture(t);
  const app = f.application;
  const cli = setup(t, { loading: true });
  const command = app.accounts.command.bind(app.accounts);
  app.accounts.command = (id, _binaries, login, mode, options) =>
    command(id, { opencode: path.join(cli.dir, "opencode.mjs") }, login, mode, {
      ...options,
      cliVersion: "2.7.0",
    });
  const account = app.accounts.create({ name: "one", tool: "opencode" });
  const options = { accountId: account.id, cwd: f.project, agentbus: false };
  const session = await app.launch(options);
  await until(() => cli.asked("/api/plugin"), "the wait");
  await stopLaunch(app, session, cli);
  assert.equal(cli.recorded("tui"), null);
});

test(
  "AgentPier launches a session with the id it derived and its model inline",
  caseTimeout,
  async (t) => {
    const f = await applicationFixture(t);
    const app = f.application;
    const cli = setup(t);
    const command = app.accounts.command.bind(app.accounts);
    app.accounts.command = (id, _binaries, login, mode, options) =>
      command(id, { opencode: path.join(cli.dir, "opencode.mjs") }, login, mode, {
        ...options,
        cliVersion: "2.7.0",
      });
    const account = app.accounts.create({ name: "one", tool: "opencode" });
    const session = await app.launch({
      accountId: account.id,
      cwd: f.project,
      agentbus: false,
      launchMode: "auto",
      nativeModelId: "openai/gpt",
    });
    const pinned = cliDriver("opencode").binding.pinnedId(session.id);
    // Bound before anything runs.
    assert.equal(readJson(app.chat.file(session.id)).providerSessionId, pinned);
    const tui = await until(() => cli.recorded("tui"), "the terminal UI");
    assert.deepEqual(tui.args.slice(2), ["--auto", "--session", pinned]);
    assert.deepEqual(JSON.parse(tui.config).model, {
      providerID: "openai",
      model: "gpt",
    });
    const state = await until(
      () => app.requests.commands.serverState(session.id),
      "the server's address",
    );
    const bound = await app.bindings.resolve(session, { forInput: true });
    assert.equal(bound.id, pinned);
    assert.equal(bound.pid, cli.recorded("serve").pid);
    // AgentPier keeps the password in memory and shows it to nobody.
    for (const entry of fs.readdirSync(f.dataDir, { recursive: true })) {
      const file = path.join(f.dataDir, entry);
      if (fs.lstatSync(file).isFile())
        assert.ok(!fs.readFileSync(file).includes(state.password), entry);
    }
    for (const route of ["/api/state", `/api/sessions/${session.id}/requests`]) {
      const answer = await f.request(route);
      assert.equal(answer.status, 200, route);
      assert.ok(!(await answer.text()).includes(state.password), route);
    }
    // Chat input can be recovered after a restart without waiting for a receipt.
    const input = await chatInputSnapshot(app.sessions, session);
    assert.equal(input.providerSessionId, pinned);
    assert.ok(input.recoveryGeneration);
    await stopLaunch(app, session, cli);
  },
);

test(
  "a launch reports its session and follows the one the user opens",
  caseTimeout,
  async (t) => {
    const f = await applicationFixture(t);
    const app = f.application;
    const cli = setup(t);
    const command = app.accounts.command.bind(app.accounts);
    app.accounts.command = (id, _binaries, login, mode, options) =>
      command(id, { opencode: path.join(cli.dir, "opencode.mjs") }, login, mode, {
        ...options,
        cliVersion: "2.7.0",
      });
    const account = app.accounts.create({ name: "one", tool: "opencode" });
    const session = await app.launch({
      accountId: account.id,
      cwd: f.project,
      agentbus: false,
    });
    const activity = () => app.bindings.activity(session);
    const pinned = cliDriver("opencode").binding.pinnedId(session.id);
    await until(() => activity()?.state === "idle", "the first report");
    await until(() => app.requests.commands.connected(session.id), "the channel");

    const text = { sessionID: pinned, assistantMessageID: "msg_1", ordinal: 0 };
    cli.emit("session.execution.started", { sessionID: pinned });
    cli.emit("session.text.started", text);
    cli.emit("session.text.delta", { ...text, delta: "Live" });
    const replies = () => app.chatStreams.replies.runs(session.id);
    await until(() => replies()["msg_1:0"]?.text === "Live", "the live reply");
    assert.deepEqual([activity().state, activity().event], ["working", "turn/started"]);
    cli.emit("session.execution.succeeded", { sessionID: pinned });
    await until(() => activity().state === "idle", "the turn's end");
    assert.equal(activity().event, "turn/completed");
    await until(() => !replies()["msg_1:0"], "the reply's end");

    const state = app.requests.commands.serverState(session.id);
    await openCodeClient(state).post("/api/session", { id: "ses_second" });
    assert.equal((await app.bindings.resolve(session)).id, pinned);
    cli.emit("session.viewed", { sessionID: "ses_second", idle: 1 });
    let bound;
    for (const end = Date.now() + settleMs; Date.now() < end;) {
      bound = await app.bindings.resolve(session, { forInput: true });
      if (bound.id !== pinned) break;
      await new Promise((resolve) => setTimeout(resolve, 20));
    }
    assert.equal(bound.id, "ses_second");
    assert.equal(bound.pid, state.pid);
    cli.emit("session.execution.started", { sessionID: "ses_second" });
    await until(() => activity().state === "working", "the second session's turn");
    await stopLaunch(app, session, cli);
    // A resume continues what the user saw last.
    const stopped = await app.sessions.get(session.id);
    assert.equal((await app.bindings.resolve(stopped)).id, "ses_second");
  },
);

for (const launchMode of [undefined, "auto"])
  test(
    `a task profile launches behind the private server (${launchMode ?? "its own mode"})`,
    caseTimeout,
    async (t) => {
      const f = await applicationFixture(t);
      const app = f.application;
      const cli = setup(t);
      const command = app.accounts.command.bind(app.accounts);
      app.accounts.command = (id, _binaries, login, mode, options) =>
        command(id, { opencode: path.join(cli.dir, "opencode.mjs") }, login, mode, {
          ...options,
          cliVersion: "2.7.0",
        });
      let created;
      const create = app.sessions.create.bind(app.sessions);
      app.sessions.create = (options) => create((created = options));
      const account = app.accounts.create({ name: "one", tool: "opencode" });
      const { profiles } = await (await f.request("/api/pipeline-profiles")).json();
      const seed = profiles.find((profile) => profile.seedKey === "implementer");
      const stored = await f.request("/api/pipeline-profiles", {
        method: "POST",
        body: {
          ...seed,
          name: "Profile",
          config: {
            ...seed.config,
            accountId: account.id,
            cliTool: "opencode",
            permissions: { mode: "auto" },
            models: { default: "openai/gpt", available: ["openai/gpt"] },
          },
        },
      });
      assert.equal(stored.status, 201, await stored.clone().text());
      const { profile } = await stored.json();
      const launched = await f.request(`/api/pipeline-profiles/${profile.id}/launch`, {
        method: "POST",
        body: { cwd: f.project, agentbus: false, params: {}, launchMode },
      });
      assert.equal(launched.status, 201, await launched.clone().text());
      const { session } = await launched.json();
      const pinned = cliDriver("opencode").binding.pinnedId(session.id);

      const record = app.requests.file(session.id);
      assert.equal(created.command, process.execPath);
      assert.deepEqual(created.args, [wrapper, record]);
      const { command: binary, args } = readJson(record);
      assert.equal(binary, path.join(cli.dir, "opencode.mjs"));
      assert.equal(args[args.indexOf("--session") + 1], pinned);
      assert.equal(args.filter((arg) => arg === "--session").length, 1);
      assert.equal(args.filter((arg) => arg === "--auto").length, 1);
      assert.equal(args.at(-2), "--prompt");
      assert.ok(args.at(-1).length > 0);

      assert.equal(readJson(app.chat.file(session.id)).providerSessionId, pinned);
      const tui = await until(() => cli.recorded("tui"), "the terminal UI");
      assert.equal(tui.args[0], "--server");
      assert.deepEqual(tui.args.slice(2), args);
      await until(
        () => app.requests.commands.serverState(session.id),
        "the server's address",
      );
      const bound = await app.bindings.resolve(session, { forInput: true });
      assert.equal(bound.id, pinned);
      await stopLaunch(app, session, cli);
    },
  );

test(
  "a subagent the chat lists is stopped from the task sheet",
  caseTimeout,
  async (t) => {
    const f = await applicationFixture(t);
    const app = f.application;
    const cli = setup(t);
    const command = app.accounts.command.bind(app.accounts);
    app.accounts.command = (id, _binaries, login, mode, options) =>
      command(id, { opencode: path.join(cli.dir, "opencode.mjs") }, login, mode, {
        ...options,
        cliVersion: "2.7.0",
      });
    const account = app.accounts.create({ name: "one", tool: "opencode" });
    const session = await app.launch({
      accountId: account.id,
      cwd: f.project,
      agentbus: false,
    });
    const pinned = cliDriver("opencode").binding.pinnedId(session.id);
    await until(() => app.requests.commands.serverState(session.id), "the server");
    await until(
      () => app.bindings.activity(session)?.state === "idle",
      "the first report",
    );
    const info = (id, extra) => ({
      id,
      time: { created: 1, updated: 2 },
      location: { directory: cli.recorded("serve").cwd },
      ...extra,
    });
    const call = {
      type: "tool",
      id: "call_1",
      name: "subagent",
      state: {
        status: "completed",
        input: { agent: "general", description: "Look around", prompt: "Look" },
        content: [],
        metadata: { sessionID: "ses_child", status: "running" },
      },
      time: { created: 3 },
    };
    const time = { created: 3, completed: 4 };
    cli.emit("fixture.session", {
      info: info(pinned),
      messages: [{ id: "msg_1", type: "assistant", time, content: [call] }],
    });
    cli.emit("fixture.session", {
      info: info("ses_child", { parentID: pinned }),
      running: true,
    });
    cli.emit("session.created", { sessionID: "ses_child", parentID: pinned });
    cli.emit("session.execution.started", { sessionID: "ses_child" });
    const child = async () => {
      const { observability } = await app.chat.read(session.id);
      return observability?.subagents?.find((agent) => agent.id === "ses_child");
    };
    const listed = async (status) => {
      for (const end = Date.now() + settleMs; Date.now() < end;) {
        const agent = await child();
        // Messages and subagents are two requests: a read in between knows no task yet.
        if (agent?.status === status && agent.task) return agent;
        await new Promise((resolve) => setTimeout(resolve, 50));
      }
      assert.fail(`the subagent is not ${status}: ${JSON.stringify(await child())}`);
    };
    assert.equal((await listed("running")).task, "Look around");
    const stop = await f.request(`/api/sessions/${session.id}/tasks/ses_child/stop`, {
      method: "POST",
      body: {},
    });
    assert.ok(stop.ok, await stop.text());
    await listed("stopped");
    const client = openCodeClient(app.requests.commands.serverState(session.id));
    const { data } = await client.get("/api/session/ses_child");
    assert.equal(data.outcome, "interrupted");
    await stopLaunch(app, session, cli);
  },
);
