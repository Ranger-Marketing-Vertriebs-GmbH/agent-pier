import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import fs from "node:fs/promises";
import path from "node:path";
import test from "node:test";
import { applicationFixture } from "../helpers/application.js";
import { connect, issue, selection } from "../helpers/session-mcp.js";
import { patchProgress } from "../../server/features/cli-profiles/skills/agentpier-composer/scripts/order-progress.mjs";

const brief = { requestId: "import", title: "Import jobs", brief: "Plan import jobs." };
const attach = (client, input = brief) =>
  client.callTool({ name: "autopilot_attach", arguments: input });

test("a session attaches once, follows owner policy across restart and survives removal", async (t) => {
  const f = await applicationFixture(t);
  // Allowing implementation asks the pipeline accounts' sign-in; no real CLI answers here.
  t.mock.method(f.application.accountAuthStatus, "get", async () => ({
    state: "authenticated",
  }));
  execFileSync("git", ["init", "-q", "-b", "topic", f.project]);
  const { session, token, ...issued } = await issue(f, { choices: true });
  const client = await connect(t, f, issued);
  const names = (await client.listTools()).tools.map(({ name }) => name);
  assert.ok(names.includes("autopilot_attach") && names.includes("autopilot_policy"));
  assert.equal(
    (await client.callTool({ name: "autopilot_policy", arguments: {} })).isError,
    true,
  );
  assert.equal((await f.application.autopilot.orders.list()).orders.length, 0);
  const [one, two] = await Promise.all([attach(client), attach(client)]);
  assert.equal(one.isError, undefined, one.content[0].text);
  assert.deepEqual(one.structuredContent, two.structuredContent);
  const { orderId, filename, link } = one.structuredContent;
  const { orders } = await f.application.autopilot.orders.list();
  assert.deepEqual(
    orders.map((o) => o.id),
    [orderId],
  );
  assert.equal(link, "/control-room/" + orderId);
  assert.equal(orders[0].session.id, session.id);
  assert.equal(orders[0].attachedSession, true);
  assert.equal(orders[0].worktree, f.project);
  assert.equal((await attach(client, { ...brief, requestId: "other" })).isError, true);
  for (const fields of [
    { allowMerge: true },
    { sessionId: "foreign" },
    { brief: "another brief" },
  ])
    assert.equal((await attach(client, { ...brief, ...fields })).isError, true);

  const policy = async () =>
    (await client.callTool({ name: "autopilot_policy", arguments: {} }))
      .structuredContent;
  assert.deepEqual(await policy(), {
    orderId,
    implementationAuthorized: false,
    allowMerge: false,
    manualPaused: false,
  });
  const grant = () => f.application.sessionMcp.check(token).extra.grant;
  assert.ok(grant().accountIds.includes("local-codex"));
  const canStart = () =>
    f.application.autopilot.assertStart(session.id, orders[0].projectId);
  assert.throws(canStart, { status: 403 });
  await f.application.autopilot.orders.policy(orderId, {
    implementationAuthorized: true,
  });
  canStart();
  await f.application.autopilot.orders.pause(orderId);
  assert.throws(canStart, { status: 403 });
  await f.restart();
  assert.equal((await attach(client)).structuredContent.orderId, orderId);
  assert.equal((await policy()).manualPaused, true);
  f.application.tools = () => [{ id: "codex", installed: true }];
  let notification;
  f.application.chatDelivery.send = async (id, body) => {
    notification = { id, body };
    return { status: "accepted" };
  };
  await f.application.autopilot.orders.resume(orderId, {});
  assert.equal(notification.id, session.id);
  assert.ok(notification.body.text.includes(filename));
  canStart();
  const note = path.join(f.project, "untracked.txt");
  await fs.writeFile(note, "keep");
  patchProgress(path.join(f.project, ".git"), filename, { status: "completed" });
  await f.application.autopilot.orders.remove(orderId);
  assert.equal((await f.application.sessions.get(session.id)).status, "running");
  assert.equal(await fs.readFile(note, "utf8"), "keep");
  assert.equal(
    execFileSync("git", ["-C", f.project, "branch", "--show-current"], {
      encoding: "utf8",
    }).trim(),
    "topic",
  );
  assert.equal(grant().id, "session-" + session.id);
  assert.equal(grant().allResources, true);
  assert.equal((await attach(client)).isError, true);
  assert.equal(
    (await attach(client, { ...brief, requestId: "next" })).isError,
    undefined,
  );
});

test("attachment uses the authorized Git project and preserves scoped session tools", async (t) => {
  const f = await applicationFixture(t);
  const choices = selection(["runs:start", "runs:read"]);
  const issued = await issue(f, { choices });
  const client = await connect(t, f, issued);
  assert.equal((await attach(client)).isError, true);
  execFileSync("git", ["init", "-q", f.project]);
  const limited = await issue(f, { choices });
  const scoped = await connect(t, f, limited);
  assert.equal((await attach(scoped)).isError, undefined);
  const names = (await scoped.listTools()).tools.map(({ name }) => name);
  for (const tool of ["artifact_publish", "preview_open", "profile_save"])
    assert.ok(!names.includes(tool), tool);
  const readonly = await issue(f);
  assert.ok(
    !(await (await connect(t, f, readonly)).listTools()).tools.some(
      ({ name }) => name === "autopilot_attach",
    ),
  );
  const grant = f.application.sessionMcp.check(limited.token).extra.grant;
  const service = f.application.mcpTools;
  assert.ok(!service.list(grant).some(([name]) => name === "autopilot_attach"));
  await assert.rejects(service.call("autopilot_attach", brief, grant), { status: 403 });
});
