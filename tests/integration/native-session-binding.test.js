import test from "node:test";
import { spawnSync } from "node:child_process";
import { setTimeout as delay } from "node:timers/promises";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { parse } from "smol-toml";
import {
  NativeSessionBinding,
  recordNativeSession,
} from "../../server/features/sessions/native-session-binding.js";
import { hookOwner } from "../../server/features/sessions/native-session-receipt.js";
import { chatInputSnapshot } from "../../server/features/sessions/session-chat-input.js";
import { AccountStore } from "../../server/features/accounts/account-store.js";
import { ChatStore } from "../../server/features/chat/chat-store.js";
function setup(t) {
  const root = fs.realpathSync(
    fs.mkdtempSync(path.join(os.tmpdir(), "agentpier-binding-")),
  );
  const cwd = path.join(root, "project");
  fs.mkdirSync(cwd);
  const accounts = new AccountStore({ dataDir: path.join(root, "data"), home: root });
  const bindings = new NativeSessionBinding({ dataDir: accounts.dataDir, accounts });
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  return { root, cwd, accounts, bindings };
}
async function launch(ctx, id, tool, options = {}) {
  const account = ctx.accounts.create({ name: id, tool });
  const prepared = await ctx.bindings.prepare({
    id,
    account,
    cwd: ctx.cwd,
    launch: {
      command: process.execPath,
      args: [],
      env: ctx.accounts.environment(account.id),
      ...options,
    },
  });
  return {
    prepared,
    session: {
      id,
      tool,
      accountId: account.id,
      cwd: ctx.cwd,
      status: "running",
      nativeBinding: prepared.nativeBinding,
    },
  };
}
test("binding adapters are session-only, merge existing Codex hooks and remain independent of AgentBus", async (t) => {
  const ctx = setup(t);
  const args = [
    "--yolo",
    "-c",
    'hooks.SessionStart=[{hooks=[{type="command",command="existing hook"}]}]',
  ];
  const { prepared } = await launch(ctx, "codex-one", "codex", { args });
  assert.equal(prepared.nativeBinding.enabled, true);
  assert.equal(prepared.env.AGENTBUS_HOME, undefined);
  assert.equal(prepared.args[0], "--yolo");
  const hook = prepared.args.find((value) => value.startsWith("hooks.SessionStart="));
  assert.equal(parse(hook).hooks.SessionStart.length, 2);
  assert.match(hook, /existing hook/);
  assert.ok(!prepared.args.some((value) => value.includes("bypass-hook-trust")));
});
test("concurrent sessions in the same cwd bind only their exact receipt and survive server restart", async (t) => {
  const ctx = setup(t);
  const first = await launch(ctx, "first", "codex");
  const second = await launch(ctx, "second", "codex");
  recordNativeSession({ session_id: "native-first", cwd: ctx.cwd }, first.prepared.env, {
    pid: process.pid,
  });
  recordNativeSession(
    { session_id: "native-second", cwd: ctx.cwd },
    second.prepared.env,
    { pid: process.pid },
  );
  assert.equal((await ctx.bindings.resolve(first.session)).id, "native-first");
  assert.equal((await ctx.bindings.resolve(second.session)).id, "native-second");
  const restarted = new NativeSessionBinding({
    dataDir: ctx.accounts.dataDir,
    accounts: ctx.accounts,
  });
  assert.equal((await restarted.resolve(first.session)).id, "native-first");
  assert.equal(
    await restarted.resolve({ ...first.session, accountId: second.session.accountId }),
    null,
  );
  assert.equal(await restarted.resolve({ ...first.session, cwd: ctx.root }), null);
});
for (const tool of ["codex", "claude"])
  test(`${tool} reader follows native clear/resume identity without listing candidates`, async (t) => {
    const ctx = setup(t);
    const { prepared, session } = await launch(ctx, "chat-native", tool);
    let reads = 0;
    const history = {
      list: async () => {
        throw Error("must not guess");
      },
      read: async (_session, id) => {
        reads++;
        return { messages: [{ id: "one", role: "assistant", text: id }], tasks: [] };
      },
    };
    const store = new ChatStore({
      dataDir: ctx.accounts.dataDir,
      sessions: { get: async () => session },
      history,
      bindings: ctx.bindings,
    });
    assert.equal((await store.read(session.id)).availability, "waiting");
    recordNativeSession({ session_id: "exact-native", cwd: ctx.cwd }, prepared.env, {
      pid: process.pid,
    });
    assert.equal((await store.read(session.id)).providerSessionId, "exact-native");
    assert.equal(reads, 1);
    recordNativeSession({ session_id: "next-native", cwd: ctx.cwd }, prepared.env, {
      pid: process.pid,
    });
    assert.equal((await store.read(session.id)).providerSessionId, "next-native");
    assert.equal(reads, 2);
  });
