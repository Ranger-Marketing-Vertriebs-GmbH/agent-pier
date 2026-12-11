import test from "node:test";
import assert from "node:assert/strict";
import { createECDH, randomBytes } from "node:crypto";
import { applicationFixture } from "../helpers/application.js";
import { issue, connect, selection } from "../helpers/session-mcp.js";

const timeout = 30000;
const errorOf = (result) => JSON.parse(result.content[0].text);

const subscription = (name) => {
  const key = createECDH("prime256v1");
  key.generateKeys();
  return {
    endpoint: `https://push.example.com/send/${name}`,
    keys: {
      p256dh: key.getPublicKey().toString("base64url"),
      auth: randomBytes(16).toString("base64url"),
    },
  };
};

// An app whose pushes are recorded instead of sent, and a running session whose
// agentpier_session grant reads the catalog only: notify needs no scope.
async function fixture(t, { tool = "codex" } = {}) {
  const f = await applicationFixture(t);
  const a = f.application;
  const sent = [];
  a.notifications.send = async (secret, payload) => {
    sent.push({ endpoint: secret.endpoint, payload });
  };
  const issued = await issue(f, {
    tool,
    choices: { ...selection(["catalog:read"]), accountIds: [`local-${tool}`] },
  });
  const client = await connect(t, f, issued);
  const device = (name, userId = null) =>
    a.notifications.subscribe(
      { deviceId: name, label: name, subscription: subscription(name) },
      { userId },
    );
  return { a, sent, issued, client, device };
}

for (const tool of ["codex", "claude"])
  test(
    `a ${tool} session is offered notify as a non-destructive tool`,
    { timeout },
    async (t) => {
      const { client } = await fixture(t, { tool });
      const { tools } = await client.listTools();
      const notify = tools.find((entry) => entry.name === "notify");
      assert.ok(notify, "notify is listed");
      assert.match(notify.description, /only when the user asked to be notified/);
      assert.deepEqual(notify.inputSchema.required, ["title"]);
      assert.equal(notify.inputSchema.properties.title.maxLength, 80);
      assert.equal(notify.inputSchema.properties.message.maxLength, 300);
      assert.equal(notify.annotations.readOnlyHint, false);
      assert.equal(notify.annotations.destructiveHint, false);
    },
  );

test(
  "notify reaches the owner's device, opens the chat and is rate limited",
  { timeout },
  async (t) => {
    const { sent, issued, client, device } = await fixture(t);
    await device("owner-phone");
    await device("user-phone", "user-1");
    const result = await client.callTool({
      name: "notify",
      arguments: { title: "Tests finished", message: "All 812 tests\u0007 passed." },
    });
    assert.equal(result.isError, undefined, JSON.stringify(result));
    assert.deepEqual(result.structuredContent, {
      status: "sent",
      devices: 1,
      note: "Sent to 1 device.",
    });
    assert.equal(sent.length, 1);
    assert.match(sent[0].endpoint, /owner-phone$/);
    const { payload } = sent[0];
    assert.equal(payload.kind, "session-message");
    assert.equal(payload.link, `/sessions/${issued.session.id}/chat`);
    // A new device starts with names: the session's name and the title, no message.
    assert.equal(payload.label, "Disposable MCP session");
    assert.equal(payload.title, "Tests finished");
    assert.equal(payload.preview, undefined);

    const again = await client.callTool({
      name: "notify",
      arguments: { title: "Second" },
    });
    assert.equal(again.isError, true);
    assert.equal(errorOf(again).code, "NOTIFY_RATE_LIMITED");
    assert.equal(errorOf(again).status, 429);
    assert.match(errorOf(again).error, /wait \d+ seconds/);
    assert.equal(sent.length, 1);
  },
);

test("notify tells the session when no device is registered", { timeout }, async (t) => {
  const { sent, client } = await fixture(t);
  const result = await client.callTool({
    name: "notify",
    arguments: { title: "Build done" },
  });
  assert.equal(result.structuredContent.status, "not-sent");
  assert.equal(result.structuredContent.reason, "no-device");
  assert.equal(sent.length, 0);
  const invalid = await client.callTool({
    name: "notify",
    arguments: { title: "x".repeat(81) },
  });
  assert.equal(invalid.isError, true);
});

test("a revoked session cannot notify", { timeout }, async (t) => {
  const { a, issued } = await fixture(t);
  const sessionId = issued.session.id;
  const grant = a.sessionMcp.check(issued.token).extra.grant;
  await a.sessionMcp.revoke(sessionId);
  await assert.rejects(
    a.mcpTools.call("notify", { title: "Done" }, grant, null, {
      sessionId,
      revalidateSession: () => {},
    }),
    { code: "NOTIFY_UNAVAILABLE", status: 403 },
  );
});
