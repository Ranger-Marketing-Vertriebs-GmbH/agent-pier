// The model door on the GitHub broker's real loopback listener: `/model/…` goes to the
// door set by useModelDoor, everything else to the MCP door. A stub stands in for the
// vault forwarder; data dir and home are temp folders.
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { AccessTokens } from "../../server/features/github-broker/access-tokens.js";
import { BrokerRoutes } from "../../server/features/github-broker/broker-routes.js";
import { GithubBroker } from "../../server/features/github-broker/github-broker.js";
import { createModelDoor } from "../../server/features/github-broker/model-door.js";
import { send, startStubForwarder, until } from "../helpers/stub-model-forwarder.js";

const REF = "11111111-2222-4333-8444-555555555555";
const HOLDER = "model:session:s1";
const PATH = "/model/c-or1/main/api/v1/chat/completions";

async function setup(t, { mcpLimits, forwarder } = {}) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "ap-modeldoor-"));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const home = fs.mkdtempSync("/tmp/apmd-");
  t.after(() => fs.rmSync(home, { recursive: true, force: true }));
  const stub = forwarder ?? (await startStubForwarder(t));
  const lines = [];
  const log = { warn: (line) => lines.push(String(line)), info() {}, error() {} };
  const accessTokens = new AccessTokens({
    file: path.join(dir, "data", "github-broker", "access.json"),
    log,
  });
  const routes = new BrokerRoutes({
    accessTokens,
    githubTokens: { refs: () => null },
    repositories: {
      credential: () => {
        throw new Error("not found");
      },
      secret: () => null,
    },
  });
  const broker = new GithubBroker({
    dataDir: path.join(dir, "data"),
    routes,
    accessTokens,
    forwarderSocket: stub.socket,
    directRequest: () => {
      throw new Error("no direct request in these tests");
    },
    log,
    home,
    mcpLimits,
  });
  t.after(() => broker.close());
  await broker.start();
  const modelRoutes = {
    resolve: (token) => accessTokens.resolve(token),
    target: (name, slot) =>
      name === "c-or1" && slot === "main" ? { ref: REF, basePaths: ["/api/v1"] } : null,
  };
  const get = (options) => send(broker.port, options);
  return { broker, stub, lines, modelRoutes, get };
}

test("the broker sends /model/ to the model door and everything else to the MCP door", async (t) => {
  const s = await setup(t);
  // Without a model door the listener answers the model door's 404 body.
  const none = await s.get({ path: PATH });
  assert.equal(none.status, 404);
  assert.equal(none.headers["content-type"], "application/json");
  assert.deepEqual(JSON.parse(none.body), {
    type: "error",
    error: { type: "not_found_error", message: "Unknown model route." },
  });
  s.broker.useModelDoor(
    createModelDoor({
      routes: s.modelRoutes,
      forwarderSocket: s.stub.socket,
      log: console,
    }),
  );
  const token = s.broker.issueToken(HOLDER, { models: ["c-or1"] });
  const answer = await s.get({
    path: PATH,
    headers: { authorization: `Bearer ${token}` },
  });
  assert.equal(answer.status, 200);
  assert.equal(s.stub.requests.length, 1);
  assert.equal(s.stub.requests[0].url, "/api/v1/chat/completions");
  assert.equal(s.stub.requests[0].headers["agentpier-vault-token"], REF);
  // The MCP door keeps its own paths and texts, and does not take a model token.
  const mcp = await s.get({
    path: "/api/v3/user",
    headers: { authorization: `Bearer ${token}` },
  });
  assert.equal(mcp.status, 401);
  assert.match(mcp.headers["content-type"], /^text\/plain/);
  // A path that merely contains /model/ is not the model door's.
  assert.equal((await s.get({ path: "/api/v3/model/c-or1/main" })).status, 401);
  assert.equal(s.stub.requests.length, 1);
});

test("the listener keeps a /model/ socket past the MCP door's 300 s idle", async (t) => {
  // Time scaled: the MCP door's idle is 150 ms, the model door's socket bound 5 s, and
  // the vault answers after 600 ms.
  const forwarder = await startStubForwarder(t, { hold: true });
  const s = await setup(t, { forwarder, mcpLimits: { idleMs: 150 } });
  const handler = createModelDoor({
    routes: s.modelRoutes,
    forwarderSocket: forwarder.socket,
    log: console,
    limits: { socketTimeoutMs: 5000 },
  });
  let seen;
  s.broker.useModelDoor((req, res) => {
    handler(req, res);
    seen = req.socket.timeout;
  });
  const token = s.broker.issueToken(HOLDER, { models: ["c-or1"] });
  const pending = s.get({ path: PATH, headers: { "x-api-key": token } });
  await until(() => forwarder.held.length === 1);
  await new Promise((resolve) => setTimeout(resolve, 600));
  forwarder.release();
  const answer = await pending;
  assert.equal(answer.status, 200);
  assert.equal(seen, 5000);

  // With the default limits the door sets 660 s on the server-side socket.
  const defaults = createModelDoor({
    routes: s.modelRoutes,
    forwarderSocket: forwarder.socket,
    log: console,
  });
  s.broker.useModelDoor((req, res) => {
    defaults(req, res);
    seen = req.socket.timeout;
  });
  assert.equal((await s.get({ path: "/model/c-x/main/" })).status, 401);
  assert.equal(seen, 660_000);
});

test("issueToken takes model: holders", async (t) => {
  const s = await setup(t);
  for (const holder of ["model:session:s1", "model:openclaw", "model:hermes:h1"]) {
    const token = s.broker.issueToken(holder, { models: ["c-or1"] });
    assert.equal(typeof token, "string");
    assert.equal(s.broker.token(holder), token);
    // A model holder has no gh socket.
    assert.equal(s.broker.socket(holder), null);
  }
  assert.throws(() => s.broker.issueToken("session:s1", { models: [] }), /issue/);
  assert.throws(() => s.broker.issueToken("models:x", { models: [] }), /issue/);
});