test("receipt integrity rejects wrong tokens, cwd, traversal, symlinks and a competing live process", async (t) => {
  const ctx = setup(t);
  const { prepared, session } = await launch(ctx, "safe", "codex");
  assert.throws(() =>
    recordNativeSession({ session_id: "../escape", cwd: ctx.cwd }, prepared.env, {
      pid: process.pid,
    }),
  );
  assert.throws(() =>
    recordNativeSession({ session_id: "native", cwd: ctx.root }, prepared.env, {
      pid: process.pid,
    }),
  );
  assert.throws(() =>
    recordNativeSession(
      { session_id: "native", cwd: ctx.cwd },
      { ...prepared.env, AGENTPIER_NATIVE_BINDING_TOKEN: "wrong" },
      { pid: process.pid },
    ),
  );
  recordNativeSession({ session_id: "native", cwd: ctx.cwd }, prepared.env, {
    pid: process.pid,
  });
  assert.throws(
    () =>
      recordNativeSession({ session_id: "other", cwd: ctx.cwd }, prepared.env, {
        pid: process.ppid,
      }),
    /different|anderer|nested/,
  );
  const receipt = prepared.env.AGENTPIER_NATIVE_BINDING_FILE.replace(
    ".launch.json",
    ".receipt.json",
  );
  fs.unlinkSync(receipt);
  const outside = path.join(ctx.root, "outside");
  fs.writeFileSync(outside, "{}");
  fs.symlinkSync(outside, receipt);
  assert.equal(await ctx.bindings.resolve(session), null);
  assert.throws(() =>
    recordNativeSession({ session_id: "native", cwd: ctx.cwd }, prepared.env, {
      pid: process.pid,
    }),
  );
  assert.equal(fs.readFileSync(outside, "utf8"), "{}");
});

