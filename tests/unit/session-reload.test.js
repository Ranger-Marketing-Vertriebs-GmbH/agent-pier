import test from "node:test";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { createSessionLifecycle } from "../../server/application/session-lifecycle.js";
import { SessionReload } from "../../server/features/sessions/session-reload.js";
import { resumeLaunch } from "../../server/application/session-reload-launch.js";
import { switchFrames } from "../fixtures/requests/claude-account-switch.js";
import { serverMessages } from "../../server/lib/i18n/de.js";

function fixture() {
  let session = { id: "session", tool: "codex", status: "running" };
  let activity = "idle",
    nativeId = "native-exact",
    stops = 0,
    preflightError;
  const services = {
    sessions: {
      get: async () => structuredClone(session),
      list: async () => [structuredClone(session)],
      updateReload: async (_id, reload) => {
        session.reload = reload;
      },
    },
    activity: { read: async () => ({ state: activity }), remove() {} },
    bindings: { resolve: async () => (nativeId ? { id: nativeId } : null) },
    prepareReload: async (_session, id) => {
      if (preflightError) throw preflightError;
      return { nativeId: id };
    },
    restartReload: async (_session, plan) => {
      session.reload.replacementStarted = true;
      stops++;
      assert.equal(plan.nativeId, "native-exact");
    },
  };
  const reload = new SessionReload({ services, pollMs: 0 });
  return {
    reload,
    services,
    get stops() {
      return stops;
    },
    get session() {
      return session;
    },
    activity: (value) => {
      activity = value;
    },
    native: (value) => {
      nativeId = value;
    },
    fail: (value) => {
      preflightError = value;
    },
  };
}

test("resume commands use only the exact native conversation", () => {
  for (const [tool, expected] of [
    ["codex", ["resume", "native-exact"]],
    ["claude", ["--resume", "native-exact"]],
    ["opencode", ["--session", "native-exact"]],
  ]) {
    const result = resumeLaunch(
      tool,
      { args: ["--model", "chosen"], env: {} },
      "native-exact",
    );
    assert.deepEqual(result.args, ["--model", "chosen", ...expected]);
    assert.equal(result.args.includes("--session-id"), false);
  }
});
test("unverified native conversation never restarts; preflight failure leaves process untouched", async () => {
  const f = fixture();
  f.native(null);
  assert.equal((await f.reload.status("session")).eligible, false);
  await assert.rejects(
    f.reload.request("session", { mode: "now", requestId: randomUUID() }),
  );
  f.native("native-exact");
  f.fail(Error("secret preflight error"));
  await assert.rejects(
    f.reload.request("session", { mode: "now", requestId: randomUUID() }),
  );
  assert.equal(f.stops, 0);
});
test("a reload is complete once the CLI of a pinned conversation is up", async () => {
  const f = fixture();
  let bound = { id: "native-exact", starting: true };
  f.services.bindings.resolve = async () => bound;
  const body = { requestId: randomUUID(), mode: "now" };
  assert.equal((await f.reload.request("session", body)).state, "reloading");
  bound = { id: "native-exact", pid: 1234 };
  await f.reload.poll();
  assert.equal((await f.reload.status("session")).state, "completed");
});
test("a reload that could not keep the displayed model records it for the user", async () => {
  const f = fixture();
  const modelFallback = { displayed: "Mythos Preview", modelId: "claude-fable-5-2" };
  f.services.prepareReload = async (_session, id) => ({ nativeId: id, modelFallback });
  const first = await f.reload.request("session", {
    requestId: randomUUID(),
    mode: "now",
  });
  assert.equal(first.state, "completed");
  assert.deepEqual(first.modelFallback, modelFallback);
  assert.deepEqual((await f.reload.status("session")).modelFallback, modelFallback);
  // The next reload keeps its model: the note goes with the reload it belonged to.
  f.services.prepareReload = async (_session, id) => ({ nativeId: id });
  const next = await f.reload.request("session", {
    requestId: randomUUID(),
    mode: "now",
  });
  assert.equal(next.modelFallback, null);
});

