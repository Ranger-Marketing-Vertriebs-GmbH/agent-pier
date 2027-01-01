import test from "node:test";
import assert from "node:assert/strict";
import { liveGate } from "../../server/application/live-wiring.js";
import { liveTopics, readTopicValue, topicInfo } from "../../web/lib/live/live-topics.js";
import { liveEnvironment } from "../../web/lib/live/live-environment.js";
import { userRoutes } from "../../server/http/route-access.js";
import { ME_TOPICS } from "../../server/features/users/live-me-topics.js";
import {
  REBUILD_ID,
  craftRebuildTopic,
  craftRebuildsTopic,
} from "../../server/features/craft/live-topics.js";
import {
  ticketConnectionsChanged,
  ticketConnectionsTopic,
  ticketsProjectChanged,
  ticketsProjectTopic,
} from "../../server/features/tickets/live-topics.js";

test("topicInfo resolves registered topics and their REST path", () => {
  const requests = topicInfo("session.requests:abc");
  assert.equal(requests.path("abc"), "/sessions/abc/requests");
  assert.deepEqual(
    { ...requests, path: undefined },
    {
      name: "session.requests",
      param: "abc",
      mode: "state",
      path: undefined,
      interval: 1500,
      sampled: true,
      sections: null,
    },
  );
  assert.equal(topicInfo("x"), null);
  assert.equal(topicInfo("state").mode, "rows");
  assert.equal(topicInfo("state").path(), "/state");
  assert.equal(topicInfo("state").interval, 3000);
  assert.equal(topicInfo("state").sampled, false);
  assert.equal(topicInfo("inbox").path(), "/inbox");
  assert.equal(topicInfo("inbox").interval, 5000);
  assert.equal(topicInfo("session.models:s1").path("s1"), "/sessions/s1/models");
  assert.equal(topicInfo("session.models:s1").sampled, true);
  assert.equal(topicInfo("session.models:s1").interval, 3000);
  assert.equal(topicInfo("pipeline.run:r1").path("r1"), "/pipeline-runs/r1");
  assert.equal(topicInfo("pipeline.run:r1").interval, 5000);
  assert.equal(topicInfo("pipeline.run:r1").mode, "state");
  assert.equal(topicInfo("pipeline.run:r1").sampled, false);
  assert.equal(topicInfo("pipeline.queue:p1").path("p1"), "/pipeline-queue/p1");
  assert.equal(topicInfo("pipeline.queue:p1").interval, 3000);
  assert.equal(topicInfo("pipeline.queue:p1").sampled, false);
  assert.equal(topicInfo("pipeline.schedules:p1").path("p1"), "/pipeline-schedules/p1");
  assert.equal(topicInfo("pipeline.schedules:p1").mode, "state");
  assert.equal(topicInfo("pipeline.schedules"), null);
  assert.equal(
    topicInfo("tickets.queue:m 1").path("m 1"),
    "/tickets/projects/m%201/queue",
  );
  assert.equal(topicInfo("tickets.queue:m1").mode, "state");
  assert.equal(topicInfo("tickets.queue"), null);
  assert.equal(
    topicInfo("tickets.rules:m 1").path("m 1"),
    "/tickets/projects/m%201/rules",
  );
  assert.equal(topicInfo("tickets.rules:m1").mode, "state");
  assert.equal(topicInfo("tickets.rules"), null);
  assert.equal(topicInfo("pipeline.run"), null);
});