test("runtime Codex binding uses only the exact child with its own writer lock and rollout, including npm launchers", async (t) => {
  const { resolveCodexProcess } =
    await import("../../server/features/sessions/native-session-process.js");
  const { ProviderHistory } =
    await import("../../server/features/chat/provider-history.js");
  const ctx = setup(t);
  const { session, prepared } = await launch(ctx, "runtime", "codex");
  const env = ctx.accounts.environment(session.accountId);
  const root = env.CODEX_HOME;
  fs.mkdirSync(path.join(root, "thread-writer-locks"), { recursive: true });
  fs.mkdirSync(path.join(root, "sessions"), { recursive: true });
  const lock = path.join(root, "thread-writer-locks/native-exact.lock");
  fs.writeFileSync(lock, "");
  const rollout = path.join(root, "sessions/rollout.jsonl");
  fs.writeFileSync(
    rollout,
    JSON.stringify({
      type: "session_meta",
      payload: { id: "native-exact", cwd: ctx.cwd },
    }) + "\n",
  );
  const pkg = path.join(ctx.root, "node_modules/@openai/codex");
  fs.mkdirSync(path.join(pkg, "bin"), { recursive: true });
  fs.writeFileSync(
    path.join(pkg, "package.json"),
    JSON.stringify({ name: "@openai/codex" }),
  );
  const executable = path.join(pkg, "bin/codex.js");
  fs.writeFileSync(executable, "// fixture");
  const triple = `${process.arch === "arm64" ? "aarch64" : "x86_64"}-${process.platform === "darwin" ? "apple-darwin" : "unknown-linux-musl"}`;
  const native = path.join(pkg, "vendor", triple, "bin/codex");
  fs.mkdirSync(path.dirname(native), { recursive: true });
  fs.writeFileSync(native, "");
  let files = [lock, rollout];
  let stamp = "first";
  const probe = {
    children: async (pid) => (pid === 101 ? [102] : []),
    executable: async (pid) => (pid === 102 ? native : process.execPath),
    files: async () => files,
    start: async () => stamp,
  };
  const history = new ProviderHistory({ accounts: ctx.accounts, home: ctx.root });
  t.after(() => history.close());
  const options = {
    accounts: ctx.accounts,
    history,
    executable,
    probe,
    sessions: { target: (id) => "=" + id, tmux: async () => "101" },
  };
  assert.deepEqual(await resolveCodexProcess(session, options), {
    id: "native-exact",
    source: "native-process",
    pid: 102,
  });
  const remote = {
    ...options,
    probe: {
      ...probe,
      children: async (pid) => ({ 101: [102, 103], 103: [104] })[pid] || [],
      executable: async (pid) => ([102, 104].includes(pid) ? native : process.execPath),
      files: async (pid) => (pid === 104 ? files : []),
    },
  };
  assert.deepEqual(
    await resolveCodexProcess(session, remote),
    { id: "native-exact", source: "native-process", pid: 104 },
    "the remote TUI has no rollout; its deeper owned app-server holds the writer lock",
  );
  const remoteBindings = new NativeSessionBinding({
    dataDir: ctx.accounts.dataDir,
    accounts: ctx.accounts,
    sessions: options.sessions,
    history,
    processOptions: { executable, probe: remote.probe },
  });
  assert.equal(
    (await remoteBindings.resolve(session, { forInput: true }))?.id,
    "native-exact",
    "chat can resume before any native hook receipt arrives",
  );
  assert.equal(
    await resolveCodexProcess(session, {
      ...remote,
      probe: { ...remote.probe, files: async () => files },
    }),
    null,
    "multiple matching native owners remain ambiguous",
  );
  const childRollout = path.join(root, "sessions/child.jsonl");
  const childLock = path.join(root, "thread-writer-locks/child.lock");
  fs.writeFileSync(childLock, "");
  fs.writeFileSync(
    childRollout,
    JSON.stringify({
      type: "session_meta",
      payload: {
        id: "child",
        cwd: ctx.cwd,
        source: { subagent: { thread_spawn: { parent_thread_id: "native-exact" } } },
      },
    }) + "\n",
  );
  files = [lock, rollout, childLock, childRollout];
  assert.equal((await resolveCodexProcess(session, options))?.id, "native-exact");
  files = [rollout];
  assert.equal(await resolveCodexProcess(session, options), null);
  files = [lock, rollout];
  assert.equal(await resolveCodexProcess({ ...session, cwd: ctx.root }, options), null);
  const bindings = new NativeSessionBinding({
    dataDir: ctx.accounts.dataDir,
    accounts: ctx.accounts,
    sessions: options.sessions,
    history,
    processOptions: { executable, probe },
  });
  const legacy = { ...session, nativeBinding: undefined };
  const fakeHistory = {
    read: async (_session, id) => ({
      messages: [{ id: "one", role: "assistant", text: id }],
      tasks: [],
    }),
  };
  const chat = new ChatStore({
    dataDir: ctx.accounts.dataDir,
    sessions: { get: async () => legacy },
    history: fakeHistory,
    bindings,
  });
  chat.initialize(legacy, "old-manual");
  assert.equal((await chat.read(legacy.id)).providerSessionId, "native-exact");
  assert.equal(await bindings.resolve({ ...legacy, cwd: ctx.root }), null);
  assert.equal(await bindings.resolve({ ...legacy, status: "stopped" }), null);
  recordNativeSession({ session_id: "old-receipt", cwd: ctx.cwd }, prepared.env, {
    pid: process.pid,
  });
  const upgraded = path.join(ctx.root, "new-codex");
  fs.writeFileSync(upgraded, "");
  const afterUpgrade = new NativeSessionBinding({
    dataDir: ctx.accounts.dataDir,
    accounts: ctx.accounts,
    sessions: options.sessions,
    history,
    processOptions: {
      executable: upgraded,
      probe: {
        ...probe,
        children: async (pid) =>
          ({ 101: [103], 103: [104], 104: [105], 105: [process.pid] })[pid] || [],
        executable: async (pid) => (pid === process.pid ? native : process.execPath),
      },
    },
  });
  files = [lock, rollout, childLock, childRollout];
  assert.equal(
    (await afterUpgrade.resolve(session, { forInput: true }))?.id,
    "native-exact",
  );
  files = [];
  // A live receipt can outlast /clear; writes must not use its old thread or a cached result.
  assert.equal(await afterUpgrade.resolve(session, { forInput: true }), null);
  files = [lock, rollout];
  let verifiedChecks = 0;
  assert.equal(
    await resolveCodexProcess(session, {
      ...options,
      verifyRuntime: (pid) => pid === 102 && ++verifiedChecks === 1,
    }),
    null,
  );
  probe.start = async () => {
    const before = stamp;
    stamp = "reused";
    return before;
  };
  assert.equal(await resolveCodexProcess(session, options), null);
});
test("process probes read macOS metadata and Linux proc files without native input", async (t) => {
  const { processProbe } =
    await import("../../server/features/sessions/native-session-process.js");
  const ctx = setup(t);
  const calls = [];
  const mac = processProbe({
    platform: "darwin",
    run: async (command, args) => {
      calls.push([command, args]);
      return {
        stdout: command.endsWith("pgrep")
          ? "102\n"
          : command.endsWith("lsof")
            ? "p102\nn/a/rollout.jsonl\n"
            : "/a/codex\n",
      };
    },
  });
  assert.deepEqual(await mac.children(101), [102]);
  assert.equal(await mac.executable(102), "/a/codex");
  assert.deepEqual(await mac.files(102), ["/a/rollout.jsonl"]);
  assert.ok(calls.every(([cmd]) => path.isAbsolute(cmd)));
  const procRoot = path.join(ctx.root, "proc");
  fs.mkdirSync(path.join(procRoot, "101/task/101"), { recursive: true });
  fs.mkdirSync(path.join(procRoot, "102/fd"), { recursive: true });
  fs.writeFileSync(path.join(procRoot, "101/task/101/children"), "102 ");
  fs.symlinkSync(process.execPath, path.join(procRoot, "102/exe"));
  fs.symlinkSync("/a/rollout.jsonl", path.join(procRoot, "102/fd/3"));
  const linux = processProbe({ platform: "linux", procRoot });
  assert.deepEqual(await linux.children(101), [102]);
  assert.equal(await linux.executable(102), process.execPath);
  assert.deepEqual(await linux.files(102), ["/a/rollout.jsonl"]);
});
test("an OpenCode session is bound to its pinned id without a receipt, with its server's pid", async (t) => {
  const ctx = setup(t);
  const args = ["--auto", "--session", "ses_pinned"];
  const { session } = await launch(ctx, "pinned", "opencode", { args });
  // The server is not up yet: the chat knows its session, input needs a live process.
  assert.equal((await ctx.bindings.resolve(session)).id, "ses_pinned");
  assert.equal((await ctx.bindings.resolve(session)).pid, undefined);
  assert.equal((await ctx.bindings.resolve(session)).starting, true);
  assert.equal(await ctx.bindings.resolve(session, { forInput: true }), null);

  const state = { url: "http://127.0.0.1:1", password: "secret", pid: process.pid };
  ctx.bindings.serverState = (id) => (id === session.id ? state : null);
  for (const options of [{}, { forInput: true }]) {
    const bound = await ctx.bindings.resolve(session, options);
    assert.equal(bound.id, "ses_pinned");
    assert.equal(bound.pid, process.pid);
    assert.equal(bound.starting, undefined);
    assert.ok(!JSON.stringify(bound).includes("secret"));
  }
  const stopped = { ...session, status: "stopped" };
  assert.equal((await ctx.bindings.resolve(stopped)).id, "ses_pinned");
  assert.equal((await ctx.bindings.resolve(stopped)).pid, undefined);
  assert.equal((await ctx.bindings.resolve(stopped)).starting, undefined);
  // The record belongs to this account and project alone.
  assert.equal(await ctx.bindings.resolve({ ...session, accountId: "other" }), null);
  assert.equal(await ctx.bindings.resolve({ ...session, cwd: ctx.root }), null);
});
test("an OpenCode session from before the pinned id keeps its receipt", async (t) => {
  const ctx = setup(t);
  const { prepared, session } = await launch(ctx, "before", "opencode");
  assert.equal(await ctx.bindings.resolve(session), null);
  recordNativeSession({ session_id: "ses_old", cwd: ctx.cwd }, prepared.env, {
    pid: process.pid,
  });
  assert.equal((await ctx.bindings.resolve(session)).id, "ses_old");
});
test("Shell skips reader APIs", async (t) => {
  const ctx = setup(t);
  const { session } = await launch(ctx, "route", "opencode");
  const shell = { ...session, tool: "shell" };
  const chat = new ChatStore({
    dataDir: ctx.accounts.dataDir,
    sessions: { get: async () => shell },
    history: {
      list: () => {
        throw Error("must not list");
      },
    },
    bindings: ctx.bindings,
  });
  assert.equal((await chat.read(shell.id)).availability, "unsupported");
  await assert.rejects(chat.choices(shell.id), { status: 409 });
  await assert.rejects(chat.bind(shell.id, "native"), { status: 409 });
  assert.equal(
    (await ctx.bindings.prepare({ account: { tool: "shell" }, launch: { args: [] } }))
      .nativeBinding.enabled,
    false,
  );
});

