import test from "node:test";
import assert from "node:assert/strict";
import { GatewayClient } from "../../server/features/assistants/runtimes/openclaw/gateway-client.js";
import {
  GATEWAY_OWNER_NAME,
  claimGatewayOwnerName,
} from "../../server/features/assistants/runtimes/openclaw/gateway-owner-name.js";
import { gatewayFixture } from "../helpers/assistant-gateway-fixture.js";

const profiles = ["users.self", "users.setDisplayName"];
// A Gateway's profile methods over a plain function; `answers` may refuse a call.
function gateway({ displayName, answers = {}, offers = profiles } = {}) {
  const calls = [];
  const profile = { id: "gateway-owner", displayName };
  return {
    calls,
    profile,
    supports: (method) => offers.includes(method),
    request: async (method, params) => {
      calls.push({ method, params });
      const answer = answers[method]?.shift();
      if (answer) return answer(profile, params);
      if (method === "users.setDisplayName") profile.displayName = params.displayName;
      return { profile: { ...profile } };
    },
  };
}
const refuse = (code) => () => {
  throw Object.assign(Error("refused"), { code });
};

test("the Gateway owner's name is a fixed word, never one read from the host", () => {
  assert.equal(GATEWAY_OWNER_NAME, "Owner");
});

test("a profile the Gateway named after the host account gets AgentPier's name", async () => {
  for (const displayName of ["Host Account", null, undefined, "", "owner"]) {
    const g = gateway({ displayName });
    assert.equal(await claimGatewayOwnerName({ ...g, retryMs: 0 }), true);
    assert.deepEqual(g.calls, [
      { method: "users.self", params: {} },
      {
        method: "users.setDisplayName",
        params: { profileId: "gateway-owner", displayName: "Owner" },
      },
    ]);
    assert.equal(g.profile.displayName, "Owner");
  }
});

test("a profile that has AgentPier's name is not written again", async () => {
  const g = gateway({ displayName: "Owner" });
  assert.equal(await claimGatewayOwnerName({ ...g, retryMs: 0 }), false);
  assert.deepEqual(g.calls, [{ method: "users.self", params: {} }]);
});

test("a Gateway without profile methods has no name to claim", async () => {
  for (const offers of [[], ["users.self"], ["users.setDisplayName"]]) {
    const g = gateway({ displayName: "Host Account", offers });
    assert.equal(await claimGatewayOwnerName({ ...g, retryMs: 0 }), false);
    assert.deepEqual(g.calls, []);
  }
});

test("a failed claim is repeated a few times and then refuses the connection", async () => {
  const twice = gateway({
    displayName: "Host Account",
    answers: { "users.setDisplayName": [refuse("UNAVAILABLE"), refuse("TIMEOUT")] },
  });
  assert.equal(await claimGatewayOwnerName({ ...twice, retryMs: 0 }), true);
  assert.equal(twice.profile.displayName, "Owner");

  const never = gateway({
    displayName: "Host Account",
    answers: { "users.self": Array(5).fill(refuse("FORBIDDEN")) },
  });
  await assert.rejects(claimGatewayOwnerName({ ...never, retryMs: 0 }), {
    code: "OWNER_NAME",
  });
  assert.equal(never.calls.length, 3);

  // An answer that does not confirm the name counts as a failure, not as success.
  const kept = (profile) => ({ profile: { ...profile } });
  for (const answers of [
    { "users.setDisplayName": [kept, kept, kept] },
    { "users.self": [() => ({}), () => null, () => ({ profile: { id: "" } })] },
  ]) {
    const g = gateway({ displayName: "Host Account", answers });
    await assert.rejects(claimGatewayOwnerName({ ...g, retryMs: 0 }), {
      code: "OWNER_NAME",
    });
  }

  // A closed connection answers nothing more: no repeats on it.
  const closed = gateway({ answers: { "users.self": [refuse("CLOSED")] } });
  await assert.rejects(claimGatewayOwnerName({ ...closed, retryMs: 0 }), {
    code: "OWNER_NAME",
  });
  assert.equal(closed.calls.length, 1);
});

const features = { methods: [...profiles, "sessions.send"] };
const client = (fixture, options = {}) =>
  new GatewayClient({
    url: fixture.url,
    token: "fixture",
    certPath: fixture.certPath,
    ownerNameRetryMs: 0,
    ...options,
  });
const methods = (fixture) => fixture.calls.map((call) => call.method);

test("a connection is ready only once the owner profile has AgentPier's name", async (t) => {
  const owner = { displayName: "Host Account", delay: 150 };
  const fixture = await gatewayFixture({ features, owner });
  const c = client(fixture);
  t.after(async () => {
    c.close();
    await fixture.close();
  });
  const connecting = c.connect();
  // The Gateway said hello, the name is still the host's: no turn may leave yet.
  for (let n = 0; n < 400 && !methods(fixture).includes("users.self"); n++)
    await new Promise((resolve) => setTimeout(resolve, 5));
  assert.ok(methods(fixture).includes("users.self"), "the name is read at connect");
  assert.equal(c.ready, false);
  await assert.rejects(c.call("sessions.send", { key: "k", message: "m" }), {
    code: "UNAVAILABLE",
  });
  await connecting;
  assert.equal(c.ready, true);
  assert.equal(owner.displayName, "Owner");
  await c.call("sessions.send", { key: "k", message: "m" });
  assert.deepEqual(methods(fixture), [
    "connect",
    "users.self",
    "users.setDisplayName",
    "sessions.send",
  ]);

  // A reconnect reads the name and leaves it alone.
  c.close();
  await c.connect();
  assert.deepEqual(methods(fixture).slice(4), ["connect", "users.self"]);

  // A name that came back (state restored from before the fix) is replaced again.
  owner.displayName = "Host Account";
  c.close();
  await c.connect();
  assert.deepEqual(methods(fixture).slice(6), [
    "connect",
    "users.self",
    "users.setDisplayName",
  ]);
  assert.equal(owner.displayName, "Owner");
});

test("a connection whose owner name cannot be claimed never becomes ready", async (t) => {
  const refused = { code: "UNAVAILABLE", message: "profile store is busy" };
  const fixture = await gatewayFixture({
    features,
    owner: { displayName: "Host Account" },
    refusals: { "users.setDisplayName": [refused, refused, refused] },
  });
  const c = client(fixture);
  t.after(async () => {
    c.close();
    await fixture.close();
  });
  await assert.rejects(c.connect(), { code: "OWNER_NAME" });
  assert.equal(c.ready, false);
  await assert.rejects(c.call("sessions.send", { key: "k", message: "m" }));
  assert.equal(methods(fixture).includes("sessions.send"), false);
  // The Gateway answers again: the next connect, as a start or reconnect repeats it,
  // claims the name.
  await c.connect();
  assert.equal(c.ready, true);
  assert.equal(fixture.calls.at(-1).params.displayName, "Owner");

  // A Gateway that accepts the write but keeps the other name is refused as well.
  const keeping = await gatewayFixture({
    features,
    owner: { displayName: "Host Account", keeps: true },
  });
  const k = client(keeping);
  t.after(async () => {
    k.close();
    await keeping.close();
  });
  await assert.rejects(k.connect(), { code: "OWNER_NAME" });
  assert.equal(k.ready, false);
});

test("a Gateway that offers no profiles connects as before", async (t) => {
  const fixture = await gatewayFixture({ features: { methods: ["config.get"] } });
  const c = client(fixture);
  t.after(async () => {
    c.close();
    await fixture.close();
  });
  await c.connect();
  assert.deepEqual(methods(fixture), ["connect"]);
});