test("the run counts and lists name their REST routes; the signal has none", () => {
  assert.equal(topicInfo("pipeline.counts").path(), "/pipeline-run-counts");
  assert.equal(
    topicInfo("pipeline.counts:p 1").path("p 1"),
    "/pipeline-run-counts?projectId=p+1",
  );
  assert.equal(topicInfo("pipeline.counts:p1").interval, 30000);
  assert.equal(topicInfo("pipeline.counts:"), null);
  const list = topicInfo("pipeline.runs:p1:failed");
  assert.equal(list.mode, "state");
  assert.equal(list.interval, 5000);
  assert.equal(
    list.path("p1:failed"),
    "/pipeline-runs?view=list&page=1&projectId=p1&status=failed",
  );
  assert.equal(list.path("*:*"), "/pipeline-runs?view=list&page=1");
  assert.equal(list.path("*:running"), "/pipeline-runs?view=list&page=1&status=running");
  assert.equal(list.path("p1:*"), "/pipeline-runs?view=list&page=1&projectId=p1");
  assert.equal(topicInfo("pipeline.runs"), null);
  for (const id of ["pipeline.runs.changed", "pipeline.runs.changed:p1"]) {
    const signal = topicInfo(id);
    assert.equal(signal.mode, "signal");
    assert.equal(signal.path, null);
    assert.equal(signal.sampled, false);
  }
  assert.equal(topicInfo("pipeline.runs.changed:p1").param, "p1");
});

test("topicInfo refuses a missing or unexpected parameter", () => {
  assert.equal(topicInfo("session.models"), null);
  assert.equal(topicInfo("session.models:"), null);
  assert.equal(topicInfo("state:x"), null);
  assert.equal(topicInfo(""), null);
  assert.equal(topicInfo(null), null);
  assert.equal(topicInfo("toString"), null);
  assert.equal(topicInfo("session.requests:a/b").path("a/b"), "/sessions/a%2Fb/requests");
  assert.equal(topicInfo("session.requests:a:b").param, "a:b");
  assert.ok(Object.isFrozen(liveTopics));
});

test("the browser environment points at /api/live on the page's host", (t) => {
  const before = Object.getOwnPropertyDescriptor(globalThis, "location");
  t.after(() =>
    before
      ? Object.defineProperty(globalThis, "location", before)
      : delete globalThis.location,
  );
  for (const [protocol, scheme] of [
    ["https:", "wss:"],
    ["http:", "ws:"],
  ]) {
    Object.defineProperty(globalThis, "location", {
      value: { protocol, host: "pier.local:4380" },
      configurable: true,
    });
    const env = liveEnvironment();
    assert.equal(env.url, `${scheme}//pier.local:4380/api/live`);
    assert.equal(typeof env.setTimeout, "function");
    assert.ok(env.random() >= 0 && env.random() < 1);
  }
});

test("the menu-hint topics name their REST routes; the CLI-facing two are sampled", () => {
  const summary = topicInfo("settings.summary");
  assert.equal(summary.path(), "/settings/summary");
  assert.equal(summary.mode, "state");
  assert.equal(summary.sampled, false);
  const problems = topicInfo("connections.problems");
  assert.equal(problems.path(), "/connections/problems");
  assert.equal(problems.sampled, true);
  const updates = topicInfo("runtime.updates");
  assert.equal(updates.path(), "/assistant-runtime/updates");
  assert.equal(updates.sampled, true);
  // The start page's former poll of these sources.
  for (const info of [summary, problems, updates]) assert.equal(info.interval, 30000);
  assert.equal(topicInfo("settings.summary:x"), null);
  // The runtime list (ADR 0007), sampled while an install or update runs.
  const runtimes = topicInfo("runtimes");
  assert.equal(runtimes.path(), "/assistant-runtimes");
  assert.equal(runtimes.mode, "state");
  assert.equal(runtimes.sampled, true);
  assert.equal(topicInfo("runtimes:x"), null);
});

