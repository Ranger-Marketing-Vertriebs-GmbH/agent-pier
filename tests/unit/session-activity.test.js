import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import {
  parseSessionActivity,
  SessionActivity,
} from "../../server/features/sessions/session-activity.js";
const claude = (spinner = "") =>
  `${spinner}\n\n────────────────────────\n❯ \n────────────────────────\n  Opus 5 · Claude\n  ⏵⏵ auto mode on (shift+tab to cycle)`;
const spin = (glyph = "✽", seconds = 3) =>
  `\x1b[38;2;215;119;87m${glyph} Crystallizing… \x1b[38;2;153;153;153m(${seconds}s · ↓ 1k tokens)\x1b[39m`;
const codex = (status = "") =>
  `${status}\n\n› \x1b[2mAsk Codex to do anything\x1b[0m\n\n  gpt-6-astra high · ~/project`;
const opencode = (footer = "ctrl+p commands") =>
  `Assistant text\n┃  Ask anything\n┃  Build · Claude Sonnet\n╹▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀▀\n ${footer}`;
const nativeClaude = (name) =>
  JSON.parse(
    readFileSync(new URL(`../fixtures/tui-input/${name}.json`, import.meta.url), "utf8"),
  ).raw;

test("Claude native busy captures remain working without elapsed time and with queued input", () => {
  for (const name of ["claude-busy-native", "claude-busy-queued-native"])
    assert.equal(parseSessionActivity("claude", nativeClaude(name)).state, "working");
  assert.equal(
    parseSessionActivity("claude", nativeClaude("claude-idle-native")).state,
    "idle",
  );
});

test("Claude multiline drafts quoting the interrupt hint remain idle", () => {
  const screen = claude().replace(
    "❯ \n",
    "❯ Explain this shortcut:\n  esc to interrupt\n",
  );
  assert.equal(parseSessionActivity("claude", screen).state, "idle");
});

test("Claude remains working while only native background agents or shells run", async () => {
  for (const name of [
    "claude-background-agent-native",
    "claude-background-shell-native",
  ]) {
    let now = 1000;
    let screen = nativeClaude(name);
    const activity = new SessionActivity({
      sessions: {},
      screen: async () => screen,
      cacheMs: 0,
      now: () => now,
    });
    const session = { id: name, tool: "claude", status: "running" };
    assert.equal((await activity.read(session)).state, "working", name);
    now += 30000;
    screen = screen.replace("7s", "37s");
    assert.equal((await activity.read(session)).state, "working", name);
    now += 11000;
    assert.equal(
      (await activity.read(session)).state,
      name.includes("agent") ? "unknown" : "working",
      name,
    );
    screen = nativeClaude(name.replace("-native", "-completed-native"));
    assert.equal((await activity.read(session)).state, "idle", name);
  }
});

test("Claude recognizes a native agent list that extends below the usual footer area", () => {
  const screen = nativeClaude("claude-background-agent-native");
  const row = screen.split("\n").find((line) => line.includes("general-purpose"));
  const agents = Array.from({ length: 8 }, (_, index) =>
    row.replace("Hold isolated subagent", `Isolated subagent ${index + 1}`),
  ).join("\n");
  assert.equal(
    parseSessionActivity("claude", screen.replace(row, agents)).state,
    "working",
  );
});

