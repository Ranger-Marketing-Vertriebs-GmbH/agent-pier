import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import vm from "node:vm";
import { createECDH, randomBytes } from "node:crypto";
import { buildPayload } from "../../server/features/notifications/push-content.js";
import {
  defaultPreferences,
  normalizePreferences,
  wantsEvent,
} from "../../server/features/notifications/push-preferences.js";
import {
  pushEvent,
  pushMessage,
} from "../../server/features/notifications/push-validation.js";
import { NotificationService } from "../../server/features/notifications/notification-service.js";
import {
  SessionMessages,
  messageLimit,
  titleLimit,
} from "../../server/features/notifications/session-messages.js";
import { notifyTools } from "../../server/features/mcp/notify-tool.js";

const scope = {};
const context = vm.createContext({ self: scope });
for (const name of ["pwa-de.js", "pwa-en.js", "pwa-render.js"])
  vm.runInContext(
    fs.readFileSync(new URL(`../../public/${name}`, import.meta.url), "utf8"),
    context,
  );
const worker = scope.agentPierNotificationRender;
const en = scope.agentPierNotificationCopyEn;
const de = scope.agentPierNotificationCopy;

const event = (fields = {}) =>
  pushEvent({
    kind: "session-message",
    eventId: "m1",
    sessionId: "s1",
    label: "api-refactor",
    tool: "claude",
    project: "shop",
    title: "Tests finished",
    preview: "All 812 tests passed on the second run.",
    ...fields,
  });
const at = (level, fields) =>
  buildPayload(event(fields), { ...defaultPreferences(), level });

test("the notify schema caps title and message and allows nothing else", () => {
  const { schema } = notifyTools.notify;
  assert.equal(titleLimit, 80);
  assert.equal(messageLimit, 300);
  assert.equal(schema.safeParse({ title: "Done" }).success, true);
  assert.equal(schema.safeParse({ title: "Done", message: "Ready." }).success, true);
  assert.equal(schema.safeParse({ title: "" }).success, false);
  assert.equal(schema.safeParse({ title: "x".repeat(81) }).success, false);
  assert.equal(schema.safeParse({ title: "a", message: "x".repeat(301) }).success, false);
  assert.equal(schema.safeParse({ title: "a", urgent: true }).success, false);
  assert.equal(schema.safeParse({}).success, false);
  // The description tells the model when to use it.
  assert.match(notifyTools.notify.description, /only when the user asked/i);
  assert.match(notifyTools.notify.description, /not for routine progress/i);
});

test("the text is plain: control and formatting characters go", () => {
  const messages = new SessionMessages({ notifications: null, sessions: null });
  assert.deepEqual(
    messages.clean({ title: " Build\u0007 done‮ ", message: "line one\nline\ttwo" }),
    { title: "Build done", message: "line one line two" },
  );
  assert.deepEqual(messages.clean({ title: "Done", message: " \u0000 " }), {
    title: "Done",
    message: "",
  });
  assert.equal(messages.clean({ title: "\u0000​" }), null);
});

test("a session may notify once per 30 seconds and 20 times per hour", () => {
  let now = Date.parse("2026-12-11T10:00:00Z");
  const messages = new SessionMessages({
    notifications: null,
    sessions: null,
    now: () => now,
  });
  assert.equal(messages.wait("s1"), 0);
  messages.count("s1");
  assert.equal(messages.wait("s1"), 30);
  now += 12_000;
  assert.equal(messages.wait("s1"), 18);
  // Another session has its own budget.
  assert.equal(messages.wait("s2"), 0);
  now += 18_000;
  assert.equal(messages.wait("s1"), 0);
  for (let i = 1; i < 20; i++) {
    messages.count("s1");
    now += 30_000;
  }
  // 20 within the hour (the first at 10:00, now 10:10): the next waits until the first
  // is an hour old.
  assert.equal(messages.wait("s1"), 3000);
  now = Date.parse("2026-12-11T11:00:00Z");
  assert.equal(messages.wait("s1"), 0);
});