test("the operations and artifact topics name their routes at their former polls", () => {
  const job = topicInfo("job.operation:a-1");
  assert.equal(job.path(job.param), "/operations/jobs/a-1");
  assert.deepEqual([job.mode, job.interval, job.sampled], ["state", 1500, true]);
  assert.equal(topicInfo("job.operation"), null);
  const plan = topicInfo("operations.release-sessions:2.1.0-beta.1");
  assert.equal(
    plan.path(plan.param),
    "/operations/releases/cleanup/2.1.0-beta.1/sessions",
  );
  assert.deepEqual([plan.mode, plan.interval, plan.sampled], ["state", 3000, true]);
  const usage = topicInfo("artifacts.usage");
  assert.equal(usage.path(), "/artifacts/usage");
  assert.deepEqual([usage.mode, usage.interval, usage.sampled], ["state", 5000, false]);
  const changed = topicInfo("artifacts.changed");
  assert.deepEqual(
    [changed.mode, changed.path, changed.interval],
    ["signal", null, 5000],
  );
  assert.equal(topicInfo("artifacts.changed:x"), null);
  const previews = topicInfo("previews");
  assert.equal(previews.path(), "/previews");
  assert.deepEqual([previews.mode, previews.interval], ["state", 5000]);
  assert.equal(topicInfo("previews:x"), null);
  // Android devices: both topics carry their route's answer and are never sampled.
  const devices = topicInfo("devices");
  assert.equal(devices.path(), "/devices");
  assert.deepEqual(
    [devices.mode, devices.interval, devices.sampled],
    ["state", 5000, false],
  );
  const installation = topicInfo("devices.installation");
  assert.equal(installation.path(), "/devices/installation");
  assert.deepEqual(
    [installation.mode, installation.interval, installation.sampled],
    ["state", 5000, false],
  );
  assert.equal(topicInfo("devices:x"), null);
  // Session browsers: the owner's list carries its route's answer, never sampled.
  const browsers = topicInfo("browsers");
  assert.equal(browsers.path(), "/browsers");
  assert.deepEqual(
    [browsers.mode, browsers.interval, browsers.sampled],
    ["state", 5000, false],
  );
  assert.equal(topicInfo("browsers:x"), null);
  assert.equal(topicInfo("devices.installation:x"), null);
  // Every agent's device grant, for the Devices page.
  const grants = topicInfo("devices.agent-grants");
  assert.equal(grants.path(), "/devices/agent-grants");
  assert.deepEqual(
    [grants.mode, grants.interval, grants.sampled],
    ["state", 5000, false],
  );
  assert.equal(topicInfo("devices.agent-grants:x"), null);
  // The paired device bridges and the open pairing codes.
  const bridges = topicInfo("devices.bridges");
  assert.equal(bridges.path(), "/devices/bridges");
  assert.deepEqual(
    [bridges.mode, bridges.interval, bridges.sampled],
    ["state", 5000, false],
  );
  assert.equal(topicInfo("devices.bridges:x"), null);
  const vault = topicInfo("ssh.vault");
  assert.equal(vault.path(), "/ssh-vault");
  assert.deepEqual([vault.mode, vault.sampled], ["state", false]);
  assert.equal(topicInfo("ssh.vault:x"), null);
  const views = topicInfo("views");
  assert.equal(views.path(), "/views");
  assert.deepEqual([views.mode, views.interval], ["state", 30000]);
  assert.equal(topicInfo("views:x"), null);
  const mods = topicInfo("mods");
  assert.equal(mods.path(), "/mods");
  assert.deepEqual([mods.mode, mods.interval], ["state", 30000]);
  assert.equal(topicInfo("mods:x"), null);
  const projects = topicInfo("projects.changed");
  assert.deepEqual(
    [projects.mode, projects.path, projects.interval],
    ["signal", null, 30000],
  );
  assert.equal(topicInfo("projects.changed:x"), null);
  const groupsTopic = topicInfo("project-groups.changed");
  assert.deepEqual(
    [groupsTopic.mode, groupsTopic.path, groupsTopic.interval],
    ["signal", null, 30000],
  );
});

test("the tool and REA job topics name their routes at their former polls", () => {
  const tool = topicInfo("job.tool:codex");
  assert.equal(tool.path(tool.param), "/tool-installations?tool=codex");
  assert.deepEqual([tool.mode, tool.interval, tool.sampled], ["state", 1500, false]);
  assert.equal(topicInfo("job.tool"), null);
  // The agent browser settings follow job.tool:chromium; there is no own kind.
  assert.equal(topicInfo("job.chromium:current"), null);
  // A running REA job is sampled on the server, so a hidden tab lets it go.
  const rea = topicInfo("job.rea:current");
  assert.equal(rea.path(rea.param), "/rea");
  assert.deepEqual([rea.mode, rea.interval, rea.sampled], ["state", 1000, true]);
  assert.equal(topicInfo("job.rea"), null);
  const craft = topicInfo("job.craft-anything:current");
  assert.equal(craft.path(craft.param), "/craft-anything");
  assert.deepEqual([craft.mode, craft.interval, craft.sampled], ["state", 1000, true]);
  assert.equal(topicInfo("job.craft-anything"), null);
});

