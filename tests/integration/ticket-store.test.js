import test from "node:test";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { TicketStore } from "../../server/features/tickets/ticket-store.js";
import { checkTokenStoreAdapter } from "../helpers/token-store-contract.js";

const valid = {
  name: "Plane",
  baseUrl: "https://api.plane.so",
  workspaceSlug: "acme",
  token: "plane-secret",
};
const planeProject = "11111111-1111-4111-8111-111111111111";
function fixture(t) {
  const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), "agentpier-tickets-"));
  t.after(() => fs.rmSync(dataDir, { recursive: true, force: true }));
  return { dataDir, store: new TicketStore({ dataDir }) };
}

test("a Plane connection keeps its token in a private file only", (t) => {
  const { dataDir, store } = fixture(t);
  const saved = store.createConnection({ ...valid, baseUrl: "https://api.plane.so/" });
  assert.deepEqual(Object.keys(saved).sort(), [
    "baseUrl",
    "createdAt",
    "hasSecret",
    "id",
    "kind",
    "name",
    "workspaceSlug",
  ]);
  assert.equal(saved.baseUrl, "https://api.plane.so");
  assert.equal(saved.hasSecret, true);
  assert.equal(
    fs
      .readFileSync(path.join(dataDir, "ticket-sources.json"), "utf8")
      .includes("plane-secret"),
    false,
  );
  const secret = path.join(dataDir, "ticket-source-secrets", `${saved.id}.json`);
  assert.equal(fs.statSync(secret).mode & 0o777, 0o600);
  assert.equal(fs.statSync(path.dirname(secret)).mode & 0o777, 0o700);
  store.updateConnection(saved.id, { name: "Renamed", token: "" });
  const reopened = new TicketStore({ dataDir });
  assert.equal(reopened.token(saved.id), "plane-secret");
  assert.equal(reopened.connection(saved.id).name, "Renamed");
  store.updateConnection(saved.id, { token: "other" });
  assert.equal(new TicketStore({ dataDir }).token(saved.id), "other");
  assert.throws(() => store.connection("missing"), { status: 404 });
});

test("a new address origin needs the API key again; a new path does not", (t) => {
  const { store, dataDir } = fixture(t);
  const saved = store.createConnection({
    name: "Plane",
    baseUrl: "https://plane.example.com",
    workspaceSlug: "acme",
    token: "plane-secret",
  });
  for (const token of [undefined, null, ""])
    assert.throws(
      () => store.updateConnection(saved.id, { baseUrl: "https://evil.example", token }),
      { status: 400, message: /API/ },
    );
  assert.equal(store.connection(saved.id).baseUrl, "https://plane.example.com");
  store.updateConnection(saved.id, { baseUrl: "https://plane.example.com/plane" });
  assert.equal(store.token(saved.id), "plane-secret");
  store.updateConnection(saved.id, { baseUrl: "https://other.example", token: "new" });
  const reopened = new TicketStore({ dataDir });
  assert.equal(reopened.connection(saved.id).baseUrl, "https://other.example");
  assert.equal(reopened.token(saved.id), "new");
});

test("refuses plain http off loopback, userinfo, query and bad slugs or tokens", (t) => {
  const { store } = fixture(t);
  for (const baseUrl of [
    "http://plane.example.com",
    "https://u:p@plane.example.com",
    "https://h/?x=1",
    "https://h/#x",
    "ftp://h",
    "",
  ])
    assert.throws(() => store.createConnection({ ...valid, baseUrl }), { status: 400 });
  assert.doesNotThrow(() =>
    store.createConnection({ ...valid, baseUrl: "http://127.0.0.1:9000" }),
  );
  assert.throws(() => store.createConnection({ ...valid, workspaceSlug: "../x" }), {
    status: 400,
  });
  assert.throws(() => store.createConnection({ ...valid, token: "" }), { status: 400 });
  assert.throws(() => store.createConnection({ ...valid, token: "a\nb" }), {
    status: 400,
  });
  assert.throws(() => store.createConnection({ ...valid, token: "x".repeat(16385) }), {
    status: 400,
  });
});

test("a linked connection cannot be removed", (t) => {
  const { dataDir, store } = fixture(t);
  const { id } = store.createConnection(valid);
  store.setProjectLink("p1", "/repo", {
    plane: {
      connectionId: id,
      planeProjectId: planeProject,
      identifier: "ACME",
      name: "Acme",
      inProgressStateId: null,
    },
  });
  assert.throws(() => store.removeConnection(id), { status: 409 });
  store.setProjectLink("p1", "/repo", { plane: null });
  store.removeConnection(id);
  assert.equal(store.listConnections().length, 0);
  assert.equal(
    fs.existsSync(path.join(dataDir, "ticket-source-secrets", `${id}.json`)),
    false,
  );
});

