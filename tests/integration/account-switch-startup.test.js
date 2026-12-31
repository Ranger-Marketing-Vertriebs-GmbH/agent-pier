import test from "node:test";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { SessionReload } from "../../server/features/sessions/session-reload.js";
import {
  selected,
  switchFrames as frames,
} from "../fixtures/requests/claude-account-switch.js";
import { autoModeDefaultScreen } from "../fixtures/requests/claude-startup-prompts.js";
import { folderScreen358 } from "../fixtures/requests/claude-folder-trust.js";

const cwd = "/fixture/project";
const loading = "Loading conversation";
// Each question: its rows from top to bottom and the row that is selected first.
const questions = {
  trust: { rows: ["exit", "trust"], next: { trust: "owner" } },
  owner: { rows: ["exit", "login", "copy"], next: { copy: "copy" } },
  copy: { rows: ["continue", "cancel"], first: 1, next: { continue: "prompt" } },
};
const labels = {
  exit: "Exit Claude Code",
  login: "Change login",
  copy: "Copy to",
  continue: "Continue",
  cancel: "Go Back",
};

/** Claude Code resuming another account's conversation, as recorded with 2.1.358. */
// `redraw`: how long the terminal still shows the state before a key; the menus wrap.
function fixture({
  start = "trust",
  copied = true,
  slowEnter = 0,
  redraw = 0,
  target = "new",
  startup = {},
} = {}) {
  const state = { at: start, row: 0, native: null, keys: [], exited: false, locked: 0 };
  const enter = (at) => {
    state.at = at;
    state.row = questions[at]?.first ?? 0;
    // The old id is reported before the account questions, the copy's after them.
    if (at === "owner") state.native = "source";
    if (at === "prompt") state.native = copied ? "copy" : "source";
  };
  enter(start);
  const draw = () => {
    if (state.other) return state.other;
    if (state.at === "loading") return loading;
    if (state.at === "prompt") return frames.titled100.raw;
    if (state.at === "trust")
      return folderScreen358(cwd, questions.trust.rows[state.row]);
    const label = labels[questions[state.at].rows[state.row]];
    return selected(state.at === "owner" ? "owner100" : "copy100", label);
  };
  let shown = null;
  const screen = () => {
    if (shown && Date.now() < shown.until) return shown.raw;
    return draw();
  };
  let session = {
    id: "session",
    tool: "claude",
    accountId: "old",
    status: "running",
    cwd,
  };
  const services = {
    sessions: {
      get: async () => structuredClone(session),
      list: async () => [structuredClone(session)],
      updateReload: async (_id, reload) => {
        session.reload = structuredClone(reload);
      },
      control: async (_id, operation, { reloading } = {}) => {
        if (session.reload?.state === "reloading" && !reloading) {
          state.locked++;
          throw new Error("reloading");
        }
        return operation({
          session: structuredClone(session),
          screen: async () => screen(),
          keys: async (keys) => {
            for (const key of keys) {
              state.keys.push(key);
              if (redraw) shown = { raw: screen(), until: Date.now() + redraw };
              const question = questions[state.at];
              if (!question) continue;
              if (key === "Down") state.row = (state.row + 1) % question.rows.length;
              if (key === "Up")
                state.row = (state.row + question.rows.length - 1) % question.rows.length;
              if (key === "Enter") {
                const next = question.next[question.rows[state.row]];
                if (!next) state.exited = true;
                else if (slowEnter) setTimeout(() => enter(next), slowEnter);
                else enter(next);
              }
            }
          },
        });
      },
    },
    activity: { read: async () => ({ state: "idle" }), remove() {} },
    bindings: { resolve: async () => state.native && { id: state.native } },
    prepareReload: async (_session, id) => ({ nativeId: id }),
    restartReload: async () => {
      session = { ...session, accountId: target };
      session.reload.replacementStarted = true;
      enter(start);
      if (start === "trust") state.native = null;
    },
  };
  const reload = new SessionReload({
    services,
    pollMs: 0,
    startup: {
      stepMs: 2,
      redrawMs: 200,
      firstKeyMs: 5,
      repeatMs: 5000,
      settleMs: 20,
      limitMs: 400,
      ...startup,
    },
  });
  reload.startup.copied = async (_session, id, source) =>
    source === "source" && (id === "copy" ? true : false);
  state.native = "source";
  return {
    reload,
    services,
    state,
    enter,
    request: () =>
      reload.request("session", {
        requestId: randomUUID(),
        mode: "now",
        targetAccountId: target,
      }),
    async finish(limit = 60) {
      for (let count = 0; count < limit; count++) {
        const { state: now } = await reload.status("session");
        if (now !== "reloading") return now;
        await new Promise((resolve) => setTimeout(resolve, 10));
        await reload.poll();
      }
      return "reloading";
    },
  };
}
const EVERY_ANSWER = ["Down", "Enter", "Down", "Down", "Enter", "Up", "Enter"];

