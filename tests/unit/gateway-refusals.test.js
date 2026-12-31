import test from "node:test";
import assert from "node:assert/strict";
import { inspect } from "node:util";
import { GatewayClient } from "../../server/features/assistants/runtimes/openclaw/gateway-client.js";
import { gatewayFixture } from "../helpers/assistant-gateway-fixture.js";
import { onGatewayRefusal, refusalLine } from "../helpers/gateway-refusals.js";

// As OpenClaw 2026.12.18 answers a sessions.send whose handler threw a plain Error:
// no `retryable`, no details, and no class name the client keeps as `remoteError`.
const thrown = {
  code: "UNAVAILABLE",
  message:
    "Error: Session preparation changed; retry. <- /Users/someone/secret/db.sqlite",
};

test("a refusal's reason reaches a test's log, never the error", async (t) => {
  const fixture = await gatewayFixture({
    refusals: {
      "sessions.send": [thrown, thrown],
      "browser.request": [{ code: "UNAVAILABLE", message: "busy", retryable: true }],
    },
  });
  t.after(() => fixture.close());
  const client = new GatewayClient({
    url: fixture.url,
    certPath: fixture.certPath,
    token: "fixture",
  });
  t.after(() => client.close());
  await client.connect();
  const lines = [];
  const stop = onGatewayRefusal((line) => lines.push(line));
  t.after(stop);
  await assert.rejects(client.call("sessions.send", { key: "k" }), (error) => {
    assert.equal(error.code, "UNAVAILABLE");
    assert.equal(error.remoteError, undefined);
    assert.doesNotMatch(inspect(error, { showHidden: true }), /preparation|secret/);
    return true;
  });
  assert.deepEqual(lines, [
    "Gateway refused sessions.send (UNAVAILABLE): Error: Session preparation changed; retry. <- <path>",
  ]);
  // A retryable refusal explains itself through its fields.
  await assert.rejects(client.call("browser.request", {}), { retryable: true });
  assert.equal(lines.length, 1);
  stop();
  await assert.rejects(client.call("sessions.send", { key: "k" }));
  assert.equal(lines.length, 1);
});

test("a refusal's line carries no path, id or token and stays short", () => {
  const line = (message) => refusalLine({ method: "m", code: "UNAVAILABLE", message });
  const id = "0f0e0d0c-1111-2222-3333-444455556666";
  assert.equal(
    line(`agent:ap-${id}:main at "/private/var/x y" failed\nfile:///tmp/a.js:3`),
    'Gateway refused m (UNAVAILABLE): agent:<id>:main at "<path>" failed <path>',
  );
  assert.equal(line("token=abcdefghijklmnopqrstuvwxyz"), line("token=" + "z".repeat(40)));
  assert.ok(line("long words ".repeat(100)).length < 360);
  assert.equal(line(undefined), "Gateway refused m (UNAVAILABLE): no reason given");
});
