// The service door on the GitHub broker's real loopback listener: `/svc/…` goes to the
// door set by useServiceDoor, `/model/…` to the model door, everything else to the MCP
// door. A stub stands in for the vault forwarder; data dir and home are temp folders.
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { AccessTokens } from "../../server/features/github-broker/access-tokens.js";
import { BrokerRoutes } from "../../server/features/github-broker/broker-routes.js";
import { GithubBroker } from "../../server/features/github-broker/github-broker.js";
import { createModelDoor } from "../../server/features/github-broker/model-door.js";
import { createServiceDoor } from "../../server/features/github-broker/service-door.js";
import { send, startStubForwarder, until } from "../helpers/stub-model-forwarder.js";

const MODEL_REF = "11111111-2222-4333-8444-555555555555";
const SERVICE_REF = "22222222-2222-4333-8444-555555555555";
const HOLDER = "model:gateway";
const MODEL_PATH = "/model/c-or1/main/api/v1/chat/completions";
const SERVICE_PATH = "/svc/brave/res/v1/web/search?q=a";

async function setup(t, { forwarder } = {}) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "ap-svcdoor-"));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const home = fs.mkdtempSync("/tmp/apsd-");
  t.after(() => fs.rmSync(home, { recursive: true, force: true }));
  const stub = forwarder ?? (await startStubForwarder(t));
  const log = { warn() {}, info() {}, error() {} };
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
  });
  t.after(() => broker.close());
  await broker.start();
  const resolve = (token) => accessTokens.resolve(token);
  const modelRoutes = {
    resolve,
    target: (name, slot) =>
      name === "c-or1" && slot === "main"
        ? { ref: MODEL_REF, basePaths: ["/api/v1"] }
        : null,
  };
  const serviceRoutes = {
    resolve,
    target: (name) =>
      name === "brave" ? { ref: SERVICE_REF, origin: "https://x.test" } : null,
  };
  const get = (options) => send(broker.port, options);
  return { broker, stub, modelRoutes, serviceRoutes, get };
}

test("the broker sends /svc/ to the service door, /model/ to the model door, the rest to the MCP door", async (t) => {
  const s = await setup(t);
  // Without a service door the listener answers the service door's 404 body.
  const none = await s.get({ path: SERVICE_PATH });
  assert.equal(none.status, 404);
  assert.equal(none.headers["content-type"], "application/json");
  assert.deepEqual(JSON.parse(none.body), {
    ok: false,
    error_code: 404,
    description: "Unknown service route.",
    type: "error",
    error: { type: "not_found_error", message: "Unknown service route." },
  });
  s.broker.useModelDoor(
    createModelDoor({
      routes: s.modelRoutes,
      forwarderSocket: s.stub.socket,
      log: console,
    }),
  );
  s.broker.useServiceDoor(
    createServiceDoor({
      routes: s.serviceRoutes,
      forwarderSocket: s.stub.socket,
      log: console,
    }),
  );
  const token = s.broker.issueToken(HOLDER, { models: ["c-or1"], services: ["brave"] });
  const service = await s.get({
    path: SERVICE_PATH,
    headers: { "x-subscription-token": token },
  });
  assert.equal(service.status, 200);
  assert.equal(s.stub.requests.length, 1);
  assert.equal(s.stub.requests[0].url, "/res/v1/web/search?q=a");
  assert.equal(s.stub.requests[0].headers["agentpier-vault-token"], SERVICE_REF);
  assert.equal(s.stub.requests[0].headers["x-subscription-token"], undefined);

  const model = await s.get({
    path: MODEL_PATH,
    headers: { authorization: `Bearer ${token}` },
  });
  assert.equal(model.status, 200);
  assert.equal(s.stub.requests[1].url, "/api/v1/chat/completions");
  assert.equal(s.stub.requests[1].headers["agentpier-vault-token"], MODEL_REF);

  // The MCP door keeps its own paths and texts.
  const mcp = await s.get({
    path: "/api/v3/user",
    headers: { authorization: `Bearer ${token}` },
  });
  assert.equal(mcp.status, 401);
  assert.match(mcp.headers["content-type"], /^text\/plain/);
  // A path that merely contains /svc/ is not the service door's.
  assert.equal(
    (await s.get({ path: "/api/v3/svc/brave/res/v1/web/search" })).status,
    401,
  );
  // The model door does not take a /svc/ request, nor the service door a /model/ one.
  const wrong = await s.get({
    path: "/svc/brave/api/v1/chat/completions",
    headers: { authorization: `Bearer ${token}` },
  });
  assert.equal(wrong.status, 401);
  assert.equal(JSON.parse(wrong.body).ok, false);
  assert.equal(s.stub.requests.length, 2);
});

test("open service requests take no model door place", async (t) => {
  const forwarder = await startStubForwarder(t, { hold: true });
  const s = await setup(t, { forwarder });
  s.broker.useModelDoor(
    createModelDoor({
      routes: s.modelRoutes,
      forwarderSocket: forwarder.socket,
      log: console,
      limits: { maxPerHolder: 1, maxRequests: 1 },
    }),
  );
  s.broker.useServiceDoor(
    createServiceDoor({
      routes: s.serviceRoutes,
      forwarderSocket: forwarder.socket,
      log: console,
    }),
  );
  const token = s.broker.issueToken(HOLDER, { models: ["c-or1"], services: ["brave"] });
  const open = [1, 2, 3].map(() =>
    s.get({ path: SERVICE_PATH, headers: { "x-subscription-token": token } }),
  );
  await until(() => forwarder.held.length === 3);
  const model = s.get({
    path: MODEL_PATH,
    headers: { authorization: `Bearer ${token}` },
  });
  await until(() => forwarder.held.length === 4);
  forwarder.release();
  assert.equal((await model).status, 200);
  for (const answer of await Promise.all(open)) assert.equal(answer.status, 200);
});