test("a reload waiting for idle records the model it could not keep when it runs", async () => {
  const f = fixture();
  f.activity("busy");
  const modelFallback = { displayed: "Mythos Preview", modelId: null };
  f.services.prepareReload = async (_session, id) => ({ nativeId: id, modelFallback });
  const queued = await f.reload.request("session", {
    requestId: randomUUID(),
    mode: "when-idle",
  });
  assert.equal(queued.state, "waiting");
  assert.equal(queued.modelFallback, null);
  f.activity("idle");
  await f.reload.poll();
  assert.deepEqual((await f.reload.status("session")).modelFallback, modelFallback);
});

test("a sandbox refusal keeps its own text, any other failure the general one", async () => {
  const text = serverMessages.sessions.sandboxProfileUnverified;
  const refusal = Object.assign(Error(text), { code: "SANDBOX_REFUSED" });
  for (const [error, expected] of [
    [refusal, (value) => assert.equal(value, text)],
    [Error("private detail"), (value) => assert.match(value, /nicht neu geladen/)],
  ]) {
    const now = fixture();
    now.services.restartReload = async () => {
      throw error;
    };
    const body = { mode: "now", requestId: randomUUID() };
    const answer = await now.reload.request("session", body);
    assert.equal(answer.state, "failed");
    expected(answer.error);
    // Also when it is found before a waiting reload starts.
    const later = fixture();
    later.activity("busy");
    await later.reload.request("session", { ...body, mode: "when-idle" });
    later.fail(error);
    later.activity("idle");
    await later.reload.poll();
    expected((await later.reload.status("session")).error);
  }
});

test("duplicate requests restart once including after completion", async () => {
  const f = fixture();
  const body = { mode: "now", requestId: randomUUID() };
  await Promise.all([
    f.reload.request("session", body),
    f.reload.request("session", body),
  ]);
  await f.reload.request("session", body);
  assert.equal(f.stops, 1);
  assert.equal((await f.reload.status("session")).state, "completed");
});
test("busy reload requires acknowledgement; queued work waits for confirmed idle and cancels", async () => {
  const f = fixture();
  f.activity("busy");
  await assert.rejects(
    f.reload.request("session", { mode: "now", requestId: randomUUID() }),
  );
  await f.reload.request("session", { mode: "when-idle", requestId: randomUUID() });
  await f.reload.poll();
  assert.equal(f.stops, 0);
  await f.reload.cancel("session");
  f.activity("idle");
  await f.reload.poll();
  assert.equal(f.stops, 0);
  f.activity("unknown");
  await f.reload.request("session", { mode: "when-idle", requestId: randomUUID() });
  await f.reload.poll();
  assert.equal(f.stops, 0);
  f.activity("idle");
  await f.reload.poll();
  assert.equal(f.stops, 1);
});
test("restart failure and server recovery retain exact identity without automatic replay", async () => {
  const f = fixture();
  f.services.restartReload = async () => {
    f.session.reload.replacementStarted = true;
    throw Error("token=private");
  };
  await f.reload.request("session", { mode: "now", requestId: randomUUID() });
  assert.equal(f.session.reload.state, "failed");
  assert.equal(f.session.reload.nativeId, "native-exact");
  assert.equal(f.session.reload.error.includes("private"), false);
  // The dialog says that much itself.
  assert.equal((await f.reload.status("session")).cause, null);
  f.native(null);
  f.session.status = "stopped";
  f.session.reload.state = "reloading";
  const recovered = new SessionReload({ services: f.services, pollMs: 0 });
  await recovered.initialize();
  assert.equal((await recovered.status("session")).state, "failed");
  assert.equal((await recovered.status("session")).nativeId, "native-exact");
});

test("an exited resumed CLI is failed, not completed, and remains exactly recoverable", async () => {
  const f = fixture();
  f.services.restartReload = async () => {
    f.session.reload.replacementStarted = true;
    f.session.status = "stopped";
    f.native(null);
  };
  const result = await f.reload.request("session", {
    mode: "now",
    requestId: randomUUID(),
  });
  assert.equal(result.state, "failed");
  assert.equal(result.nativeId, "native-exact");
  assert.equal(result.eligible, true);
});

test("a resumed CLI with a different native binding cannot complete the request", async () => {
  const f = fixture();
  f.services.restartReload = async () => {
    f.session.reload.replacementStarted = true;
    f.native("wrong-native");
  };
  const result = await f.reload.request("session", {
    mode: "now",
    requestId: randomUUID(),
  });
  assert.equal(result.state, "failed");
  assert.equal(f.session.reload.nativeId, "native-exact");
  assert.equal(result.nativeId, "native-exact");
});