test("each detail level shows exactly what it allows", () => {
  const type = at("type");
  for (const key of ["label", "title", "preview", "tool", "project"])
    assert.equal(type[key], undefined, key);
  // The worker runs in its own realm: compare a plain copy.
  assert.deepEqual(
    { ...worker.render(type, en) },
    {
      title: "AgentPier: Message from a session",
      body: "A session has a message for you.",
    },
  );
  assert.equal(worker.render(type, de).title, "AgentPier: Nachricht von einer Session");

  const label = at("label");
  assert.equal(label.label, "api-refactor");
  assert.equal(label.title, "Tests finished");
  assert.equal(label.preview, undefined);
  const named = worker.render(label, en);
  // The kind stays visible beside the session's own title.
  assert.equal(named.title, "api-refactor · Message: Tests finished");
  assert.equal(
    worker.render(label, de).title,
    "api-refactor · Nachricht: Tests finished",
  );
  assert.doesNotMatch(named.body, /812/);

  const preview = at("preview");
  assert.equal(preview.preview, "All 812 tests passed on the second run.");
  assert.match(worker.render(preview, en).body, /All 812 tests passed/);
  for (const payload of [type, label, preview]) {
    assert.equal(payload.link, "/sessions/s1/chat");
    assert.doesNotThrow(() => pushMessage(payload));
  }
});

test("a title or message that looks like a path, URL or secret is not shown", () => {
  const payload = at("preview", {
    title: "see https://example.com/report",
    preview: "Run git push --force now",
  });
  assert.equal(payload.title, undefined);
  assert.equal(payload.preview, undefined);
  // The name still shows, with the event's own name instead of the title.
  assert.equal(worker.render(payload, en).title, "api-refactor · Message from a session");
});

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

async function service(t, { refuse = false, sessions = null } = {}) {
  const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), "agentpier-session-notify-"));
  const sent = [];
  const notifications = new NotificationService({
    dataDir,
    send: async (secret, payload) => {
      if (refuse) throw Object.assign(new Error("refused"), { statusCode: 500 });
      sent.push({ endpoint: secret.endpoint, payload });
    },
  });
  t.after(async () => {
    await notifications.close();
    fs.rmSync(dataDir, { recursive: true, force: true });
  });
  const add = async (deviceId, userId = null) =>
    (
      await notifications.subscribe(
        { deviceId, label: deviceId, subscription: subscription(deviceId) },
        { userId },
      )
    ).subscription;
  const session = { id: "s1", name: "api-refactor", tool: "claude", cwd: "/x/shop" };
  const messages = new SessionMessages({
    notifications,
    sessions: sessions || { get: async (id) => ({ ...session, id }) },
  });
  return { notifications, sent, add, messages };
}

test("a session's message reaches the owner's devices, never a user's", async (t) => {
  const f = await service(t);
  await f.add("owner-phone");
  await f.add("user-phone", "user-1");
  const result = await f.messages.send("s1", {
    title: "Tests finished",
    message: "Done.",
  });
  assert.equal(result.status, "sent");
  assert.equal(result.devices, 1);
  assert.match(result.note, /1 device/);
  assert.deepEqual(
    f.sent.map((s) => s.endpoint.split("/").at(-1)),
    ["owner-phone"],
  );
  assert.equal(f.sent[0].payload.kind, "session-message");
  assert.equal(f.sent[0].payload.link, "/sessions/s1/chat");
});

test("the result says honestly why nothing was sent", async (t) => {
  const f = await service(t);
  let result = await f.messages.send("s1", { title: "One" });
  assert.equal(result.status, "not-sent");
  assert.equal(result.reason, "no-device");
  assert.match(result.note, /no device is registered/i);

  const device = await f.add("owner-phone");
  await f.notifications.setPreferences(device.id, {
    events: { "session-message": false },
  });
  result = await f.messages.send("s2", { title: "Two" });
  assert.equal(result.reason, "off");
  assert.match(result.note, /switched off/);
  assert.doesNotMatch(result.note, /owner-phone/);

  await f.notifications.setPreferences(device.id, {
    events: { "session-message": true },
  });
  // The owner looks at that session: the existing presence rule holds the push back.
  f.notifications.reportPresence("/sessions/s3/chat");
  result = await f.messages.send("s3", { title: "Three" });
  assert.equal(result.reason, "watching");
  assert.equal(f.sent.length, 0);
});

test("over the limit the call fails with the wait and sends nothing", async (t) => {
  const f = await service(t);
  await f.add("owner-phone");
  await f.messages.send("s1", { title: "First" });
  await assert.rejects(f.messages.send("s1", { title: "Second" }), (error) => {
    assert.equal(error.code, "NOTIFY_RATE_LIMITED");
    assert.equal(error.status, 429);
    assert.match(error.message, /wait 30 seconds/);
    return true;
  });
  assert.equal(f.sent.length, 1);
});

