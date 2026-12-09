import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { EventEmitter } from "node:events";
import { AssistantStore } from "../../server/features/assistants/assistant-store.js";
import { AssistantService } from "../../server/features/assistants/assistant-service.js";
import { AssistantProviderSynchronization } from "../../server/features/assistants/assistant-provider-synchronization.js";
import { WebSearchSettings } from "../../server/features/assistants/web-search-settings.js";
import { WebToolsChanges } from "../../server/features/assistants/web-tools-changes.js";
import { runtimePaths } from "../../server/features/assistants/runtime-paths.js";
import { webToolsSnapshot } from "../../server/features/assistants/runtimes/openclaw/openclaw-config/web-tools.js";
import { PendingRestart } from "../../server/features/assistants/pending-restart.js";

const searchPlugins = {
  duckduckgo: { id: "duckduckgo", directory: "/rt/ddg" },
  brave: { id: "brave", directory: "/rt/brave" },
};
const browser = { available: true, executablePath: "/usr/bin/chromium" };
const model = { connectionId: "c", modelId: "m" };
// The settings form always sends the original two capabilities.
const caps = (extra = {}) => ({ memory: false, reminders: false, ...extra });

function fixture(t) {
  const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), "assistant-web-restart-"));
  const store = new AssistantStore({ dataDir });
  const webSearch = new WebSearchSettings({ dataDir });
  const calls = [];
  let blockers = [];
  // What a Gateway start compiles: the current profiles, settings and browser.
  const compiled = (overrides = {}) =>
    webToolsSnapshot({
      profiles: store.listAssistants(),
      webTools: { search: webSearch.resolve(), browser, searchPlugins, ...overrides },
    });
  const runtime = Object.assign(new EventEmitter(), {
    paths: runtimePaths(dataDir),
    client: { ready: true, subscribe: () => () => {}, call: async () => ({}) },
    status: () => ({ availability: runtime.client.ready ? "ready" : "disabled" }),
    stop: async () => {
      calls.push("stop");
      runtime.client.ready = false;
      runtime.webTools = null;
    },
    start: async () => {
      calls.push("start");
      runtime.client.ready = true;
      runtime.webTools = compiled();
    },
    close: async () => {},
  });
  const service = new AssistantService({
    store,
    runtime,
    models: {},
    config: {
      apply: async (id) => calls.push(`apply:${id}`),
      reset() {},
    },
  });
  const maintenance = {
    enter: async () => {
      calls.push("enter");
      service.maintenance = true;
    },
    blockers: async () => blockers,
    quiesce: async () => calls.push("quiesce"),
    leave: async () => {
      calls.push("leave");
      service.maintenance = false;
    },
  };
  const synchronization = new AssistantProviderSynchronization({
    assistants: service,
    maintenance,
  });
  service.webTools = new WebToolsChanges({
    assistants: service,
    webSearch,
    synchronization,
    detect: () => browser,
  });
  t.after(async () => {
    await service.close();
    webSearch.close();
    fs.rmSync(dataDir, { recursive: true, force: true });
  });
  const agent = (name, capabilities = {}) =>
    store.createAssistant({
      name,
      instructions: "",
      model,
      capabilities: caps(capabilities),
    });
  return {
    store,
    webSearch,
    service,
    runtime,
    calls,
    agent,
    // The Gateway runs with what the current state compiles, or what `overrides`
    // (for example no browser yet) made it compile.
    started: (overrides) => {
      runtime.webTools = compiled(overrides);
    },
    setBlockers: (value) => {
      blockers = value;
    },
  };
}
const restartRequired = { status: 409, code: "ASSISTANT_RESTART_REQUIRED" };

test("a capability another agent already uses applies live without a restart", async (t) => {
  const f = fixture(t);
  f.agent("Reader", { webFetch: true });
  const second = f.agent("Writer");
  f.started();
  const saved = await f.service.update(
    second.id,
    { capabilities: caps({ webFetch: true }) },
    second.revision,
  );
  assert.equal(saved.capabilities.webFetch, true);
  assert.deepEqual(f.calls, [`apply:${second.id}`]);
});

test("switching web tools on or off for one agent applies live", async (t) => {
  const f = fixture(t);
  const a = f.agent("Home");
  f.started();
  const all = { webSearch: true, webFetch: true, browser: true, readPdfs: true };
  const on = await f.service.update(a.id, { capabilities: caps(all) }, a.revision);
  assert.equal(on.capabilities.browser, true);
  const visible = await f.service.update(a.id, { browserVisible: true }, on.revision);
  const off = Object.fromEntries(Object.keys(all).map((key) => [key, false]));
  await f.service.update(a.id, { capabilities: caps(off) }, visible.revision);
  assert.deepEqual(f.calls, [`apply:${a.id}`, `apply:${a.id}`, `apply:${a.id}`]);
});

