// ServiceAccess: the service door's values for a holder and its `services` grants, beside
// ModelAccess's `models` on the same holder. Real AccessTokens in a temporary directory;
// the broker and the key vault are stand-ins.
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { AccessTokens } from "../../server/features/github-broker/access-tokens.js";
import {
  BRAVE_SERVICE,
  DEEPGRAM_SERVICE,
  ServiceAccess,
  serviceDoor,
  telegramService,
} from "../../server/features/assistants/service-access.js";
import {
  GATEWAY_HOLDER,
  ModelAccess,
  agentHolder,
  craftHolder,
  sessionHolder,
} from "../../server/features/providers/model-access.js";

const REF = "11111111-2222-4333-8444-555555555555";
const BOT = "7000000001";

function setup({ port = 41234 } = {}) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "service-access-"));
  const file = path.join(dir, "access-tokens.json");
  const accessTokens = new AccessTokens({ file, log: { warn() {} } });
  const serviceDoors = [];
  const broker = {
    port,
    issueToken: (holder, grants) => accessTokens.issue(holder, grants),
    useServiceDoor: (handler) => serviceDoors.push(handler),
    useModelDoor() {},
  };
  const targets = [];
  const keys = {
    vaultMode: true,
    refs: () => ({ main: REF }),
    target: (name) => {
      targets.push(name);
      return "missing";
    },
  };
  const options = {
    broker,
    keys,
    accessTokens,
    forwarderSocket: path.join(dir, "forwarder.sock"),
    log: { warn() {} },
  };
  const models = new ModelAccess(options);
  const services = new ServiceAccess(options);
  return { models, services, accessTokens, broker, serviceDoors, targets, file, dir };
}

const grantsOf = (accessTokens, holder) =>
  accessTokens.resolve(accessTokens.token(holder))?.grants;

test("the names and the constructor's service door", (t) => {
  const { serviceDoors, dir } = setup();
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  assert.equal(telegramService(BOT), "t-7000000001");
  assert.equal(DEEPGRAM_SERVICE, "deepgram");
  assert.equal(BRAVE_SERVICE, "brave");
  assert.equal(serviceDoors.length, 1);
  assert.equal(typeof serviceDoors[0], "function");
});

test("ModelAccess keeps a holder's services and ServiceAccess its models", (t) => {
  const { models, services, accessTokens, dir } = setup();
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const token = models.grantExactly("model:gateway", ["c-one"]);
  services.grantGroup("model:gateway", "bot", ["t-7000000001", "deepgram"]);
  assert.equal(models.grantExactly("model:gateway", ["c-two"]), token);
  assert.deepEqual(accessTokens.resolve(token).grants, {
    models: ["c-two"],
    services: ["deepgram", "t-7000000001"],
  });
  assert.equal(models.allow("model:gateway", "a-own"), token);
  services.grantGroup("model:gateway", "search", ["brave"]);
  assert.deepEqual(accessTokens.resolve(token).grants, {
    models: ["a-own", "c-two"],
    services: ["brave", "deepgram", "t-7000000001"],
  });
});

test("equal grants write nothing: access.json keeps its bytes and the token", (t) => {
  const { models, services, accessTokens, file, dir } = setup();
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const holder = agentHolder("a1");
  const token = models.grantExactly(holder, ["c-one"]);
  services.grantGroup(holder, "bot", ["deepgram", "t-7000000001"]);
  const before = fs.readFileSync(file, "utf8");
  const stat = fs.statSync(file);
  assert.equal(models.grantExactly(holder, ["c-one"]), token);
  assert.equal(models.allow(holder, "c-one"), token);
  services.grantGroup(holder, "bot", ["t-7000000001", "deepgram", "deepgram"]);
  services.grantGroup(holder, "search", []);
  assert.equal(services.door(holder).token, token);
  const door = services.door(holder);
  services.grantCompiled(holder, {
    bot: `${BOT}:${token}`,
    stt: door.url("deepgram"),
  });
  assert.equal(fs.readFileSync(file, "utf8"), before);
  assert.equal(fs.statSync(file).ino, stat.ino);
  assert.equal(accessTokens.token(holder), token);
});