test("polling an empty queue does not inspect unrelated sessions", async () => {
  const f = fixture();
  f.services.sessions.list = async () => {
    throw Error("Unexpected session enumeration");
  };
  await f.reload.poll();
});

test("a pre-stop identity failure cannot grant stale conversation recovery on retry", async () => {
  const f = fixture();
  f.services.restartReload = async () => {
    f.native("new-native");
    throw Error("Conversation changed before stop");
  };
  await f.reload.request("session", { mode: "now", requestId: randomUUID() });
  assert.equal((await f.reload.status("session")).nativeId, "new-native");
  let retriedNative;
  f.services.prepareReload = async (_session, nativeId) => {
    retriedNative = nativeId;
    throw Error("Preflight only");
  };
  await assert.rejects(
    f.reload.request("session", { mode: "now", requestId: randomUUID() }),
  );
  assert.equal(retriedNative, "new-native");
});

test("server recovery before process stop re-verifies the live conversation", async () => {
  const f = fixture();
  f.session.reload = {
    state: "reloading",
    nativeId: "old-native",
    replacementStarted: false,
  };
  await f.reload.initialize();
  assert.equal((await f.reload.status("session")).nativeId, "native-exact");
  f.native(null);
  assert.equal((await f.reload.status("session")).eligible, false);
  f.session.status = "stopped";
  assert.equal((await f.reload.status("session")).nativeId, "old-native");
});

test("queued account switch retains its target across service restart", async () => {
  const f = fixture();
  f.activity("busy");
  const targets = [];
  f.services.prepareReload = async (_session, nativeId, targetAccountId) => {
    targets.push(targetAccountId);
    return { nativeId };
  };
  await f.reload.request("session", {
    mode: "when-idle",
    requestId: randomUUID(),
    targetAccountId: "second",
  });
  assert.equal(f.session.reload.targetAccountId, "second");
  const recovered = new SessionReload({ services: f.services, pollMs: 0 });
  await recovered.initialize();
  f.activity("idle");
  await recovered.poll();
  assert.deepEqual(targets, ["second", "second"]);
});

test("delayed hook approval stays pending and later completes without another restart", async () => {
  const f = fixture();
  f.reload.readinessMs = 0;
  f.services.restartReload = async () => {
    f.session.reload.replacementStarted = true;
    f.native(null);
  };
  const result = await f.reload.request("session", {
    mode: "now",
    requestId: randomUUID(),
  });
  assert.equal(result.state, "reloading");
  await assert.rejects(f.reload.cancel("session"), { status: 409 });
  await f.reload.poll();
  assert.equal(f.session.reload.state, "reloading");
  f.native("native-exact");
  await f.reload.poll();
  assert.equal(f.session.reload.state, "completed");
  assert.equal(f.session.reload.error, null);
  assert.equal(f.stops, 0);
});

for (const tool of ["codex", "claude", "opencode"]) {
  test(`${tool}: old failed reload is reconciled only for the running target conversation and account`, async () => {
    const f = fixture();
    f.session.tool = tool;
    f.session.accountId = "original";
    // Claude Code may still ask questions: its prompt must be usable as well.
    f.reload.startup.settleMs = 0;
    f.services.sessions.control = async (_id, operation) =>
      operation({
        session: f.session,
        screen: async () => switchFrames.titled100.raw,
        keys: async () => assert.fail("nothing to answer"),
      });
    f.session.reload = {
      state: "failed",
      replacementStarted: true,
      nativeId: "native-exact",
      targetAccountId: "target",
      error: "old failure",
    };
    await f.reload.initialize();
    await f.reload.poll();
    assert.equal(f.session.reload.state, "failed");
    f.session.accountId = "target";
    f.native(null);
    await f.reload.poll();
    assert.equal(f.session.reload.state, "failed");
    f.native("native-exact");
    await f.reload.poll();
    assert.equal(f.session.reload.state, "completed");
    assert.equal(f.stops, 0);
  });
}