test("project links default to no Plane and the 'in progress' label", (t) => {
  const { dataDir, store } = fixture(t);
  assert.deepEqual(store.projectLink("p1"), {
    projectId: "p1",
    repoPath: null,
    plane: null,
    github: { inProgressLabel: "in progress" },
  });
  const link = store.setProjectLink("p1", "/repo", {
    github: { inProgressLabel: "doing" },
  });
  assert.equal(link.github.inProgressLabel, "doing");
  assert.equal(link.repoPath, "/repo");
  assert.equal(
    new TicketStore({ dataDir }).projectLink("p1").github.inProgressLabel,
    "doing",
  );
  for (const inProgressLabel of ["a,b", "x".repeat(51)])
    assert.throws(
      () => store.setProjectLink("p1", "/repo", { github: { inProgressLabel } }),
      { status: 400, message: /GitHub-Label/ },
    );
  assert.throws(
    () =>
      store.setProjectLink("p1", "/repo", {
        plane: {
          connectionId: "nope",
          planeProjectId: planeProject,
          identifier: "ACME",
          name: "x",
        },
      }),
    { status: 404 },
  );
  assert.throws(
    () =>
      store.setProjectLink("p1", "/repo", {
        plane: { connectionId: "x", planeProjectId: "bad", identifier: "A", name: "x" },
      }),
    { status: 400 },
  );
});

test("start records are per project, newest first, capped at 500", (t) => {
  const { dataDir, store } = fixture(t);
  let clock = 1000;
  const base = { source: "github", kind: "session", targetId: "s" };
  for (let i = 0; i < 502; i++)
    store.addStart({
      ...base,
      projectId: i === 0 ? "other" : "p1",
      key: `o/r#${i}`,
      title: "t",
      url: "u",
      startedAt: clock++,
    });
  const mine = store.starts("p1");
  assert.ok(mine[0].startedAt > mine[1].startedAt);
  assert.equal(mine[0].key, "o/r#501");
  assert.equal(store.starts("other").length, 0, "the oldest record was dropped");
  assert.equal(store.startRecords.length, 500);
  assert.equal(store.findStart("p1", "github", "o/r#501").kind, "session");
  assert.equal(store.findStart("p1", "plane", "o/r#501"), undefined);
  const id = mine[0].id;
  assert.deepEqual(
    store.addStart({ ...base, projectId: "p2", key: "k", targetId: "t" }).writeBack,
    { state: "pending" },
  );
  const patched = store.patchStart(id, {
    writeBack: { state: "failed", code: "forbidden" },
  });
  assert.deepEqual(patched.writeBack, { state: "failed", code: "forbidden" });
  assert.deepEqual(
    new TicketStore({ dataDir }).findStart("p1", "github", "o/r#501").writeBack,
    { state: "failed", code: "forbidden" },
  );
  assert.throws(() => store.patchStart("missing", {}), { status: 404 });
  assert.throws(() => store.addStart({ ...base, projectId: "p1", key: "k", kind: "x" }), {
    status: 400,
  });
});

test("secret files are only reachable for well-formed connection ids", (t) => {
  const { dataDir, store } = fixture(t);
  fs.writeFileSync(
    path.join(dataDir, "ticket-sources.json"),
    JSON.stringify({
      version: 1,
      connections: [
        {
          id: "../../evil",
          name: "x",
          baseUrl: "https://h",
          workspaceSlug: "a",
          createdAt: 1,
        },
      ],
    }),
  );
  const crafted = new TicketStore({ dataDir });
  const outside = path.join(dataDir, "evil.json");
  fs.writeFileSync(outside, "keep");
  assert.throws(() => crafted.updateConnection("../../evil", { token: "t" }), {
    status: 404,
  });
  assert.throws(() => crafted.removeConnection("../../evil"), { status: 404 });
  assert.equal(fs.readFileSync(outside, "utf8"), "keep");
  assert.equal(store.token("../../evil"), null);
});

test("a failed save leaves no secret file behind", (t) => {
  const { dataDir, store } = fixture(t);
  store.save = () => {
    throw new Error("disk full");
  };
  assert.throws(() => store.createConnection(valid), /disk full/);
  assert.deepEqual(fs.readdirSync(path.join(dataDir, "ticket-source-secrets")), []);
  assert.equal(store.listConnections().length, 0);
});

test("updateConnection and project links validate their input", (t) => {
  const { store } = fixture(t);
  const { id } = store.createConnection(valid);
  for (const patch of [
    { name: "" },
    { baseUrl: "http://plane.example.com" },
    { workspaceSlug: "../x" },
    { token: "a\nb" },
  ])
    assert.throws(() => store.updateConnection(id, patch), { status: 400 });
  assert.throws(() => store.updateConnection("missing", {}), { status: 404 });
  assert.equal(store.connection(id).baseUrl, "https://api.plane.so");
  for (const repoPath of ["", null, 5, "/a\0b"])
    assert.throws(() => store.setProjectLink("p1", repoPath, {}), { status: 400 });
  assert.throws(() => store.setProjectLink("", "/repo", {}), { status: 400 });
});