test("devices registered before the event existed get it switched on", () => {
  const stored = { level: "label", events: { question: true, "craft-question": false } };
  assert.equal(normalizePreferences(stored).events["session-message"], true);
});

test("a title shaped like another notice still reads as a message", () => {
  const payload = at("label", { title: "Approval required" });
  assert.equal(
    worker.render(payload, en).title,
    "api-refactor · Message: Approval required",
  );
  assert.equal(
    worker.render(at("preview", { title: "Approval required" }), en).title,
    "api-refactor · Message: Approval required",
  );
});

test("a session message is never grouped, so it replaces no other notice", () => {
  for (const level of ["type", "label", "preview"]) {
    const payload = buildPayload(event(), {
      ...defaultPreferences(),
      level,
      grouping: true,
    });
    assert.equal(payload.tag, "m1");
    assert.equal(payload.renotify, undefined);
    const options = worker.options(payload, en);
    assert.equal(options.tag, "m1");
    // No group: Safari's closeGroup never closes the session's approval for it.
    assert.equal(options.data.group, undefined);
  }
  // The session's approval keeps grouping by its session.
  const approval = buildPayload(
    pushEvent({ kind: "permission", eventId: "r1", sessionId: "s1" }),
    defaultPreferences(),
  );
  assert.equal(approval.tag, "session:s1");
});

test("quiet hours hold a session message, even when questions go through", () => {
  const night = Date.parse("2026-12-11T23:30:00Z");
  const quiet = (blockingThrough) =>
    normalizePreferences({
      events: {},
      timeZone: "UTC",
      quiet: { enabled: true, from: "22:00", to: "07:00", blockingThrough },
    });
  const kind = "session-message";
  assert.equal(wantsEvent(quiet(false), { kind }, night), false);
  assert.equal(wantsEvent(quiet(true), { kind }, night), false);
  assert.equal(
    wantsEvent(quiet(false), { kind }, Date.parse("2026-12-11T12:00:00Z")),
    true,
  );
});

test("parallel calls of one session send once; the rest are rate limited", async (t) => {
  const f = await service(t);
  await f.add("owner-phone");
  const results = await Promise.allSettled(
    [1, 2, 3, 4, 5].map((n) => f.messages.send("s1", { title: `Call ${n}` })),
  );
  assert.equal(results.filter((r) => r.status === "fulfilled").length, 1);
  const refused = results.filter((r) => r.status === "rejected");
  assert.equal(refused.length, 4);
  for (const { reason } of refused) assert.equal(reason.code, "NOTIFY_RATE_LIMITED");
  assert.equal(f.sent.length, 1);
});

test("a call whose session is gone costs no slot", async (t) => {
  let gone = true;
  const f = await service(t, {
    sessions: {
      get: async (id) => {
        if (gone) throw Object.assign(new Error("Session not found."), { status: 404 });
        return { id, name: "api-refactor" };
      },
    },
  });
  await f.add("owner-phone");
  await assert.rejects(f.messages.send("s1", { title: "Lost" }), { status: 404 });
  gone = false;
  const result = await f.messages.send("s1", { title: "Found" });
  assert.equal(result.status, "sent");
});

test("a push every push service refused is reported as failed", async (t) => {
  const f = await service(t, { refuse: true });
  await f.add("owner-phone");
  await f.add("office-mac");
  const result = await f.messages.send("s1", { title: "Done" });
  assert.equal(result.status, "failed");
  assert.equal(result.devices, 0);
  assert.match(result.note, /refused it for 2 devices/);
});

test("a message a mod suppresses tells the session that a mod did, not that nothing was sent for no reason", async (t) => {
  const f = await service(t);
  await f.add("owner-phone");
  const asked = [];
  f.notifications.host = {
    hooks: {
      has: () => true,
      filter: async (_point, value, options) => {
        asked.push(options.sessionId);
        return { value, vetoedBy: "quiet-mod" };
      },
    },
  };
  const result = await f.messages.send("s1", { title: "Tests finished" });
  assert.deepEqual(asked, ["s1"]);
  assert.equal(result.status, "not-sent");
  assert.equal(result.reason, "mod");
  assert.equal(
    result.note,
    "Not sent: a mod suppressed this notification, so the owner was not notified. Tell the user in the terminal.",
  );
  assert.equal(f.sent.length, 0);
  // The result never names the mod.
  assert.doesNotMatch(JSON.stringify(result), /quiet-mod/);
});