test("a holder without services keeps { models } only", (t) => {
  const { models, services, accessTokens, file, dir } = setup();
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  models.grantExactly("model:agent:a1", ["c-one"]);
  const before = fs.readFileSync(file, "utf8");
  services.grantGroup("model:agent:a1", "bot", []);
  services.grantGroup("model:agent:a1", "search", []);
  services.grantCompiled("model:agent:a1", {});
  assert.equal(fs.readFileSync(file, "utf8"), before);
  assert.deepEqual(grantsOf(accessTokens, "model:agent:a1"), { models: ["c-one"] });
});

test("grantGroup replaces only its group", (t) => {
  const { services, accessTokens, dir } = setup();
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const holder = agentHolder("a1");
  services.door(holder);
  services.grantGroup(holder, "bot", ["t-7000000001", "deepgram"]);
  services.grantGroup(holder, "search", ["brave"]);
  assert.deepEqual(grantsOf(accessTokens, holder).services, [
    "brave",
    "deepgram",
    "t-7000000001",
  ]);
  services.grantGroup(holder, "search", []);
  assert.deepEqual(grantsOf(accessTokens, holder).services, ["deepgram", "t-7000000001"]);
  services.grantGroup(holder, "search", ["brave"]);
  services.grantGroup(holder, "bot", ["t-7000000002"]);
  assert.deepEqual(grantsOf(accessTokens, holder).services, ["brave", "t-7000000002"]);
  services.grantGroup(holder, "bot", []);
  services.grantGroup(holder, "search", []);
  assert.deepEqual(grantsOf(accessTokens, holder), { models: [] });
  assert.throws(() => services.grantGroup(holder, "bot", ["brave"]));
  assert.throws(() => services.grantGroup(holder, "search", ["deepgram"]));
  assert.throws(() => services.grantGroup(holder, "other", []));
});

test("grantCompiled grants exactly the door values a configuration holds", (t) => {
  const { models, services, accessTokens, dir } = setup();
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  models.grantExactly(GATEWAY_HOLDER, ["c-one"]);
  const door = services.door(GATEWAY_HOLDER);
  services.grantCompiled(GATEWAY_HOLDER, {
    a: [`${BOT}:${door.token}`],
    b: { baseUrl: door.url("deepgram") + "/v1" },
    c: [{ deep: [["7000000009:another-word-string-here", 7, null, true]] }],
    d: "https://api.search.brave.com/res/v1",
    e: door.url("telegram"),
  });
  assert.deepEqual(grantsOf(accessTokens, GATEWAY_HOLDER), {
    models: ["c-one"],
    services: ["deepgram", "t-7000000001"],
  });
  services.grantCompiled(GATEWAY_HOLDER, {
    search: { brave: { baseUrl: door.url("brave") } },
  });
  assert.deepEqual(grantsOf(accessTokens, GATEWAY_HOLDER), {
    models: ["c-one"],
    services: ["brave"],
  });
  services.grantCompiled(GATEWAY_HOLDER, {});
  assert.deepEqual(grantsOf(accessTokens, GATEWAY_HOLDER), { models: ["c-one"] });
});

test("grantCompiled matches a door URL only whole or before a slash", (t) => {
  const { services, accessTokens, dir } = setup();
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const door = services.door(GATEWAY_HOLDER);
  // Look-alikes that merely start with a door URL grant nothing.
  services.grantCompiled(GATEWAY_HOLDER, {
    a: `${door.url("deepgram")}X`,
    b: `${door.url("brave")}-other/v1`,
    c: `${door.url("deepgram")}?x=1`,
  });
  assert.deepEqual(grantsOf(accessTokens, GATEWAY_HOLDER), { models: [] });
  services.grantCompiled(GATEWAY_HOLDER, {
    a: door.url("deepgram"),
    b: `${door.url("brave")}/res/v1`,
  });
  assert.deepEqual(grantsOf(accessTokens, GATEWAY_HOLDER).services, [
    "brave",
    "deepgram",
  ]);
});

test("serviceDoor answers null for a missing access and a door that throws", (t) => {
  const { services, dir } = setup();
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  assert.equal(serviceDoor(null, GATEWAY_HOLDER), null);
  assert.equal(serviceDoor(undefined, GATEWAY_HOLDER), null);
  const throwing = {
    door() {
      throw Object.assign(new Error("not written"), { code: "EACCES" });
    },
  };
  assert.equal(serviceDoor(throwing, GATEWAY_HOLDER), null);
  const door = serviceDoor(services, GATEWAY_HOLDER);
  assert.equal(door.url("brave"), "http://127.0.0.1:41234/svc/brave");
});