test("the Craft Anything rebuild topics are owner only and name their routes", () => {
  const list = topicInfo("craft.rebuilds");
  assert.equal(list.path(), "/craft/rebuilds");
  assert.deepEqual([list.mode, list.interval, list.sampled], ["state", 5000, false]);
  const id = "0000aaaa-0000-4000-8000-000000000000";
  const one = topicInfo(`craft.rebuild:${id}`);
  assert.equal(one.path(one.param), `/craft/rebuilds/${id}`);
  assert.deepEqual([one.mode, one.interval, one.sampled], ["state", 5000, false]);
  assert.equal(topicInfo("craft.rebuild"), null);
  for (const topic of [craftRebuildsTopic({}), craftRebuildTopic({})]) {
    assert.equal(topic.authorize({ role: "owner" }), true);
    assert.equal(topic.authorize({ role: "user" }), false);
    assert.equal(topic.authorize(undefined), false);
  }
  assert.equal(craftRebuildTopic({}).param, REBUILD_ID);
  assert.equal(REBUILD_ID.test(id), true);
  assert.equal(REBUILD_ID.test("x"), false);
  assert.equal(REBUILD_ID.test(`../${id}`), false);
});

test("the package, plugin, SSH, sign-in, reload and agent access topics name their routes", () => {
  const expected = [
    ["job.mcp-package:s 1", "/mcp-servers/s%201/package", 2000, false],
    ["job.plugins:local-codex", "/accounts/local-codex/plugins", 2000, false],
    ["job.ssh-tools:abc", "/sessions/abc/ssh-accesses", 1500, true],
    ["job.chatgpt-login:current", "/assistant-model-login/current", 1000, false],
    ["session.reload:abc", "/sessions/abc/reload", 1500, true],
    ["session.agent-access:abc", "/sessions/abc/agent-accesses", 30000, false],
    ["session.devices:abc", "/sessions/abc/devices", 5000, false],
    ["session.browsers:abc", "/sessions/abc/browsers", 5000, false],
  ];
  for (const [topic, path, interval, sampled] of expected) {
    const info = topicInfo(topic);
    assert.equal(info.path(info.param), path, topic);
    assert.deepEqual(
      [info.mode, info.interval, info.sampled],
      ["state", interval, sampled],
    );
    assert.equal(topicInfo(topic.slice(0, topic.indexOf(":"))), null, topic);
  }
});

test("the file-job topic names both scopes' routes; deliveries need a session", () => {
  const global = topicInfo("files.jobs:global");
  assert.equal(global.path(global.param), "/files/jobs");
  assert.deepEqual(
    [global.mode, global.interval, global.sampled],
    ["state", 1500, false],
  );
  const project = topicInfo("files.jobs:session:s 1");
  assert.equal(project.path(project.param), "/sessions/s%201/files/explorer/jobs");
  assert.equal(topicInfo("files.jobs"), null);
  const deliveries = topicInfo("session.deliveries:s1");
  assert.deepEqual(
    [deliveries.mode, deliveries.path, deliveries.interval, deliveries.param],
    ["signal", null, 2500, "s1"],
  );
  assert.equal(topicInfo("session.deliveries"), null);
});

