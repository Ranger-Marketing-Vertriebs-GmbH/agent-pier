import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { SshSessions } from "../../server/features/ssh/ssh-sessions.js";
import { createSshProjectBinding } from "../../server/features/ssh/ssh-project-scope.js";
import { writePrivate } from "../../server/lib/storage.js";

function fixture(t) {
  const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), "agentpier-ssh-grants-"));
  t.after(() => fs.rmSync(dataDir, { recursive: true, force: true }));
  const accesses = [{ id: "server-one", name: "Lab", host: "192.0.2.1" }];
  const store = {
    list: () => accesses,
    get: (id) => {
      const item = accesses.find((item) => item.id === id);
      if (!item) throw Error("unknown access");
      return item;
    },
  };
  const session = {
    id: "session-one",
    accountId: "local-codex",
    tool: "codex",
    createdAt: "2026-09-08",
    status: "running",
  };
  const save = () =>
    writePrivate(path.join(dataDir, "sessions", `${session.id}.json`), session);
  save();
  return { dataDir, session, save, store, grants: new SshSessions({ dataDir, store }) };
}

test("live assignment works without launch mutation and revocation drops the host", async (t) => {
  const { grants, session, dataDir } = fixture(t);
  assert.deepEqual(await grants.effective(session), []);
  const original = fs.readFileSync(path.join(dataDir, "sessions", `${session.id}.json`));
  const result = await grants.set(session, ["server-one"]);
  assert.deepEqual(result.assignedIds, ["server-one"]);
  assert.match(result.commands[0].command, /ssh\.mjs/);
  assert.equal(result.commands[0].command.includes("PRIVATE KEY"), false);
  assert.deepEqual(await grants.effective(session), ["server-one"]);
  assert.deepEqual(
    fs.readFileSync(path.join(dataDir, "sessions", `${session.id}.json`)),
    original,
  );
  await grants.set(session, []);
  assert.deepEqual(await grants.effective(session), []);
});

test("grants are identity bound and reject stopped, login, headless and malformed sessions", async (t) => {
  const { grants, session } = fixture(t);
  await grants.set(session, ["server-one"]);
  const reused = { ...session, createdAt: "reused" };
  assert.deepEqual(grants.assigned(reused), []);
  assert.deepEqual(await grants.effective(reused), []);
  await assert.rejects(grants.effective({ ...session, status: "stopped" }), /laufenden/);
  for (const change of [{ purpose: "login" }, { pipeline: { headless: true } }]) {
    assert.throws(() =>
      grants.set({ ...session, status: "running", ...change }, ["server-one"]),
    );
  }
  assert.throws(() => grants.assigned({ ...session, id: "../../escape" }));
  assert.throws(() => grants.validate(["server-one", "server-one"]));
  assert.throws(() => grants.validate(["missing"]));
});

test("an account switch keeps the assigned hosts, also one made before this rule", async (t) => {
  const { grants, session, dataDir } = fixture(t);
  await grants.set(session, ["server-one"]);
  const switched = { ...session, accountId: "another", deliveryAccountId: "local-codex" };
  assert.deepEqual(grants.assigned(switched), ["server-one"]);
  assert.deepEqual(await grants.effective(switched), ["server-one"]);
  // The stored form stays the one earlier releases read.
  const file = path.join(dataDir, "ssh", "grants", `${session.id}.json`);
  assert.deepEqual(JSON.parse(fs.readFileSync(file)).identity, [
    session.id,
    "local-codex",
    "codex",
    session.createdAt,
  ]);
  for (const other of [{ tool: "claude" }, { createdAt: "reused" }])
    assert.deepEqual(grants.assigned({ ...switched, ...other }), []);
  for (const identity of [undefined, null, "text", [], [session.id]]) {
    writePrivate(file, { identity, accessIds: ["server-one"] });
    assert.deepEqual(grants.assigned(session), []);
  }
});