test("an account switch answers Claude's questions and then is complete", async () => {
  const f = fixture();
  // Not complete at the old id: the questions follow it.
  assert.equal((await f.request()).state, "reloading");
  assert.equal(await f.finish(), "completed");
  assert.equal(f.state.at, "prompt");
  assert.equal(f.state.exited, false);
  assert.deepEqual(f.state.keys, EVERY_ANSWER);
});

test("a slow Claude never gets a second Enter that would leave it", async () => {
  const f = fixture({ slowEnter: 60 });
  await f.request();
  assert.equal(await f.finish(), "completed");
  assert.equal(f.state.exited, false);
  assert.deepEqual(f.state.keys, EVERY_ANSWER);
});

test("questions that come late are still answered by the switch", async () => {
  const f = fixture({ start: "loading" });
  f.state.native = "source";
  assert.equal((await f.request()).state, "reloading");
  await f.reload.poll();
  f.enter("owner");
  assert.equal(await f.finish(), "completed");
  assert.equal(f.state.at, "prompt");
});

test("a Claude that asks nothing completes, one that stays unreadable too", async () => {
  const quiet = fixture({ start: "prompt", copied: false });
  await quiet.request();
  assert.equal(await quiet.finish(), "completed");
  assert.deepEqual(quiet.state.keys, []);
  const unreadable = fixture({ start: "loading" });
  await unreadable.request();
  assert.equal(await unreadable.finish(), "completed");
  assert.deepEqual(unreadable.state.keys, []);
});

test("another conversation than the copy fails the switch", async () => {
  const f = fixture({ start: "prompt", copied: false });
  f.services.bindings.resolve = async () => ({ id: "source" });
  await f.request();
  f.services.bindings.resolve = async () => ({ id: "foreign" });
  assert.equal(await f.finish(), "failed");
});

test("a reload without an account switch answers nothing", async () => {
  const f = fixture({ start: "owner" });
  const body = { requestId: randomUUID(), mode: "now" };
  assert.equal((await f.reload.request("session", body)).state, "completed");
  assert.deepEqual(f.state.keys, []);
});

test("a question the switch answers is not shown as one for the terminal", async () => {
  const f = fixture({ start: "owner" });
  f.services.activity.screen = async () => frames.owner100.raw;
  f.reload.startup.advance = async () => ({});
  await f.request();
  assert.equal((await f.reload.status("session")).prompt, null);
});

test("a slow redraw never moves the selection past the answer", async () => {
  for (const redraw of [30, 90]) {
    const f = fixture({ redraw });
    await f.request();
    assert.equal(await f.finish(), "completed");
    assert.equal(f.state.exited, false);
    assert.deepEqual(f.state.keys, EVERY_ANSWER);
  }
});

test("a confirmation Claude has not shown yet is not repeated", async () => {
  // The question stays on screen far longer than one pass waits for a redraw.
  const f = fixture({ start: "owner", slowEnter: 150, startup: { redrawMs: 20 } });
  await f.request();
  assert.equal(await f.finish(), "completed");
  assert.equal(f.state.exited, false);
  assert.deepEqual(f.state.keys, ["Down", "Down", "Enter", "Up", "Enter"]);
});

test("a question only the owner can answer ends the wait at once", async () => {
  const f = fixture({ start: "loading", startup: { limitMs: 60_000 } });
  const announced = [];
  f.services.requests = { changed: (id) => announced.push(id) };
  f.state.other = autoModeDefaultScreen();
  assert.equal((await f.request()).state, "completed");
  assert.deepEqual(f.state.keys, []);
  assert.deepEqual(announced, ["session"]);
});

test("a copy whose transcript never appears fails instead of waiting forever", async () => {
  const f = fixture({ start: "prompt" });
  f.services.history = {
    claudeFile: async () => {
      throw Object.assign(new Error("not written"), { status: 404 });
    },
  };
  delete f.reload.startup.copied;
  assert.equal((await f.request()).state, "reloading");
  assert.equal(await f.finish(), "failed");
  assert.equal(f.reload.startup.waits.size, 0);
});

test("a retry after the account changed is still the switch", async () => {
  const f = fixture({ start: "owner" });
  await f.request();
  assert.equal(await f.finish(), "completed");
  await f.reload.save(await f.services.sessions.get("session"), { state: "failed" });
  f.state.keys.length = 0;
  await f.reload.request("session", { requestId: randomUUID(), mode: "now" });
  assert.equal(await f.finish(), "completed");
  assert.deepEqual(f.state.keys, ["Down", "Down", "Enter", "Up", "Enter"]);
});