test("Claude native work stays fresh when only spinner colors change, then expires and returns to idle", async () => {
  let now = 1000;
  let screen = nativeClaude("claude-busy-native");
  const activity = new SessionActivity({
    sessions: {},
    screen: async () => screen,
    cacheMs: 0,
    now: () => now,
    staleMs: 10000,
  });
  const session = { id: "native", tool: "claude", status: "running" };
  assert.equal((await activity.read(session)).state, "working");
  for (let index = 0; index < 4; index++) {
    now += 6000;
    screen = nativeClaude("claude-busy-native").replace(
      "235;159;127",
      `${230 + index};159;127`,
    );
    assert.equal((await activity.read(session)).state, "working");
  }
  now += 11000;
  assert.equal((await activity.read(session)).state, "unknown");
  screen = nativeClaude("claude-busy-queued-native");
  assert.equal((await activity.read(session)).state, "working");
  screen = nativeClaude("claude-idle-native");
  assert.equal((await activity.read(session)).state, "idle");
});
test("activity parses native composer/footer states and approvals without treating transcript text as activity", () => {
  assert.equal(parseSessionActivity("codex", codex()).state, "idle");
  assert.equal(
    parseSessionActivity(
      "codex",
      codex("• Working \x1b[2m(12s • esc to interrupt)\x1b[0m"),
    ).state,
    "working",
  );
  assert.equal(parseSessionActivity("claude", claude(spin())).state, "working");
  assert.equal(parseSessionActivity("claude", claude()).state, "idle");
  assert.equal(parseSessionActivity("opencode", opencode()).state, "idle");
  assert.equal(
    parseSessionActivity("opencode", opencode("⣷ esc interrupt       ctrl+p commands"))
      .state,
    "working",
  );
  assert.equal(
    parseSessionActivity(
      "codex",
      "Do you want to run this command?\n› 1. Yes\n  2. No\nPress enter to confirm or esc to cancel",
    ).state,
    "waiting",
  );
  assert.equal(
    parseSessionActivity(
      "opencode",
      "┃  △ Permission required\n┃  Allow once   Always allow   Reject\n┃  ⇆ select  enter confirm",
    ).state,
    "waiting",
  );
  for (const tool of ["claude", "codex", "opencode"])
    assert.equal(
      parseSessionActivity(tool, "The docs say esc to interrupt and Working (12s)").state,
      "unknown",
    );
  assert.equal(
    parseSessionActivity(
      "codex",
      codex(
        "Quoted example: • Working (12s • esc to interrupt)\nThen the assistant finished.",
      ),
    ).state,
    "idle",
  );
  assert.equal(
    parseSessionActivity("claude", claude(`${spin()}\nThe spinner above was quoted.`))
      .state,
    "idle",
  );
  assert.equal(
    parseSessionActivity("claude", claude("✽ Crystallizing… (3s · ↓ 1k tokens)")).state,
    "idle",
  );
  assert.equal(
    parseSessionActivity("codex", codex("• Working (12s • esc to interrupt)")).state,
    "unknown",
  );
  assert.equal(
    parseSessionActivity(
      "codex",
      codex().replace("Ask Codex to do anything", "esc to interrupt"),
    ).state,
    "idle",
  );
});
test("Claude work requires a changing native status; frozen evidence expires instead of staying working", async () => {
  let now = 1000,
    screen = claude(spin());
  const activity = new SessionActivity({
    sessions: {},
    screen: async () => screen,
    cacheMs: 0,
    now: () => now,
    staleMs: 8000,
  });
  const session = { id: "one", tool: "claude", status: "running" };
  assert.equal((await activity.read(session)).state, "unknown");
  now += 3000;
  screen = claude(spin("✢", 6));
  assert.equal((await activity.read(session)).state, "working");
  now += 9000;
  assert.equal((await activity.read(session)).state, "unknown");
  screen = claude();
  assert.equal((await activity.read(session)).state, "idle");
});
test("read caches and shares pending captures, limits concurrency, and clears working on capture failure or stopped status", async () => {
  let active = 0,
    max = 0,
    calls = 0,
    fail = false;
  let now = 0;
  const activity = new SessionActivity({
    sessions: {},
    cacheMs: 2000,
    now: () => now,
    concurrency: 2,
    screen: async () => {
      calls++;
      active++;
      max = Math.max(active, max);
      await new Promise((resolve) => setTimeout(resolve, 5));
      active--;
      if (fail) throw Error("capture failed");
      return codex("• Working \x1b[2m(12s • esc to interrupt)\x1b[0m");
    },
  });
  const sessions = Array.from({ length: 8 }, (_, i) => ({
    id: String(i),
    tool: "codex",
    status: "running",
  }));
  const [first, second] = await Promise.all([
    activity.enrich(sessions),
    activity.enrich(sessions),
  ]);
  assert.equal(calls, 8);
  assert.ok(max <= 2);
  assert.ok(first.every((x) => x.activity.state === "working"));
  assert.deepEqual(first, second);
  await activity.enrich(sessions);
  assert.equal(calls, 8);
  now += 3000;
  fail = true;
  assert.equal((await activity.read(sessions[0])).state, "unknown");
  assert.equal(
    (await activity.read({ ...sessions[0], status: "stopped" })).state,
    "stopped",
  );
  const before = calls;
  assert.equal(
    (await activity.read({ id: "shell", tool: "shell", status: "running" })).state,
    "unknown",
  );
  assert.equal(
    (
      await activity.read({
        id: "login",
        tool: "claude",
        purpose: "login",
        status: "running",
      })
    ).state,
    "unknown",
  );
  assert.equal(calls, before);
});
test("oversized captures and unknown dialogs stay unknown; parser strips styled blank rows and never exposes screen contents", async () => {
  assert.equal(
    parseSessionActivity("claude", "x".repeat(256 * 1024 + 1)).state,
    "unknown",
  );
  assert.equal(
    parseSessionActivity("opencode", "Select provider      esc\nPrivate provider config")
      .state,
    "unknown",
  );
  assert.equal(
    parseSessionActivity("codex", codex() + "\n\x1b[0m   \n\x1b[0m").state,
    "idle",
  );
  const activity = new SessionActivity({
    sessions: {},
    screen: async () => claude(spin()),
  });
  const item = await activity.read({ id: "one", tool: "claude", status: "running" });
  assert.equal(JSON.stringify(item).includes("Crystallizing"), false);
  assert.equal(Object.hasOwn(item, "evidence"), false);
});
test("Codex and OpenCode working evidence expires when frozen and resumes only after a changed status", async () => {
  for (const tool of ["codex", "opencode"]) {
    let now = 1000;
    let screen =
      tool === "codex"
        ? codex("• Working \x1b[2m(12s • esc to interrupt)\x1b[0m")
        : opencode("⣷ esc interrupt       ctrl+p commands");
    const activity = new SessionActivity({
      sessions: {},
      screen: async () => screen,
      cacheMs: 0,
      now: () => now,
      staleMs: 10000,
    });
    const session = { id: tool, tool, status: "running" };
    assert.equal((await activity.read(session)).state, "working");
    now += 120000;
    assert.equal((await activity.read(session)).state, "unknown");
    screen = screen.replace("12s", "132s").replace("⣷", "⣯");
    assert.equal((await activity.read(session)).state, "working");
  }
});
test("quoted confirmation shortcuts without a native dialog do not imply waiting", () => {
  for (const tool of ["codex", "claude"]) {
    assert.equal(
      parseSessionActivity(tool, "The docs quote: enter to confirm or esc to cancel")
        .state,
      "unknown",
    );
    assert.equal(
      parseSessionActivity(tool, "enter to confirm or esc to cancel").state,
      "unknown",
    );
  }
});