test("grantCompiled leaves a holder without a token alone", (t) => {
  const { services, accessTokens, file, dir } = setup();
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  services.grantCompiled(GATEWAY_HOLDER, { a: "http://127.0.0.1:41234/svc/deepgram" });
  services.grantGroup(agentHolder("a1"), "bot", ["deepgram"]);
  assert.equal(accessTokens.token(GATEWAY_HOLDER), null);
  assert.equal(accessTokens.token(agentHolder("a1")), null);
  assert.equal(fs.existsSync(file), false);
});

test("door() is null while the broker does not listen and changes no grant when it does", (t) => {
  const idle = setup({ port: null });
  t.after(() => fs.rmSync(idle.dir, { recursive: true, force: true }));
  assert.equal(idle.services.available, false);
  assert.equal(idle.services.door(GATEWAY_HOLDER), null);
  assert.equal(idle.accessTokens.token(GATEWAY_HOLDER), null);

  const { models, services, accessTokens, file, dir } = setup();
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  assert.equal(services.available, true);
  const fresh = services.door(agentHolder("a1"));
  assert.deepEqual(grantsOf(accessTokens, agentHolder("a1")), { models: [] });
  assert.equal(fresh.token, accessTokens.token(agentHolder("a1")));
  assert.equal(fresh.url("deepgram"), "http://127.0.0.1:41234/svc/deepgram");
  assert.equal(fresh.url("telegram"), "http://127.0.0.1:41234/svc/telegram");
  assert.equal(fresh.url("brave"), "http://127.0.0.1:41234/svc/brave");

  const token = models.grantExactly(GATEWAY_HOLDER, ["c-one"]);
  services.grantGroup(GATEWAY_HOLDER, "search", ["brave"]);
  const before = fs.readFileSync(file, "utf8");
  assert.equal(services.door(GATEWAY_HOLDER).token, token);
  assert.equal(fs.readFileSync(file, "utf8"), before);
  assert.deepEqual(grantsOf(accessTokens, GATEWAY_HOLDER), {
    models: ["c-one"],
    services: ["brave"],
  });
});

test("a session's launchDoor and a Craft holder never carry services", (t) => {
  const { models, services, accessTokens, file, dir } = setup();
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const account = { id: "acc1", kind: "managed", internal: { connectionId: "or1" } };
  const launch = models.launchDoor(account, sessionHolder("s1"));
  assert.deepEqual(accessTokens.resolve(launch.token).grants, { models: ["c-or1"] });
  models.grantExactly(craftHolder("k1"), ["c-or1"]);
  const before = fs.readFileSync(file, "utf8");
  for (const holder of [sessionHolder("s1"), craftHolder("k1")]) {
    assert.throws(() => services.grantGroup(holder, "bot", ["deepgram"]));
    assert.throws(() => services.grantCompiled(holder, { a: "x" }));
    assert.throws(() => services.door(holder));
  }
  assert.equal(fs.readFileSync(file, "utf8"), before);
  assert.deepEqual(grantsOf(accessTokens, craftHolder("k1")), { models: ["c-or1"] });
});

test("the door's routes resolve tokens and ask the key vault for targets", async (t) => {
  const { services, serviceDoors, targets, dir } = setup();
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const holder = agentHolder("a1");
  const { token } = services.door(holder);
  services.grantGroup(holder, "search", ["brave"]);
  // Requests the door answers before any forward: no forwarder is needed.
  const ask = (url, headers) =>
    new Promise((resolve) => {
      const res = {
        headersSent: false,
        on() {},
        once() {},
        writeHead(status) {
          this.status = status;
        },
        end() {
          resolve(this.status);
        },
      };
      serviceDoors[0]({ method: "GET", url, headers, on() {} }, res);
    });
  // Without a token the door asks the key vault nothing.
  assert.equal(await ask("/svc/brave/res/v1/web/search?q=x", {}), 401);
  assert.equal(
    await ask("/svc/deepgram/v1/listen", { authorization: `Token ${token}` }),
    403,
  );
  assert.deepEqual(targets, []);
  // With the holder's token and grant it asks for the record (the stand-in has none).
  const headers = { "x-subscription-token": token };
  assert.equal(await ask("/svc/brave/res/v1/web/search?q=x", headers), 502);
  assert.deepEqual(targets, ["brave"]);
});
