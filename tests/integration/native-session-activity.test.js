import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { execFile } from "node:child_process";
import { promisify } from "node:util";
import { fileURLToPath } from "node:url";
import { PassThrough } from "node:stream";
import { once } from "node:events";
import WebSocket from "ws";
import { NativeSessionBinding } from "../../server/features/sessions/native-session-binding.js";
import { recordNativeActivity } from "../../server/features/sessions/native-session-activity.js";
import { SessionActivity } from "../../server/features/sessions/session-activity.js";
import { AccountStore } from "../../server/features/accounts/account-store.js";
import { serverMessages } from "../../server/lib/i18n/de.js";
import { createCodexProxy } from "../../server/features/requests/codex-proxy.js";

const run = promisify(execFile);
const hookScript = fileURLToPath(
  new URL("../../server/features/sessions/native-session-binding.js", import.meta.url),
);
function setup(t) {
  const root = fs.realpathSync(
    fs.mkdtempSync(path.join(os.tmpdir(), "agentpier-activity-")),
  );
  const cwd = path.join(root, "project");
  fs.mkdirSync(cwd);
  const accounts = new AccountStore({ dataDir: path.join(root, "data"), home: root });
  const bindings = new NativeSessionBinding({ dataDir: accounts.dataDir, accounts });
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  return { root, cwd, accounts, bindings };
}
async function launch(ctx, id, tool, replace = false) {
  const account = ctx.accounts.create({ name: id, tool });
  const prepared = await ctx.bindings.prepare({
    id,
    account,
    cwd: ctx.cwd,
    replace,
    launch: {
      command: process.execPath,
      args: [],
      env: ctx.accounts.environment(account.id),
    },
  });
  const session = {
    id,
    tool,
    accountId: account.id,
    cwd: ctx.cwd,
    status: "running",
    nativeBinding: prepared.nativeBinding,
  };
  return { account, prepared, session };
}
// Runs the hook exactly as Claude Code does: the command from hooks.json, payload on stdin.
async function hook(prepared, payload) {
  const child = run(process.execPath, [hookScript, "--record"], {
    env: {
      PATH: process.env.PATH,
      AGENTPIER_NATIVE_BINDING_FILE: prepared.env.AGENTPIER_NATIVE_BINDING_FILE,
      AGENTPIER_NATIVE_BINDING_TOKEN: prepared.env.AGENTPIER_NATIVE_BINDING_TOKEN,
    },
  });
  child.child.stdin.end(JSON.stringify(payload));
  return child;
}