test("Claude skip-permissions footer keeps idle and working detection", () => {
  const bypass = (spinner = "") =>
    claude(spinner).replace(
      "⏵⏵ auto mode on (shift+tab to cycle)",
      "⏵⏵ bypass permissions on (shift+tab to cycle)",
    );
  assert.match(bypass(), /bypass permissions on/);
  assert.equal(parseSessionActivity("claude", bypass()).state, "idle");
  assert.equal(parseSessionActivity("claude", bypass(spin())).state, "working");
});

test("narrow Claude panes keep background work visible without the manage hint", async () => {
  for (const name of [
    "claude-background-agent-narrow-native",
    "claude-background-shell-narrow-native",
  ]) {
    let now = 1000;
    let screen = nativeClaude(name);
    assert.doesNotMatch(screen, /↓ to manage/, name);
    const activity = new SessionActivity({
      sessions: {},
      screen: async () => screen,
      cacheMs: 0,
      now: () => now,
    });
    const session = { id: name, tool: "claude", status: "running" };
    assert.equal((await activity.read(session)).state, "working", name);
    now += 30000;
    screen = screen.replace("4m 29s", "4m 59s");
    assert.equal((await activity.read(session)).state, "working", name);
    now += 11000;
    assert.equal(
      (await activity.read(session)).state,
      name.includes("agent") ? "unknown" : "working",
      name,
    );
    screen = nativeClaude("claude-background-agent-completed-narrow-native");
    assert.equal((await activity.read(session)).state, "idle", name);
  }
});

test("narrow Claude panes never infer work from quoted or unparsed agent rows", () => {
  const busy = nativeClaude("claude-background-agent-narrow-native");
  const rows = busy
    .split("\n")
    .filter((line) => /⏺ main|◯|↓ 2 more/.test(line))
    .join("\n");
  const finished = nativeClaude("claude-background-agent-completed-narrow-native");
  const quoted = finished.replace("⏺ Probe parent finished.", `${rows}\nDone.`);
  assert.equal(parseSessionActivity("claude", quoted).state, "idle");
  const unparsed = busy.replace(/\d+h? ?\d*m? ?\d+s · ↓ [\d.]+k tokens/g, "done");
  assert.equal(parseSessionActivity("claude", unparsed).state, "unknown");
  const header = busy.split("\n").filter((line) => !/◯|↓ 2 more/.test(line));
  assert.equal(parseSessionActivity("claude", header.join("\n")).state, "idle");
});