test("a used capability whose section changed since the start asks for confirmation", async (t) => {
  const f = fixture(t);
  const a = f.agent("Home", { reminders: true, browser: true });
  f.agent("Other");
  // The browser was installed after the Gateway started.
  f.started({ browser: { available: false } });
  f.service.reminders = {
    disable: async (id) => f.calls.push(`disable:${id}`),
    close: async () => {},
  };
  // Also switching reminders off: they stay on until the owner confirms.
  await assert.rejects(
    f.service.update(a.id, { capabilities: caps({ webSearch: true }) }, a.revision),
    (error) => {
      assert.equal(error.status, restartRequired.status);
      assert.equal(error.code, restartRequired.code);
      assert.equal(error.key, "webToolsRestartRequired");
      assert.deepEqual(error.affected.agents.map((x) => x.name).sort(), [
        "Home",
        "Other",
      ]);
      assert.equal(error.affected.teamMembers, 0);
      return true;
    },
  );
  assert.equal(f.store.getAssistant(a.id).revision, a.revision);
  assert.equal(f.store.getAssistant(a.id).capabilities.webSearch, undefined);
  assert.deepEqual(f.calls, []);
  await f.service.update(a.id, { capabilities: caps({ webSearch: true }) }, a.revision, {
    confirmed: true,
  });
  // Reminders go off once no blocker can refuse, before the Gateway stops and the
  // profile is saved.
  assert.deepEqual(f.calls, [
    "enter",
    `disable:${a.id}`,
    "stop",
    "quiesce",
    "start",
    "leave",
    `apply:${a.id}`,
  ]);
  assert.equal(f.runtime.webTools.availability.browser, true);
});

test("in the app the change is saved at once and the restart waits until nothing is busy", async (t) => {
  const f = fixture(t);
  const a = f.agent("Home", { browser: true });
  f.started({ browser: { available: false } });
  const synchronization = f.service.webTools.synchronization;
  const pending =
    (synchronization.pending =
    f.service.pendingRestart =
      new PendingRestart({ assistants: f.service, synchronization, retryMs: 5 }));
  f.setBlockers(["ASSISTANT_WORK"]);
  const saved = await f.service.update(
    a.id,
    { capabilities: caps({ browser: true, webSearch: true }) },
    a.revision,
  );
  // No question and no refusal: saved and applied live, the restart recorded.
  assert.equal(saved.capabilities.webSearch, true);
  assert.equal(f.store.getAssistant(a.id).capabilities.webSearch, true);
  assert.deepEqual(pending.status().reasons, ["webTools"]);
  assert.deepEqual(
    pending.status().affected.agents.map((x) => x.name),
    ["Home"],
  );
  assert.equal(f.calls[0], `apply:${a.id}`);
  for (let n = 0; n < 200 && !pending.status()?.waitingFor.length; n++)
    await new Promise((r) => setTimeout(r, 5));
  assert.deepEqual(pending.status().waitingFor, ["ASSISTANT_WORK"]);
  // Busy: the retries never entered maintenance.
  await new Promise((r) => setTimeout(r, 30));
  assert.equal(f.calls.includes("enter"), false);
  assert.ok(!f.service.maintenance);
  // Idle: it restarts by itself, and the Gateway now compiles the browser.
  f.setBlockers([]);
  for (let n = 0; n < 200 && pending.status(); n++)
    await new Promise((r) => setTimeout(r, 5));
  assert.equal(pending.status(), null);
  assert.equal(f.runtime.webTools.availability.browser, true);
  assert.ok(f.calls.includes("stop") && f.calls.includes("start"));
});

test("busy work refuses the confirmed restart and persists nothing", async (t) => {
  const f = fixture(t);
  const a = f.agent("Home", { reminders: true });
  f.started({ browser: { available: false } });
  f.service.reminders = {
    disable: async (id) => f.calls.push(`disable:${id}`),
    close: async () => {},
  };
  f.setBlockers(["ASSISTANT_WORK"]);
  // Also switching reminders off: a refused restart leaves them on.
  await assert.rejects(
    f.service.update(a.id, { capabilities: caps({ browser: true }) }, a.revision, {
      confirmed: true,
    }),
    { status: 409, key: "active" },
  );
  const stored = f.store.getAssistant(a.id);
  assert.equal(stored.revision, a.revision);
  assert.equal(stored.capabilities.browser, undefined);
  assert.equal(stored.capabilities.reminders, true);
  assert.deepEqual(f.calls, ["enter", "leave"]);
  assert.equal(f.service.maintenance, false);
});

test("a stopped Gateway or a temporary member's change never restarts", async (t) => {
  const f = fixture(t);
  const a = f.agent("Home");
  f.started();
  const member = f.store.reserveMember({
    id: "member-1",
    parent: a.id,
    assignment: { name: "Helper", role: "Helper", assignment: "Fixture" },
    snapshot: { instructions: "", model },
    teamId: "team-1",
    lifetime: "temporary",
  });
  const changed = await f.service.update(
    member.id,
    { capabilities: caps({ browser: true }) },
    member.revision,
  );
  assert.equal(changed.capabilities.browser, true);
  assert.deepEqual(f.calls, [`apply:${member.id}`]);
  f.calls.length = 0;
  f.runtime.client.ready = false;
  const saved = await f.service.update(
    a.id,
    { capabilities: caps({ webSearch: true }) },
    a.revision,
  );
  // The next start compiles it; nothing was applied to a stopped Gateway.
  assert.equal(saved.capabilities.webSearch, true);
  assert.deepEqual(f.calls, []);
});