test("the agent list names its route and reads the runtime from its own", async () => {
  const info = topicInfo("agent.list");
  assert.equal(info.mode, "rows");
  assert.equal(info.path(), "/assistants");
  assert.equal(info.sections.runtime(), "/assistant-runtime");
  assert.equal(info.interval, 5000);
  assert.equal(info.sampled, false);
  assert.equal(topicInfo("agent.list:x"), null);
  assert.equal(topicInfo("inbox").sections, null);
  const reads = [];
  const read = async (path) => {
    reads.push(path);
    return path === "/assistants" ? { assistants: [] } : { availability: "ready" };
  };
  assert.deepEqual(await readTopicValue(info.path(), info.sections, read), {
    assistants: [],
    runtime: { availability: "ready" },
  });
  assert.deepEqual(reads, ["/assistants", "/assistant-runtime"]);
  assert.deepEqual(await readTopicValue("/inbox", null, async () => ({ n: 1 })), {
    n: 1,
  });
  // One failed route fails the whole read.
  await assert.rejects(
    readTopicValue(info.path(), info.sections, async (path) => {
      if (path === "/assistant-runtime") throw new Error("down");
      return {};
    }),
    /down/,
  );
});

test("the agent detail topics name their routes at their former polls", () => {
  const routes = {
    "agent.actions": ["/assistants/a%2Fb/actions", 3000, false],
    "agent.coding-requests": ["/assistants/a%2Fb/actions", 3000, false],
    "agent.channels": ["/assistant-channels", 2000, false],
    "agent.reminders": ["/assistants/a%2Fb/reminders", 10000, true],
    "agent.routines": ["/assistants/a%2Fb/routines", 10000, true],
    "agent.pinboard": ["/assistants/a%2Fb/pinboard", 30000, true],
    "agent.senders": ["/assistant-telegram-senders/a%2Fb", 5000, true],
    // Pushed by every change of the agent's SSH agent; the fallback polls slowly.
    "agent.ssh-agent": ["/assistants/a%2Fb/ssh-agent", 30000, false],
    // Pushed by every recorded Hermes night; the fallback polls slowly.
    "agent.memory": ["/assistants/a%2Fb/memory/files", 30000, false],
    // Pushed by every decision and deletion; the fallback polls slowly.
    "agent.allowlist": ["/assistants/a%2Fb/shell-allowlist", 30000, false],
    // Pushed when a turn ends a wiki tool call; the fallback polls slowly.
    "agent.wiki": ["/assistants/a%2Fb/wiki", 30000, false],
  };
  for (const [name, [path, interval, sampled]] of Object.entries(routes)) {
    const info = topicInfo(`${name}:a/b`);
    assert.deepEqual(
      [info.mode, info.path(info.param), info.interval, info.sampled],
      ["state", path, interval, sampled],
      name,
    );
    // Each one is an agent's: the parameter is required.
    assert.equal(topicInfo(name), null, name);
  }
});

test("a user's me.* topics read her own /api/me routes, each the route it pushes", () => {
  const routed = userRoutes.filter((route) => route.topic);
  for (const name of ME_TOPICS) {
    const id = name === "me.agents" || name === "me.account" || name === "me.approvals";
    const topicId = id ? name : `${name}:agent-1`;
    const info = topicInfo(topicId);
    assert.ok(info, topicId);
    assert.equal(info.mode, "state");
    const route = routed.find((r) => r.topic.test(topicId));
    assert.match(`/api${info.path(info.param)}`, route.pattern, topicId);
  }
  assert.equal(topicInfo("me.reminders:a").sampled, true);
  assert.equal(topicInfo("me.chats"), null);
  assert.equal(topicInfo("me.agents:x"), null);
});

test("an editor document's file.meta topic needs its token and has no REST route", () => {
  const info = topicInfo(`file.meta:${"a".repeat(22)}`);
  assert.deepEqual(
    [info.mode, info.path, info.interval, info.sampled, info.param],
    ["state", null, 15000, false, "a".repeat(22)],
  );
  assert.equal(topicInfo("file.meta"), null);
  assert.equal(topicInfo("file.meta:"), null);
});

test("the AgentBus signal takes a project or none; the sign-in state is sampled", () => {
  const bus = topicInfo("agentbus.changed");
  assert.deepEqual(
    [bus.mode, bus.path, bus.interval, bus.sampled],
    ["signal", null, 10000, false],
  );
  assert.equal(topicInfo(`agentbus.changed:${"a".repeat(64)}`).param, "a".repeat(64));
  const auth = topicInfo("account.auth:local-codex");
  assert.deepEqual(
    [auth.mode, auth.path(auth.param), auth.interval, auth.sampled],
    ["state", "/accounts/local-codex/auth-status", 30000, true],
  );
  assert.equal(topicInfo("account.auth"), null);
  const held = topicInfo("account.heldExtensions:local-codex");
  assert.deepEqual(
    [held.mode, held.path(held.param), held.interval, held.sampled],
    ["state", "/accounts/local-codex/extensions/held", 30000, true],
  );
});