test("Claude launches get async activity hooks in their own plugin", async (t) => {
  const ctx = setup(t);
  const { prepared } = await launch(ctx, "claude-hooks", "claude");
  const plugins = prepared.args.filter((_, i) => prepared.args[i - 1] === "--plugin-dir");
  const activity = plugins.find((dir) => dir.endsWith("claude-hooks.claude-activity"));
  assert.ok(activity, "activity plugin is passed to Claude Code");
  const { hooks } = JSON.parse(fs.readFileSync(path.join(activity, "hooks/hooks.json")));
  assert.deepEqual(Object.keys(hooks).sort(), [
    "Elicitation",
    "PermissionRequest",
    "PreToolUse",
    "SessionEnd",
    "Stop",
    "StopFailure",
  ]);
  assert.equal(hooks.PreToolUse[0].matcher, "AskUserQuestion");
  for (const [entry] of Object.values(hooks)) {
    assert.equal(entry.hooks[0].async, true);
    assert.match(entry.hooks[0].command, /native-session-binding\.js' '--record'$/);
  }
  // The identity plugin keeps its synchronous hooks and is unchanged otherwise.
  const reader = plugins.find((dir) => dir.endsWith("claude-hooks.claude"));
  assert.deepEqual(
    Object.keys(JSON.parse(fs.readFileSync(path.join(reader, "hooks/hooks.json"))).hooks),
    ["SessionStart", "UserPromptSubmit"],
  );
});

test("the hook records activity for the current launch only, and SessionActivity prefers it", async (t) => {
  const ctx = setup(t);
  const { prepared, session } = await launch(ctx, "claude-live", "claude");
  assert.equal(ctx.bindings.activity(session), null, "no report before the first hook");
  await hook(prepared, {
    hook_event_name: "Stop",
    session_id: "11111111-1111-4111-8111-111111111111",
    cwd: ctx.cwd,
    background_tasks: [{ id: "b1", type: "shell", status: "running" }],
  });
  const stopped = ctx.bindings.activity(session);
  assert.equal(stopped.state, "working");
  assert.equal(stopped.background, 1);
  assert.equal(stopped.event, "Stop");
  // An activity-only event never rebinds the conversation.
  assert.equal(
    fs.existsSync(
      prepared.env.AGENTPIER_NATIVE_BINDING_FILE.replace("launch", "receipt"),
    ),
    false,
  );
  // An async hook that finishes late cannot overwrite a newer report.
  assert.equal(
    recordNativeActivity(
      { state: "idle", event: "Stop", at: stopped.at - 1 },
      prepared.env,
    ),
    false,
  );
  assert.equal(ctx.bindings.activity(session).state, "working");
  assert.deepEqual(
    fs
      .readdirSync(path.dirname(prepared.env.AGENTPIER_NATIVE_BINDING_FILE))
      .filter((name) => name.startsWith(".tmp")),
    [],
  );
  assert.throws(() =>
    recordNativeActivity(
      { state: "idle", event: "Stop" },
      { ...prepared.env, AGENTPIER_NATIVE_BINDING_TOKEN: "forged" },
    ),
  );
  assert.throws(() =>
    recordNativeActivity({ state: "busy", event: "Stop" }, prepared.env),
  );

  let now = Date.now();
  const activity = new SessionActivity({
    sessions: {},
    screen: async () => "unrecognized narrow pane",
    hooks: (value) => ctx.bindings.activity(value),
    cacheMs: 0,
    now: () => now,
  });
  let read = await activity.read(session);
  assert.equal(read.state, "working");
  assert.equal(read.source, "hook");
  assert.equal(read.background, 1);
  await hook(prepared, { hook_event_name: "Stop", cwd: ctx.cwd, background_tasks: [] });
  read = await activity.read(session);
  assert.deepEqual(
    [read.state, read.source, read.label],
    ["idle", "hook", serverMessages.sessions.activityReady],
  );
  // A foreign or older launch's report is ignored; the terminal reading takes over.
  assert.equal(ctx.bindings.activity({ ...session, accountId: "other" }), null);
  assert.equal(ctx.bindings.activity({ ...session, nativeBinding: undefined }), null);
  const replaced = await launch(ctx, "claude-live", "claude", true);
  assert.equal(ctx.bindings.activity(replaced.session), null);
  read = await new SessionActivity({
    sessions: {},
    screen: async () => "unrecognized narrow pane",
    hooks: (value) => ctx.bindings.activity(value),
  }).read(replaced.session);
  assert.deepEqual([read.state, read.source], ["unknown", "native-terminal"]);
  await ctx.bindings.discard("claude-live");
  assert.equal(
    fs.existsSync(
      path.join(ctx.accounts.dataDir, "native-sessions/claude-live.claude-activity"),
    ),
    false,
  );
});

for (const [event, reported] of [
  ["UserPromptSubmit", "working"],
  ["PermissionRequest", "waiting"],
])
  test(`an interrupted Claude ${reported} report ends at the still, idle terminal and stays ended`, async (t) => {
    const ctx = setup(t);
    const { prepared, session } = await launch(ctx, `claude-esc-${reported}`, "claude");
    await hook(prepared, { hook_event_name: event, cwd: ctx.cwd, prompt: "x" });
    const at = ctx.bindings.activity(session).at;
    let now = at;
    const composer = (draft = "") =>
      [
        "─".repeat(40),
        `❯ ${draft}`,
        "─".repeat(40),
        "  ⏸ manual mode on · ? for shortcuts",
      ].join("\n");
    let screen = composer();
    const activity = new SessionActivity({
      sessions: {},
      screen: async () => screen,
      hooks: (value) => ctx.bindings.activity(value),
      cacheMs: 0,
      now: () => now,
    });
    assert.equal((await activity.read(session)).state, reported);
    now = at + 20_000;
    let read = await activity.read(session);
    assert.deepEqual([read.state, read.source], ["idle", "native-terminal"]);
    // Typing a draft or resizing changes the screen; the ended report stays ended.
    for (const draft of ["h", "hello", "hello there"]) {
      screen = composer(draft);
      now += 1000;
      read = await activity.read(session);
      assert.deepEqual([read.state, read.source], ["idle", "native-terminal"]);
    }
    // The reload's last check agrees with that reading.
    assert.equal((await activity.settle(session, screen)).state, "idle");
    // The CLI's next report counts again.
    await hook(prepared, {
      hook_event_name: "UserPromptSubmit",
      cwd: ctx.cwd,
      prompt: "y",
    });
    read = await activity.read(session);
    assert.deepEqual([read.state, read.source], ["working", "hook"]);
  });

test("a usage limit is remembered on the activity until a newer report", async (t) => {
  const ctx = setup(t);
  const { prepared, session } = await launch(ctx, "claude-limit", "claude");
  const at = Date.now();
  recordNativeActivity(
    {
      state: "idle",
      event: "StopFailure",
      failure: "usage-limit",
      detail: "resets 4pm",
      at,
    },
    prepared.env,
  );
  assert.deepEqual(ctx.bindings.activity(session).limit, { detail: "resets 4pm" });
  recordNativeActivity(
    { state: "working", event: "UserPromptSubmit", at: at + 1 },
    prepared.env,
  );
  assert.equal("limit" in ctx.bindings.activity(session), false);
  // An older limit report arriving late must not bring the limit back.
  recordNativeActivity(
    { state: "idle", event: "StopFailure", failure: "usage-limit", detail: "old", at },
    prepared.env,
  );
  assert.equal("limit" in ctx.bindings.activity(session), false);
  // A failure that is not a limit, or a limit on another event, stores nothing.
  recordNativeActivity(
    { state: "idle", event: "Stop", failure: "usage-limit", at: at + 2 },
    prepared.env,
  );
  assert.equal("limit" in ctx.bindings.activity(session), false);
  // Foreign or malformed limit data in the file is ignored.
  const file = prepared.env.AGENTPIER_NATIVE_BINDING_FILE.replace(
    /\.launch\.json$/,
    ".activity.json",
  );
  for (const limit of ["bad", { detail: 5 }, { detail: "x".repeat(501) }]) {
    const value = JSON.parse(fs.readFileSync(file, "utf8"));
    fs.writeFileSync(file, JSON.stringify({ ...value, limit }));
    assert.equal("limit" in ctx.bindings.activity(session), false);
  }
  const value = JSON.parse(fs.readFileSync(file, "utf8"));
  fs.writeFileSync(file, JSON.stringify({ ...value, limit: { detail: null } }));
  assert.deepEqual(ctx.bindings.activity(session).limit, { detail: null });
});

test("a Codex turn that hit the usage limit is remembered too", async (t) => {
  const ctx = setup(t);
  const { prepared, session } = await launch(ctx, "codex-limit", "codex");
  recordNativeActivity(
    {
      state: "idle",
      event: "turn/completed",
      failure: "usage-limit",
      detail: "Try again at 14:00.",
    },
    prepared.env,
  );
  assert.deepEqual(ctx.bindings.activity(session).limit, {
    detail: "Try again at 14:00.",
  });
});

test("an AskUserQuestion approval is recorded as a question, other approvals not", async (t) => {
  const ctx = setup(t);
  const { prepared, session } = await launch(ctx, "claude-question", "claude");
  await hook(prepared, {
    hook_event_name: "PermissionRequest",
    cwd: ctx.cwd,
    tool_name: "AskUserQuestion",
  });
  assert.equal(ctx.bindings.activity(session).question, true);
  await hook(prepared, {
    hook_event_name: "PermissionRequest",
    cwd: ctx.cwd,
    tool_name: "Bash",
  });
  assert.equal("question" in ctx.bindings.activity(session), false);
});

test("AgentPier's pending request makes a reporting session wait", async (t) => {
  const ctx = setup(t);
  const { prepared, session } = await launch(ctx, "claude-ask", "claude");
  await hook(prepared, {
    hook_event_name: "UserPromptSubmit",
    cwd: ctx.cwd,
    prompt: "x",
  });
  const activity = new SessionActivity({
    sessions: {},
    screen: async () => "",
    hooks: (value) => ctx.bindings.activity(value),
    pending: (id) => id === session.id,
  });
  const read = await activity.read(session);
  assert.deepEqual([read.state, read.source], ["waiting", "request"]);
});

test("the Codex proxy reports turn events as the session's activity", async (t) => {
  const ctx = setup(t);
  const { prepared, session } = await launch(ctx, "codex-turns", "codex");
  const incoming = new PassThrough(),
    outgoing = new PassThrough();
  const proxy = await createCodexProxy({
    input: incoming,
    output: outgoing,
    channel: { publish() {}, resolve() {}, close() {} },
    onActivity: (update) => recordNativeActivity(update, prepared.env),
  });
  t.after(async () => {
    await proxy.close();
    incoming.destroy();
    outgoing.destroy();
  });
  const tui = new WebSocket(proxy.url, {
    headers: { Authorization: `Bearer ${proxy.authToken}` },
  });
  await once(tui, "open");
  t.after(() => tui.terminate());
  const frame = () => once(tui, "message");
  let next = frame();
  incoming.write(
    JSON.stringify({
      method: "turn/started",
      params: { threadId: "th", turn: { id: "t" } },
    }) + "\n",
  );
  await next;
  assert.equal(ctx.bindings.activity(session).state, "working");
  assert.equal(ctx.bindings.activity(session).event, "turn/started");
  next = frame();
  incoming.write(
    JSON.stringify({
      method: "turn/completed",
      params: { threadId: "th", turn: { id: "t", status: "interrupted" } },
    }) + "\n",
  );
  // The TUI still receives every notification unchanged.
  assert.match(String((await next)[0]), /turn\/completed/);
  assert.equal(ctx.bindings.activity(session).state, "idle");
});