test("a stopped session keeps its assignment but reaches nothing with it", async (t) => {
  const { grants, session } = fixture(t);
  await grants.set(session, ["server-one"]);
  const stopped = { ...session, status: "stopped" };
  const shown = await grants.get(stopped);
  assert.deepEqual(shown.assignedIds, ["server-one"]);
  assert.deepEqual(shown.commands, []);
  await assert.rejects(grants.effective(stopped), /laufenden/);
  assert.deepEqual(await grants.effective(session), ["server-one"]);
});

test("restart retains grants, removal drops access from every session, owner-only files", async (t) => {
  const { grants, session, dataDir, store } = fixture(t);
  await grants.set(session, ["server-one"]);
  const next = new SshSessions({ dataDir, store });
  assert.deepEqual((await next.get(session)).assignedIds, ["server-one"]);
  const file = path.join(dataDir, "ssh", "grants", `${session.id}.json`);
  assert.equal(fs.statSync(file).mode & 0o777, 0o600);
  next.revokeAccess("server-one");
  assert.deepEqual((await grants.get(session)).assignedIds, []);
  await grants.set(session, ["server-one"]);
  grants.discard(session.id);
  assert.deepEqual(await grants.effective(session), []);
});

test("project grants are dynamic and deduplicate explicit grants", async (t) => {
  const { grants, session, dataDir, store, save } = fixture(t);
  session.sshTools = { project: await createSshProjectBinding(dataDir) };
  save();
  const hosts = store.list();
  hosts.push({ id: "project-host", projectId: session.sshTools.project.projectId });
  await grants.set(session, ["server-one", "project-host"]);
  assert.deepEqual(await grants.effective(session), ["server-one", "project-host"]);
  assert.deepEqual((await grants.get(session)).inheritedIds, ["project-host"]);
  await grants.set(session, ["server-one"]);
  assert.deepEqual(await grants.effective(session), ["server-one", "project-host"]);
  hosts[1].projectId = "foreign";
  assert.deepEqual(await grants.effective(session), ["server-one"]);
  hosts[1].projectId = session.sshTools.project.projectId;
  session.sshTools.project.launch.ino = "replaced";
  await assert.rejects(grants.effective(session), { code: "SSH_PROJECT_CHANGED" });
});

test("inspection remains available for stopped or excluded sessions without inherited grants", async (t) => {
  const { grants, session, dataDir, store } = fixture(t);
  session.sshTools = { project: await createSshProjectBinding(dataDir) };
  store
    .list()
    .push({ id: "project-host", projectId: session.sshTools.project.projectId });
  await grants.set(session, ["server-one"]);
  grants.discard(session.id);
  for (const change of [
    { status: "stopped" },
    { purpose: "login" },
    { pipeline: { headless: true } },
    { tool: "unsupported" },
  ]) {
    const excluded = { ...session, ...change };
    const result = await grants.get(excluded);
    assert.deepEqual(result.assignedIds, []);
    assert.deepEqual(result.inheritedIds, []);
    assert.deepEqual(result.commands, []);
    assert.equal(result.accesses.length, 2);
    assert.throws(() => grants.set(excluded, ["server-one"]), /laufenden/);
    await assert.rejects(grants.effective(excluded), /laufenden/);
  }
});

test("effective grants and inspection observe revocation during project validation", async (t) => {
  const { grants, session } = fixture(t);
  const inherited = grants.inherited.bind(grants);
  for (const operation of ["effective", "get"]) {
    await grants.set(session, ["server-one"]);
    grants.inherited = async (...args) => {
      const ids = await inherited(...args);
      grants.discard(session.id);
      return ids;
    };
    const result = await grants[operation](session);
    grants.inherited = inherited;
    if (operation === "effective") assert.deepEqual(result, []);
    else {
      assert.deepEqual(result.assignedIds, []);
      assert.deepEqual(result.commands, []);
    }
  }
});