test("ticket topics are owner only and read the service", async () => {
  const view = { project: { id: "p1", path: "/p" }, sources: {}, starts: [] };
  const connections = { connections: [] };
  const read = [];
  const services = {
    tickets: {
      projectView: async (id) => (read.push(id), view),
      connectionsView: () => connections,
    },
  };
  const project = ticketsProjectTopic(services);
  assert.equal(project.name, "tickets.project");
  assert.equal(project.mode, "state");
  assert.equal(project.authorize({ role: "user" }), false);
  assert.equal(project.authorize(undefined), false);
  assert.equal(project.authorize({ role: "owner" }), true);
  assert.equal(project.param.test("p1"), true);
  assert.equal(project.param.test("../p1"), false);
  assert.deepEqual(await project.read({ role: "owner" }, "p1"), view);
  assert.deepEqual(read, ["p1"]);
  const list = ticketConnectionsTopic(services);
  assert.equal(list.name, "tickets.connections");
  assert.equal(list.authorize({ role: "user" }), false);
  assert.deepEqual(await list.read({ role: "owner" }), connections);
  const signals = [];
  const hub = { invalidate: (...args) => signals.push(args) };
  ticketsProjectChanged(hub, "p1");
  ticketConnectionsChanged(hub);
  ticketsProjectChanged(null, "p1");
  assert.deepEqual(signals, [
    ["tickets.project", "p1"],
    ["tickets.connections"],
    ["tickets.project"],
  ]);
});

test("the review topics name their comment routes", () => {
  assert.equal(topicInfo("session.review:s1").path("s1"), "/sessions/s1/review-comments");
  assert.equal(
    topicInfo("pipeline.review:r1").path("r1"),
    "/pipeline-runs/r1/review-comments",
  );
  for (const id of ["session.review:s1", "pipeline.review:r1"]) {
    assert.equal(topicInfo(id).mode, "state");
    assert.equal(topicInfo(id).interval, 30000);
  }
});

test("a restricted user reaches no review topic", () => {
  assert.equal(liveGate({ role: "user", userId: "u" }, "session.review:s1"), false);
  assert.equal(liveGate({ role: "user", userId: "u" }, "pipeline.review:r1"), false);
  assert.equal(liveGate({ role: "owner" }, "session.review:s1"), true);
});

test("the changes topic names its route and is sampled", () => {
  const info = topicInfo("session.changes:s1");
  assert.equal(info.path(info.param), "/sessions/s1/changes");
  assert.deepEqual([info.mode, info.interval, info.sampled], ["state", 60000, true]);
  assert.equal(topicInfo("session.changes"), null);
  assert.equal(liveGate({ role: "user", userId: "u" }, "session.changes:s1"), false);
});

test("topicInfo resolves mod topics by pattern and keeps liveTopics frozen", () => {
  const info = topicInfo("mod.web-echo.status");
  assert.equal(info.name, "mod.web-echo.status");
  assert.equal(info.mode, "state");
  assert.equal(info.path(), "/mods/web-echo/live/status");
  assert.equal(info.interval, 30000);
  assert.equal(info.sampled, false);
  for (const bad of [
    "mod.Bad.x",
    "mod.web-echo",
    "mod.web-echo.Status",
    "mod.web-echo.status:1",
    "mod.a.b.c",
    "mod.web--echo.status",
    "mod.web-.status",
    "mod..status",
  ])
    assert.equal(topicInfo(bad), null, bad);
  assert.ok(Object.isFrozen(liveTopics));
  assert.equal(
    Object.keys(liveTopics).some((name) => name.startsWith("mod.")),
    false,
  );
});