test("a delayed replacement that exits fails without replay", async () => {
  const f = fixture();
  f.session.reload = {
    state: "reloading",
    replacementStarted: true,
    nativeId: "native-exact",
  };
  f.native(null);
  await f.reload.initialize();
  assert.equal(f.session.reload.state, "reloading");
  f.session.status = "stopped";
  await f.reload.poll();
  assert.equal(f.session.reload.state, "failed");
  assert.equal(f.stops, 0);
});

test("stopping a replacement awaiting verification clears pending reload work", async () => {
  const f = fixture();
  f.services.sessions.stop = async () => {
    f.session.status = "stopped";
    f.session.reload = { ...f.session.reload, state: "idle", nativeId: null };
    return f.session;
  };
  f.session.reload = {
    state: "reloading",
    replacementStarted: true,
    nativeId: "native-exact",
  };
  f.reload.pending.add("session");
  await assert.rejects(f.reload.cancel("session"), {
    message: serverMessages.sessionReload.alreadyRestarting,
  });
  await f.reload.stop("session");
  assert.equal(f.session.status, "stopped");
  assert.equal(f.session.reload.state, "idle");
  await f.reload.poll();
  assert.equal(f.reload.pending.size, 0);
  assert.equal(f.stops, 0);
});

for (const phase of ["now", "when-idle", "prepare-error", "restart-error"]) {
  test(`reload reserves both accounts during ${phase} and releases usage afterwards`, async () => {
    const f = fixture();
    f.session.accountId = "source";
    // Stopped sessions isolate reservation checks from the running-session guard.
    f.session.status = "stopped";
    const lifecycle = createSessionLifecycle(f.services);
    Object.assign(f.services, { withAccountUsage: lifecycle.withAccountUsage });
    const protectedPreparation = async (_session, nativeId) => {
      assert.equal(await lifecycle.activeFor("source"), true);
      assert.equal(await lifecycle.activeFor("target"), true);
      if (phase === "prepare-error") throw Error("Preparation failed");
      return { nativeId };
    };
    f.services.prepareReload = protectedPreparation;
    const restartUsage = [];
    f.services.restartReload = async () => {
      restartUsage.push([
        await lifecycle.activeFor("source"),
        await lifecycle.activeFor("target"),
      ]);
      if (phase === "restart-error") throw Error("Restart failed");
      f.session.status = "running";
    };
    const body = {
      mode: phase === "when-idle" ? "when-idle" : "now",
      targetAccountId: "target",
      requestId: randomUUID(),
    };
    if (phase === "when-idle") {
      f.session.status = "running";
      f.activity("busy");
    }
    if (phase === "prepare-error")
      await assert.rejects(f.reload.request("session", body), /Preparation failed/);
    else await f.reload.request("session", body);
    if (phase === "now") assert.equal(f.session.reload.state, "completed");
    if (phase === "restart-error") assert.equal(f.session.reload.state, "failed");
    if (["now", "restart-error"].includes(phase))
      assert.deepEqual(restartUsage, [[true, true]]);
    f.session.status = "stopped";
    assert.equal(await lifecycle.activeFor("source"), false);
    assert.equal(await lifecycle.activeFor("target"), false);
    if (phase === "when-idle") {
      f.activity("idle");
      await f.reload.poll();
      assert.equal(f.session.reload.state, "completed");
      assert.deepEqual(restartUsage, [[true, true]]);
      f.session.status = "stopped";
      assert.equal(await lifecycle.activeFor("source"), false);
      assert.equal(await lifecycle.activeFor("target"), false);
    }
  });
}

test("an outdated CLI refuses a reload and keeps its update message when idle reload fails later", async () => {
  const { requireCliVersion } =
    await import("../../server/features/tools/cli-version.js");
  const outdated = await requireCliVersion("codex", "/opt/codex", {
    version: "0.100.0",
    managed: true,
  }).catch((error) => error);
  assert.equal(outdated.code, "CLI_UPDATE_REQUIRED");
  const f = fixture();
  f.fail(outdated);
  await assert.rejects(
    f.reload.request("session", { mode: "now", requestId: randomUUID() }),
    { code: "CLI_UPDATE_REQUIRED" },
  );
  f.fail(null);
  f.activity("busy");
  await f.reload.request("session", { mode: "when-idle", requestId: randomUUID() });
  f.fail(outdated);
  f.activity("idle");
  await f.reload.poll();
  assert.equal(f.stops, 0);
  assert.equal(f.session.reload.state, "failed");
  assert.equal(f.session.reload.error, outdated.message);
  assert.equal((await f.reload.status("session")).cause, outdated.message);
});