test("discarding a session removes its temporary folder, also an unreadable one", async (t) => {
  const dataDir = fs.realpathSync(
    fs.mkdtempSync(path.join(os.tmpdir(), "agentpier-nb-")),
  );
  t.after(() => fs.rmSync(dataDir, { recursive: true, force: true }));
  const own = path.join(dataDir, "native-sessions", "s1");
  const locked = path.join(own, "t-abc123", "locked");
  fs.mkdirSync(locked, { recursive: true });
  fs.writeFileSync(path.join(locked, "file"), "x");
  fs.chmodSync(locked, 0o000);
  t.after(() => fs.existsSync(locked) && fs.chmodSync(locked, 0o700));
  await new NativeSessionBinding({ dataDir }).discard("s1");
  assert.equal(fs.existsSync(own), false);
});

for (const shell of ["/bin/sh", "/bin/dash"])
  test(`a CLI under another process name is bound by itself, not by the ${shell} of its hook`, async (t) => {
    if (!fs.existsSync(shell)) return t.skip(`no ${shell}`);
    const ctx = setup(t);
    const { prepared, session } = await launch(ctx, "renamed", "claude");
    const plugin = path.join(
      prepared.args[prepared.args.indexOf("--plugin-dir") + 1],
      "hooks/hooks.json",
    );
    const { command } = JSON.parse(fs.readFileSync(plugin, "utf8")).hooks.SessionStart[0]
      .hooks[0];
    // The `; exit` keeps any shell above the hook, as dash stays there by itself.
    const cli = path.join(ctx.root, "renamed-cli.mjs");
    fs.writeFileSync(
      cli,
      `import { spawnSync } from "node:child_process";
      import fs from "node:fs";
      const input = JSON.stringify({ hook_event_name: "SessionStart", session_id: "native", cwd: process.cwd() });
      spawnSync(${JSON.stringify(shell)}, ["-c", ${JSON.stringify(`${command}; exit 0`)}], { input });
      fs.writeFileSync("hooked", String(process.pid));
      setInterval(() => {}, 1000);`,
    );
    // Started in the background of a process that ends: whoever runs this test may itself
    // be a coding CLI, which would be found by its name above the hook.
    const starter = `import { spawn } from "node:child_process";
      spawn(process.execPath, [process.argv[1]], { detached: true, stdio: "ignore" }).unref();`;
    spawnSync(process.execPath, ["--input-type=module", "-e", starter, cli], {
      cwd: ctx.cwd,
      env: { ...process.env, ...prepared.env, AGENTBUS_RUNTIME_PID: "" },
    });
    const hooked = path.join(ctx.cwd, "hooked");
    for (let tries = 0; tries < 100 && !fs.existsSync(hooked); tries++) await delay(100);
    await delay(100);
    const pid = Number(fs.readFileSync(hooked, "utf8"));
    t.after(() => process.kill(pid, "SIGKILL"));
    // A process start is known to the second only.
    await delay(1100);
    assert.equal(ctx.bindings.verifiedReceipt(session)?.pid, pid);
    // What a chat message checks before it is typed.
    const snapshot = await chatInputSnapshot(
      {
        directory: path.join(ctx.accounts.dataDir, "sessions"),
        target: (id) => id,
        tmux: async () => `%1|${pid}|1|2|0|80|24|0|title\n❯ `,
      },
      session,
    );
    assert.equal(snapshot.providerSessionId, "native");
  });

test("the process above a hook is the nearest one that is no command shell", () => {
  const owner = (...chain) =>
    hookOwner(1000, {
      parent: (pid) => (pid - 1000 < chain.length ? pid + 1 : 1),
      argsOf: (pid) => chain[pid - 1001],
    }) - 1001;
  const launcher = "/usr/bin/node /app/server/terminal-launcher.js /x.json";
  assert.equal(owner("/opt/claude-next --plugin-dir /x", launcher), 0);
  assert.equal(owner("/bin/sh -c '/usr/bin/node' '/app/hook.js'", "claude-next"), 1);
  assert.equal(owner("bash -l -c x", "sh -c y", "claude-next", launcher), 2);
  assert.equal(owner("/usr/bin/zsh -lc x", "claude-next"), 1);
  // A CLI that is itself a script run by a shell, and one whose arguments name a shell.
  assert.equal(owner("sh -c x", "/bin/sh /opt/bin/claude --resume -c", launcher), 1);
  assert.equal(owner("codex-next -c hooks.Stop=[sh -c x]", launcher), 0);
  // Nothing readable, or shells all the way up: the parent, as before.
  assert.equal(owner(null, null), 0);
  assert.equal(owner("sh -c x", "sh -c y"), 0);
});
