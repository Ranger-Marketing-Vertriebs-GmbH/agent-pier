import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { BrowserStore } from "../../server/features/browsers/browser-store.js";
import {
  SessionBrowserGrants,
  browserEligible,
} from "../../server/features/browsers/session-browser-grants.js";

const binding = { projectId: "p1", launch: { path: "/work/p1" } };
const running = (extra = {}) => ({
  id: "session-1",
  createdAt: "2026-11-30T10:00:00.000Z",
  tool: "codex",
  status: "running",
  ...extra,
});

function fixture(t, validate = async (b) => b) {
  const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), "browser-grants-"));
  t.after(() => fs.rmSync(dataDir, { recursive: true, force: true }));
  fs.mkdirSync(path.join(dataDir, "sessions"));
  const save = (session) => {
    fs.writeFileSync(
      path.join(dataDir, "sessions", `${session.id}.json`),
      JSON.stringify(session),
    );
    return session;
  };
  const store = new BrowserStore({ dataDir });
  const grants = new SessionBrowserGrants({
    dataDir,
    store,
    validateSshProjectBinding: (b) => validate(b),
    log: () => {},
  });
  let changes = 0;
  grants.onChange = () => changes++;
  return { dataDir, save, store, grants, changes: () => changes };
}

test("an owner-started session inherits browsers of its project", async (t) => {
  const { save, store, grants } = fixture(t);
  const shop = store.create({ name: "Shop", projectIds: ["p1"] });
  store.create({ name: "Other", projectIds: ["p2"] });
  const session = save(running());
  grants.record(session, { browserIds: [], projectBinding: binding });
  assert.deepEqual(await grants.effective(session), [shop.id]);
  assert.deepEqual(grants.get(session), {
    browserIds: [],
    inherited: [{ id: shop.id, projectId: "p1" }],
  });
});

test("an agent-started session does not inherit", async (t) => {
  const { save, store, grants } = fixture(t);
  store.create({ name: "Shop", projectIds: ["p1"] });
  const own = store.create({ name: "Own" });
  const session = save(
    running({ startedBy: { kind: "agent", assistantId: "a1", name: "Bot" } }),
  );
  grants.record(session, { browserIds: [own.id], projectBinding: binding });
  assert.deepEqual(await grants.effective(session), [own.id]);
  assert.deepEqual(grants.get(session).inherited, []);
});

test("a changed project folder drops inherited browsers", async (t) => {
  const { save, store, grants } = fixture(t, async () => {
    throw Object.assign(new Error("changed"), { code: "SSH_PROJECT_CHANGED" });
  });
  store.create({ name: "Shop", projectIds: ["p1"] });
  const own = store.create({ name: "Own" });
  const session = save(running());
  grants.record(session, { browserIds: [own.id], projectBinding: binding });
  assert.deepEqual(await grants.effective(session), [own.id]);
});

test("a grant of an older session with the same id is ignored", async (t) => {
  const { save, store, grants } = fixture(t);
  const own = store.create({ name: "Own" });
  grants.record(save(running()), { browserIds: [own.id], projectBinding: binding });
  const newer = save(running({ createdAt: "2026-11-30T11:00:00.000Z" }));
  assert.deepEqual(grants.get(newer), { browserIds: [], inherited: [] });
  assert.deepEqual(await grants.effective(newer), []);
});

test("remove drops the browser from every session grant", async (t) => {
  const { save, store, grants, dataDir } = fixture(t);
  const a = store.create({ name: "A" });
  const b = store.create({ name: "B" });
  const s1 = save(running());
  const s2 = save(running({ id: "session-2" }));
  grants.record(s1, { browserIds: [a.id, b.id] });
  grants.record(s2, { browserIds: [a.id] });
  grants.dropBrowser(a.id);
  assert.deepEqual(grants.get(s1).browserIds, [b.id]);
  assert.deepEqual(grants.get(s2).browserIds, []);
  assert.equal(grants.entries.has("session-2"), false);
  const stored = JSON.parse(
    fs.readFileSync(path.join(dataDir, "browsers", "session-grants.json"), "utf8"),
  );
  assert.deepEqual(Object.keys(stored.sessions), ["session-1"]);
});

test("set replaces explicit browsers, validates ids and discard removes the entry", async (t) => {
  const { save, store, grants, changes } = fixture(t);
  const a = store.create({ name: "A" });
  const session = save(running());
  grants.record(session, { browserIds: [], projectBinding: binding });
  assert.deepEqual(grants.set(session, { browserIds: [a.id] }).browserIds, [a.id]);
  assert.throws(() => grants.set(session, { browserIds: ["b-000000000000"] }), {
    code: "BROWSER_ASSIGNMENT_INVALID",
  });
  assert.equal(grants.entries.get("session-1").projectId, "p1");
  const before = changes();
  grants.discard("session-1");
  assert.equal(grants.entries.size, 0);
  assert.ok(changes() > before);
});

test("an entry survives a restart and a damaged file grants nothing", (t) => {
  const { save, store, grants, dataDir } = fixture(t);
  const a = store.create({ name: "A" });
  const session = save(running());
  grants.record(session, { browserIds: [a.id] });
  const again = new SessionBrowserGrants({ dataDir, store, log: () => {} });
  assert.deepEqual(again.get(session).browserIds, [a.id]);
  fs.writeFileSync(path.join(dataDir, "browsers", "session-grants.json"), "{ nope");
  const logged = [];
  const broken = new SessionBrowserGrants({ dataDir, store, log: (l) => logged.push(l) });
  assert.deepEqual(broken.get(session).browserIds, []);
  assert.equal(logged.length, 1);
  assert.match(logged[0], /^Browsers for coding sessions: session-grants\.json/);
  assert.doesNotMatch(logged[0], /Android/);
});

test("browserEligible matches the device rule", () => {
  assert.equal(browserEligible(running()), true);
  assert.equal(browserEligible(running({ purpose: "login" })), false);
  assert.equal(browserEligible(running({ pipeline: {} })), false);
  assert.equal(browserEligible(running({ status: "stopped" })), false);
});

test("inherit recorded at launch wins over startedBy and survives set", async (t) => {
  const { save, store, grants } = fixture(t);
  const shop = store.create({ name: "Shop", projectIds: ["p1"] });
  const own = store.create({ name: "Own" });
  const session = save(running());
  grants.record(session, { browserIds: [], projectBinding: binding, inherit: false });
  assert.deepEqual(await grants.effective(session), []);
  grants.set(session, { browserIds: [own.id] });
  assert.deepEqual(await grants.effective(session), [own.id]);
  assert.equal((await grants.effective(session)).includes(shop.id), false);
});

test("effectiveFor reads the session by its id", async (t) => {
  const { save, store, grants } = fixture(t);
  const shop = store.create({ name: "Shop" });
  const session = save(running());
  grants.record(session, { browserIds: [shop.id] });
  assert.deepEqual(await grants.effectiveFor(session.id), [shop.id]);
  assert.deepEqual(await grants.effectiveFor("session-2"), []);
  assert.deepEqual(await grants.effectiveFor("../etc"), []);
});