test("a corrupt ticket-sources.json loads empty and is kept aside", (t) => {
  const { dataDir } = fixture(t);
  const file = path.join(dataDir, "ticket-sources.json");
  fs.writeFileSync(file, "{ not json");
  const store = new TicketStore({ dataDir, now: () => 42 });
  assert.deepEqual(store.listConnections(), []);
  assert.equal(fs.readFileSync(`${file}.corrupt-42`, "utf8"), "{ not json");
  store.createConnection(valid);
  assert.equal(new TicketStore({ dataDir }).listConnections().length, 1);
  fs.writeFileSync(file, "[]");
  assert.deepEqual(new TicketStore({ dataDir }).listConnections(), []);
});

test("start records use the injected clock", (t) => {
  const { dataDir } = fixture(t);
  const store = new TicketStore({ dataDir, now: () => 777 });
  const record = store.addStart({
    projectId: "p",
    source: "github",
    key: "o/r#1",
    kind: "session",
    targetId: "s",
  });
  assert.equal(record.startedAt, 777);
});

test("a write-back cut off by a restart reads as failed: interrupted", (t) => {
  const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), "ap-ticket-wb-"));
  t.after(() => fs.rmSync(dataDir, { recursive: true, force: true }));
  const store = new TicketStore({ dataDir });
  const base = {
    projectId: "p1",
    source: "github",
    title: "T",
    url: "",
    kind: "session",
    targetId: "s1",
  };
  store.addStart({ ...base, key: "acme/app#1", writeBack: { state: "pending" } });
  store.addStart({ ...base, key: "acme/app#2", writeBack: { state: "done" } });
  const reloaded = new TicketStore({ dataDir });
  assert.deepEqual(reloaded.findStart("p1", "github", "acme/app#1").writeBack, {
    state: "failed",
    code: "interrupted",
  });
  assert.deepEqual(reloaded.findStart("p1", "github", "acme/app#2").writeBack, {
    state: "done",
  });
});

test("a project move merges the source links field by field", (t) => {
  const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), "ap-ticket-move-"));
  t.after(() => fs.rmSync(dataDir, { recursive: true, force: true }));
  const store = new TicketStore({ dataDir });
  const { id } = store.createConnection(valid);
  const plane = {
    connectionId: id,
    planeProjectId: "11111111-1111-4111-8111-111111111111",
    identifier: "AP",
    name: "AgentPier",
  };
  // The old row has the Plane link and a label; the new one only the default label.
  store.setProjectLink("old", "/repo", { plane, github: { inProgressLabel: "doing" } });
  store.setProjectLink("new", "/repo2", {});
  store.moveProject("old", "new");
  const moved = store.projectLink("new");
  assert.equal(moved.plane.connectionId, id);
  assert.equal(moved.github.inProgressLabel, "doing");
  assert.equal(moved.repoPath, "/repo2");
  assert.equal(store.projectLink("old").plane, null);
  assert.equal(store.projects.filter((link) => link.projectId === "new").length, 1);
  // The new row's own values win where it has them.
  store.setProjectLink("old", "/repo", { github: { inProgressLabel: "wip" } });
  store.setProjectLink("new", "/repo2", { github: { inProgressLabel: "busy" } });
  store.moveProject("old", "new");
  assert.equal(store.projectLink("new").plane, null);
  assert.equal(store.projectLink("new").github.inProgressLabel, "busy");
});

test("the token store adapter follows the contract", async (t) => {
  const { store } = fixture(t);
  const connection = store.createConnection({
    ...valid,
    baseUrl: "https://plane.example.com/plane",
    token: "key-1",
  });
  await checkTokenStoreAdapter(store.tokenStore(), {
    kind: "plane",
    id: connection.id,
    origin: "https://plane.example.com",
    placement: { in: "header", name: "x-api-key", prefix: "" },
    secret: "key-1",
  });
  assert.deepEqual(store.planeBinding("https://plane.example.com/plane"), {
    kind: "plane",
    origin: "https://plane.example.com",
    placement: { in: "header", name: "x-api-key", prefix: "" },
  });
});

test(
  "markers() throws when a secret file cannot be read",
  { skip: process.getuid?.() === 0 && "root reads any file" },
  (t) => {
    const { dataDir, store } = fixture(t);
    const { id } = store.createConnection(valid);
    const adapter = store.tokenStore();
    const ref = randomUUID();
    assert.equal(adapter.commit(id, ref, "plane-secret"), true);
    assert.deepEqual(adapter.markers(), [ref]);
    const secret = path.join(dataDir, "ticket-source-secrets", `${id}.json`);
    fs.chmodSync(secret, 0o000);
    try {
      assert.throws(() => adapter.markers(), { code: "EACCES" });
    } finally {
      fs.chmodSync(secret, 0o600);
    }
  },
);

test("markers() throws when ticket-sources.json is damaged", (t) => {
  const { dataDir, store } = fixture(t);
  store.createConnection(valid);
  fs.writeFileSync(path.join(dataDir, "ticket-sources.json"), "{ not json");
  assert.throws(() => store.tokenStore().markers(), SyntaxError);
});