test("a changed search provider or key restarts the Gateway once confirmed", async (t) => {
  const f = fixture(t);
  f.agent("Home", { webSearch: true });
  f.started();
  const brave = { revision: 0, provider: "brave", braveKey: "secret-brave-fixture" };
  await assert.rejects(f.service.webTools.saveSearch(brave), restartRequired);
  assert.equal(f.webSearch.get().provider, "duckduckgo");
  assert.equal(f.webSearch.get().hasBraveKey, false);
  assert.deepEqual(f.calls, []);
  const saved = await f.service.webTools.saveSearch(brave, { confirmed: true });
  assert.equal(saved.provider, "brave");
  assert.deepEqual(f.calls, ["enter", "stop", "quiesce", "start", "leave"]);
  // The running state never holds the key.
  assert.equal(
    JSON.stringify(f.runtime.webTools).includes("secret-brave-fixture"),
    false,
  );
  f.calls.length = 0;
  // The same settings again change nothing, so they save without a restart.
  const again = await f.service.webTools.saveSearch({
    ...brave,
    revision: saved.revision,
  });
  assert.equal(again.revision, saved.revision + 1);
  // A new key is a new plugin entry.
  await assert.rejects(
    f.service.webTools.saveSearch({ ...brave, revision: again.revision, braveKey: "k2" }),
    restartRequired,
  );
  assert.deepEqual(f.calls, []);
});

test("search settings save directly while no agent uses web search", async (t) => {
  const f = fixture(t);
  f.agent("Home", { webFetch: true });
  f.started();
  const saved = await f.service.webTools.saveSearch({
    revision: 0,
    provider: "brave",
    braveKey: "secret-brave-fixture",
  });
  assert.equal(saved.provider, "brave");
  assert.deepEqual(f.calls, []);
  // Invalid input and stale revisions fail before any restart decision.
  await assert.rejects(f.service.webTools.saveSearch({ revision: 0, provider: "x" }), {
    status: 400,
  });
  await assert.rejects(
    f.service.webTools.saveSearch({ revision: 0, provider: "duckduckgo" }),
    { status: 409, key: "conflict" },
  );
});

test("in the app a changed search key is saved at once and its restart queued", async (t) => {
  const f = fixture(t);
  f.agent("Home", { webSearch: true });
  f.started();
  const queued = [];
  f.service.webTools.synchronization.pending = {
    request: (reason, affected) => queued.push({ reason, affected }),
  };
  const saved = await f.service.webTools.saveSearch({
    revision: 0,
    provider: "brave",
    braveKey: "secret-brave-fixture",
  });
  assert.equal(saved.provider, "brave");
  assert.deepEqual(f.calls, []);
  assert.deepEqual(
    queued.map((entry) => entry.reason),
    ["webSearch"],
  );
  assert.deepEqual(
    queued[0].affected.agents.map((agent) => agent.name),
    ["Home"],
  );
});

// A Brave key the vault took (withBraveKey hands its ref to the write): `refs` records
// the ref each save was given; the stored row itself stays a file key here.
function vaultSaves(f) {
  const ref = "0f1e2d3c-4b5a-4968-8776-655443322110";
  const refs = [];
  const save = f.webSearch.save.bind(f.webSearch);
  f.webSearch.withBraveKey = (_input, write) => write(ref);
  f.webSearch.save = (input, options = {}) => {
    refs.push(options.vaultRef);
    return save(input);
  };
  return { ref, refs };
}

test("a vault ref reaches the save in the queued and in the confirmed restart branch", async (t) => {
  const queuedBranch = fixture(t);
  queuedBranch.agent("Home", { webSearch: true });
  queuedBranch.started();
  const queued = [];
  queuedBranch.service.webTools.synchronization.pending = {
    request: (reason) => queued.push(reason),
  };
  const inApp = vaultSaves(queuedBranch);
  const brave = { revision: 0, provider: "brave", braveKey: "secret-brave-fixture" };
  await queuedBranch.service.webTools.saveSearch(brave);
  assert.deepEqual(queued, ["webSearch"]);
  assert.deepEqual(inApp.refs, [inApp.ref]);

  const confirmedBranch = fixture(t);
  confirmedBranch.agent("Home", { webSearch: true });
  confirmedBranch.started();
  const confirmed = vaultSaves(confirmedBranch);
  await confirmedBranch.service.webTools.saveSearch(brave, { confirmed: true });
  assert.deepEqual(confirmedBranch.calls, ["enter", "stop", "quiesce", "start", "leave"]);
  assert.deepEqual(confirmed.refs, [confirmed.ref]);
});