const planDialogs = JSON.parse(
  readFileSync(
    new URL("../fixtures/tui-input/claude-2.1.329-plan-dialog.json", import.meta.url),
    "utf8",
  ),
);

test("Claude's own plan dialog reads as waiting at every pane size", () => {
  // AGENTPIER-414: after a handoff Claude waits in "Ready to code?"; the sidebar
  // must not keep showing the mod's Working.
  for (const [size, { raw }] of Object.entries(planDialogs).filter(([key]) =>
    key.startsWith("plan"),
  ))
    assert.equal(parseSessionActivity("claude", raw).state, "waiting", size);
});

test("a numbered list above Claude's composer is no dialog", () => {
  const transcript = "Ready to code?\n❯ 1. Yes, auto-accept edits\n  2. No\n";
  assert.equal(parseSessionActivity("claude", transcript + claude()).state, "idle");
  // Without a question above them, selected options alone stay unknown.
  assert.equal(
    parseSessionActivity("claude", "Plan\n❯ 1. Write the file\n  2. Test it").state,
    "unknown",
  );
});

test("a dialog on screen outranks the mod's Working report", async () => {
  const activity = new SessionActivity({
    sessions: {},
    screen: async () => planDialogs.plan80x30.raw,
    cacheMs: 0,
    hooks: async () => ({ state: "working", event: "mod", at: Date.now(), mod: true }),
  });
  const item = await activity.read({ id: "plan", tool: "claude", status: "running" });
  assert.equal(item.state, "waiting");
});

test("invalidating keeps a reading in flight, and the next read after it looks again", async () => {
  let captures = 0,
    release;
  const activity = new SessionActivity({
    sessions: {},
    screen: async () => {
      captures++;
      if (captures === 1) await new Promise((resolve) => (release = resolve));
      return claude();
    },
    hooks: async () => ({ state: "waiting", event: "PermissionRequest", at: 1 }),
  });
  const session = { id: "s1", tool: "claude", status: "running" };
  const first = activity.read(session);
  await new Promise((resolve) => setImmediate(resolve));
  activity.invalidate("s1");
  // No second capture starts while the first is still running.
  const second = activity.read(session);
  assert.equal(captures, 1);
  release();
  assert.equal(await first, await second);
  // The reading began before the change, so it is not reused afterwards.
  await activity.read(session);
  assert.equal(captures, 2);
  // Without a change the fresh reading is cached as usual.
  await activity.read(session);
  assert.equal(captures, 2);
});

test("the CLI's own report reads without a screen capture", async () => {
  let captures = 0;
  const activity = new SessionActivity({
    sessions: {},
    screen: async () => {
      captures++;
      return claude();
    },
    hooks: async (s) => ({ state: "waiting", event: "Elicitation", at: 1, id: s.id }),
  });
  assert.deepEqual(await activity.reported({ id: "s1" }), {
    state: "waiting",
    event: "Elicitation",
    at: 1,
    id: "s1",
  });
  assert.equal(captures, 0);
  const failing = new SessionActivity({
    sessions: {},
    hooks: async () => {
      throw Error("unreadable");
    },
  });
  assert.equal(await failing.reported({ id: "s1" }), null);
});

// A reload's status names a startup prompt from the pane its activity reading just
// captured (session-reload.js), so it keeps the last captured pane per session.
test("the last reading's pane is kept until a capture fails or the session goes", async () => {
  let screen = codex();
  let fail = false;
  const activity = new SessionActivity({
    sessions: {},
    screen: async () => {
      if (fail) throw new Error("capture failed");
      return screen;
    },
    cacheMs: 0,
  });
  const session = { id: "s", tool: "codex", status: "running", cwd: "/w" };
  assert.equal(activity.lastScreen("s"), null);
  await activity.read(session);
  assert.equal(activity.lastScreen("s"), screen);
  screen = codex("• Working (3s • esc to interrupt)");
  await activity.read(session);
  assert.equal(activity.lastScreen("s"), screen);
  fail = true;
  await activity.read(session);
  assert.equal(activity.lastScreen("s"), null, "no older pane after a failed capture");
  fail = false;
  await activity.read(session);
  activity.remove("s");
  assert.equal(activity.lastScreen("s"), null);
});
