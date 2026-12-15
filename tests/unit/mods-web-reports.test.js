import test from "node:test";
import assert from "node:assert/strict";
import { createWebReporter, revisionOf } from "../../web/lib/mods/web-reports.js";

const failure = (modId, at, message = "boom") => ({
  modId,
  where: "activate",
  message,
  at,
});

test("web reports: the revision comes from the entry URL", () => {
  assert.equal(revisionOf("/api/mods/a-b/web/r123/main.mjs"), "r123");
  assert.equal(revisionOf("/api/mods/a-b/web/r1/sub/main.mjs"), "r1");
  assert.equal(revisionOf(null), null);
  assert.equal(revisionOf("/elsewhere/main.mjs"), null);
});

test("web reports: each failure is sent once, with its mod's revision", () => {
  const sent = [];
  const reporter = createWebReporter({ send: (modId, body) => sent.push([modId, body]) });
  const revisions = new Map([["a", "r1"]]);
  const list = [failure("a", 1), failure("b", 1)];
  reporter.failures(list, revisions);
  reporter.failures(list, revisions);
  assert.deepEqual(sent, [["a", { revision: "r1", where: "activate", message: "boom" }]]);
  // The same failure recorded again later is a new one.
  reporter.failures([failure("a", 2)], revisions);
  assert.equal(sent.length, 2);
  // Only failures still recorded are remembered: one cleared and recorded again is new.
  reporter.failures([], revisions);
  reporter.failures([failure("a", 2)], revisions);
  assert.equal(sent.length, 3);
  // Long messages are cut to 2000 characters.
  reporter.failures([failure("a", 3, "x".repeat(5000))], revisions);
  assert.equal(sent[3][1].message.length, 2000);
  // The same long failure again is not sent twice (the key uses the cut message).
  reporter.failures([failure("a", 3, "x".repeat(5000))], revisions);
  assert.equal(sent.length, 4);
});

test("web reports: a load is sent once per revision", () => {
  const sent = [];
  const reporter = createWebReporter({ send: (modId, body) => sent.push([modId, body]) });
  reporter.loaded("a", "r1");
  reporter.loaded("a", "r1");
  reporter.loaded("a", null);
  reporter.loaded("a", "r2");
  assert.deepEqual(sent, [
    ["a", { revision: "r1", loaded: true }],
    ["a", { revision: "r2", loaded: true }],
  ]);
});

test("web reports: at most 20 per mod and minute; failed sends are swallowed", async () => {
  let time = 0;
  let calls = 0;
  const reporter = createWebReporter({
    now: () => time,
    send: () => {
      calls += 1;
      if (calls % 2) throw new Error("offline");
      return Promise.reject(new Error("refused"));
    },
  });
  const revisions = new Map([
    ["a", "r1"],
    ["b", "r1"],
  ]);
  reporter.failures(
    Array.from({ length: 30 }, (_, index) => failure("a", index)),
    revisions,
  );
  assert.equal(calls, 20);
  reporter.failures([failure("b", 0)], revisions);
  assert.equal(calls, 21, "another mod has its own limit");
  time = 60_001;
  reporter.failures([failure("a", 99)], revisions);
  assert.equal(calls, 22);
  await new Promise((resolve) => setImmediate(resolve));
});

test("web reports: the loader tells of a successful load only", async () => {
  const { createModLoader } = await import("../../web/lib/mods/mod-loader.js");
  const { createRegistry } = await import("../../web/lib/mods/registry.js");
  const React = (await import("react")).default;
  const registry = createRegistry();
  const loadedIds = [];
  const loader = createModLoader({
    registry,
    React,
    navigate: () => {},
    request: async () => ({}),
    language: () => "en",
    modsOff: () => false,
    timeoutMs: 50,
    onLoaded: (record) => {
      loadedIds.push(record.id);
      throw new Error("reporting never fails a load");
    },
  });
  const modules = {
    "/good.mjs": { activate: () => {} },
    "/bad.mjs": {
      activate: () => {
        throw new Error("nope");
      },
    },
  };
  const mod = (id, entry) => ({ id, enabled: true, order: 0, web: { entry } });
  await loader.syncMods(
    { mods: [mod("good", "/good.mjs"), mod("bad", "/bad.mjs")] },
    { importModule: async (url) => modules[url] },
  );
  assert.deepEqual(loadedIds, ["good"]);
  assert.deepEqual(
    registry.failures().map((item) => item.modId),
    ["bad"],
  );
});