test("a when-idle reload whose last check finds a new turn keeps waiting instead of failing", async () => {
  const f = fixture();
  let busy = true;
  const restart = f.services.restartReload;
  f.services.restartReload = async (session, plan) => {
    // The CLI started a turn between the idle reading and the session lock.
    if (busy) {
      busy = false;
      throw Object.assign(Error(serverMessages.sessionReload.notIdle), {
        status: 409,
        notIdle: true,
      });
    }
    return restart(session, plan);
  };
  f.activity("working");
  await f.reload.request("session", { mode: "when-idle", requestId: randomUUID() });
  f.activity("idle");
  await f.reload.poll();
  assert.equal(f.session.reload.state, "waiting");
  assert.equal(f.session.reload.error, null);
  assert.equal(f.stops, 0);
  await f.reload.poll();
  assert.equal(f.stops, 1);
  assert.equal(f.session.reload.state, "completed");
});

// AGENTPIER-547: the model note waits for the CLI's own reading after the reload.
test("a model the resumed CLI shows again drops the note it could not be carried over", async () => {
  const f = fixture();
  const modelFallback = { displayed: "~openai/gpt-sol-latest", modelId: null };
  f.services.prepareReload = async (_session, id) => ({ nativeId: id, modelFallback });
  f.services.models = {
    read: async () => ({ currentModel: "~openai/gpt-sol-latest", currentSource: "cli" }),
  };
  const result = await f.reload.request("session", {
    requestId: randomUUID(),
    mode: "now",
  });
  assert.equal(result.state, "completed");
  assert.equal(result.modelFallback, null);
});

test("the note stays when the resumed CLI shows another model or none of its own", async () => {
  for (const reading of [
    { currentModel: "gpt-5", currentSource: "cli" },
    // Remembered from before the reload: not a reading of the resumed CLI.
    { currentModel: "Mythos Preview", currentSource: "confirmed" },
    { currentModel: null, currentSource: null },
  ]) {
    const f = fixture();
    const modelFallback = { displayed: "Mythos Preview", modelId: null };
    f.services.prepareReload = async (_session, id) => ({ nativeId: id, modelFallback });
    f.services.models = { read: async () => reading };
    f.reload.modelCheckMs = 0;
    const result = await f.reload.request("session", {
      requestId: randomUUID(),
      mode: "now",
    });
    assert.deepEqual(result.modelFallback, modelFallback, JSON.stringify(reading));
  }
});

test("a reload held by a startup prompt names it until the CLI is back", async () => {
  const { hookScreen } = await import("../fixtures/requests/codex-hook-trust.js");
  const { folderScreen } = await import("../fixtures/requests/claude-folder-trust.js");
  for (const [tool, screen, kind] of [
    ["codex", hookScreen(), "hook-review"],
    ["claude", folderScreen("/fixture/project"), "folder-trust"],
  ]) {
    const f = fixture();
    f.session.tool = tool;
    f.session.cwd = "/fixture/project";
    let raw = screen;
    f.services.activity.screen = async () => raw;
    f.services.restartReload = async () => {
      f.session.reload.replacementStarted = true;
      f.native(null);
    };
    const result = await f.reload.request("session", {
      mode: "now",
      requestId: randomUUID(),
    });
    assert.equal(result.state, "reloading");
    assert.deepEqual(result.prompt, { kind }, tool);
    // The pane the activity reading captured is read once, not captured again.
    let captures = 0;
    f.services.activity.screen = async () => {
      captures += 1;
      return raw;
    };
    f.services.activity.lastScreen = () => raw;
    raw = "› ";
    assert.equal((await f.reload.status("session")).prompt, null);
    raw = screen;
    assert.deepEqual((await f.reload.status("session")).prompt, { kind }, tool);
    assert.equal(captures, 0);
    f.native("native-exact");
    await f.reload.poll();
    const done = await f.reload.status("session");
    assert.equal(done.state, "completed");
    assert.equal(done.prompt, null);
  }
});
