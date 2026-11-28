import test from "node:test";
import assert from "node:assert/strict";
import { agent, fixture, owner, session } from "../helpers/device-service-fixture.js";
import { deferred } from "../helpers/memory-device-source.js";

// What the owner's view and takeover need of the device service (device-service.js,
// device-registry.js, device-access.js): the hold with its holder, its end and who
// waits for it, calls that run or wait when a hold begins, takeover requests, reads
// that do not count as use, and who used a device.
const minute = 60000;

// A gate of the memory source's adb calls that ends when the call's signal aborts,
// as a killed adb does.
function gate(source) {
  const open = [];
  source.gates.exec = (_record, args, options) => {
    const waiting = deferred();
    open.push({ args: args.join(" "), release: waiting.resolve });
    options.signal?.addEventListener("abort", () =>
      waiting.reject(Object.assign(Error("cancelled"), { code: "DEVICE_ADB_CANCELLED" })),
    );
    return waiting.promise;
  };
  return open;
}

function granted(service, deviceId) {
  service.registerGrants("session", () => [{ deviceId, manage: false }]);
  service.registerGrants("agent", () => [{ deviceId, manage: false }]);
}

test("a hold names its holder and its end in the view, and its end is heard", async (t) => {
  const { service, create, clock } = fixture(t);
  const device = await create("Pixel");
  assert.equal(service.device(device.id).hold, null);
  const ends = [];
  const hold = service.hold(device.id, {
    ms: 10 * minute,
    by: "login-a",
    onEnd: (reason, waiting) => ends.push([reason, waiting.map((w) => w.id)]),
  });
  assert.deepEqual(service.device(device.id).hold, { until: 10 * minute, by: "login-a" });
  assert.equal(service.device(device.id).held, true);
  await clock.advance(minute);
  hold.extend(10 * minute);
  assert.equal(service.device(device.id).hold.until, 11 * minute);
  // It ends by itself when the lease has passed.
  await clock.advance(11 * minute);
  assert.deepEqual(ends, [["timeout", []]]);
  assert.equal(service.device(device.id).hold, null);
  // A release names its reason; a second one does nothing.
  const again = service.hold(device.id, {
    ms: minute,
    onEnd: (reason) => ends.push([reason]),
  });
  again.release("owner");
  again.release("owner");
  assert.deepEqual(ends.at(-1), ["owner"]);
  assert.equal(ends.length, 2);
});

test("a hold that replaces another takes its waiting callers over", async (t) => {
  const { service, create } = fixture(t);
  const device = await create("Pixel");
  granted(service, device.id);
  await service.startDevice(device.id, { caller: owner });
  const ends = [];
  service.hold(device.id, {
    ms: minute,
    by: "a",
    onEnd: (reason, waiting) => ends.push(["a", reason, waiting.map((w) => w.id)]),
  });
  await assert.rejects(
    service.adb(device.id, ["shell", "x"], { caller: session("s1") }),
    {
      code: "DEVICE_HELD",
    },
  );
  const second = service.hold(device.id, {
    ms: minute,
    by: "b",
    onEnd: (reason, waiting) => ends.push(["b", reason, waiting.map((w) => w.id)]),
  });
  assert.deepEqual(ends, [["a", "replaced", []]]);
  assert.equal(service.device(device.id).hold.by, "b");
  second.release("owner");
  assert.deepEqual(ends.at(-1), ["b", "owner", ["s1"]]);
});

test("a call that waits when the hold begins is refused at its turn", async (t) => {
  const { service, source, create, clock } = fixture(t);
  const device = await create("Pixel");
  granted(service, device.id);
  await service.startDevice(device.id, { caller: owner });
  const open = gate(source);
  const first = service.adb(device.id, ["shell", "owner"], { caller: owner });
  const queued = service.adb(device.id, ["shell", "queued"], { caller: agent("a1") });
  queued.catch(() => {});
  await clock.settle();
  const ends = [];
  const hold = service.hold(device.id, {
    ms: minute,
    onEnd: (_reason, waiting) => ends.push(waiting.map((w) => `${w.kind}:${w.id}`)),
  });
  open[0].release();
  await first;
  await assert.rejects(queued, { code: "DEVICE_HELD" });
  // It never reached the device.
  assert.deepEqual(
    source.log.filter(([name]) => name === "exec").map(([, , args]) => args),
    ["shell owner"],
  );
  hold.release("owner");
  assert.deepEqual(ends, [["agent:a1"]]);
});

test("a call that runs when the hold begins is ended with DEVICE_HELD", async (t) => {
  const { service, source, create, clock } = fixture(t);
  const device = await create("Pixel");
  granted(service, device.id);
  await service.startDevice(device.id, { caller: owner });
  const open = gate(source);
  const running = service.adb(device.id, ["shell", "sleep 100"], {
    caller: session("s1"),
  });
  running.catch(() => {});
  await clock.settle();
  assert.equal(open.length, 1);
  const ends = [];
  const onEnd = (reason, waiting) => ends.push([reason, waiting.map((w) => w.id)]);
  service.hold(device.id, { ms: minute, onEnd });
  await assert.rejects(running, { code: "DEVICE_HELD", status: 409 });
  // The owner's own call runs at once, and is not ended by a later hold.
  const mine = service.adb(device.id, ["shell", "input tap 1 1"], { caller: owner });
  await clock.settle();
  assert.equal(open.length, 2);
  const second = service.hold(device.id, { ms: minute, onEnd });
  open[1].release();
  assert.equal((await mine).code, 0);
  // The session whose call was ended hears of the hand-back.
  second.release("owner");
  assert.deepEqual(ends, [
    ["replaced", []],
    ["owner", ["s1"]],
  ]);
});

test("the caller's own abort stays a cancellation while the owner holds nothing", async (t) => {
  const { service, source, create, clock } = fixture(t);
  const device = await create("Pixel");
  granted(service, device.id);
  await service.startDevice(device.id, { caller: owner });
  gate(source);
  const gone = new AbortController();
  const running = service.adb(device.id, ["shell", "x"], {
    caller: session("s1"),
    signal: gone.signal,
  });
  running.catch(() => {});
  await clock.settle();
  gone.abort();
  await assert.rejects(running, { code: "DEVICE_ADB_CANCELLED" });
});

test("a call that booted the device does not run when the owner took it meanwhile", async (t) => {
  const { service, source, create, clock } = fixture(t);
  const device = await create("Pixel");
  granted(service, device.id);
  const boot = deferred();
  source.gates.start = () => boot.promise;
  const call = service.adb(device.id, ["shell", "x"], { caller: agent("a1") });
  call.catch(() => {});
  await clock.settle();
  assert.equal(service.device(device.id).state, "starting");
  service.hold(device.id, { ms: minute });
  boot.resolve();
  await assert.rejects(call, { code: "DEVICE_HELD" });
  // The boot went on: the owner finds the device running.
  assert.equal(service.device(device.id).state, "running");
  assert.deepEqual(source.calls("exec"), []);
});

test("an agent or a session asks for a takeover; the hold answers it", async (t) => {
  const { service, create, clock, signals } = fixture(t, { requestMs: 30 * minute });
  const device = await create("Pixel");
  service.registerGrants("session", (id) =>
    id === "s1" ? [{ deviceId: device.id, manage: false }] : [],
  );
  service.registerGrants("agent", () => [{ deviceId: device.id, manage: false }]);
  // Only a caller that may use the device asks.
  assert.throws(() => service.requestTakeover(device.id, session("s2")), {
    code: "DEVICE_FORBIDDEN",
    status: 403,
  });
  assert.throws(() => service.requestTakeover(device.id, owner), {
    code: "DEVICE_FORBIDDEN",
  });
  assert.throws(() => service.requestTakeover("d-000000000000", session("s1")), {
    code: "DEVICE_NOT_FOUND",
  });
  const before = signals.count;
  assert.deepEqual(
    service.requestTakeover(
      device.id,
      { ...session("s1"), name: "Checkout" },
      { reason: "Sign in to the shop" },
    ),
    { held: false },
  );
  assert.ok(signals.count > before);
  assert.deepEqual(service.device(device.id).takeoverRequests, [
    { kind: "session", id: "s1", name: "Checkout", reason: "Sign in to the shop", at: 0 },
  ]);
  assert.deepEqual(service.involvement(session("s1"), device.id), {
    usedAt: null,
    takeoverRequested: true,
  });
  // A second request of the same caller replaces the first; a long reason is cut.
  await clock.advance(minute);
  service.requestTakeover(device.id, session("s1"), { reason: "x".repeat(900) });
  service.requestTakeover(device.id, { ...agent("a1"), context: { chat: "c1" } });
  const shown = service.device(device.id).takeoverRequests;
  assert.deepEqual(
    shown.map((r) => [r.kind, r.id, r.reason.length, r.at]),
    [
      ["session", "s1", 300, minute],
      ["agent", "a1", 0, minute],
    ],
  );
  // Nothing of a caller's context reaches the view.
  assert.equal(JSON.stringify(shown).includes("c1"), false);
  // The owner takes the device: the requests are answered and their callers wait.
  const ends = [];
  const hold = service.hold(device.id, {
    ms: 10 * minute,
    onEnd: (reason, waiting) => ends.push([reason, waiting]),
  });
  assert.deepEqual(service.device(device.id).takeoverRequests, []);
  // A request during the hold shows nothing and is noted as waiting.
  assert.deepEqual(service.requestTakeover(device.id, session("s1")), { held: true });
  assert.deepEqual(service.device(device.id).takeoverRequests, []);
  hold.release("owner");
  assert.equal(ends[0][0], "owner");
  assert.deepEqual(
    ends[0][1].map((w) => [w.kind, w.id, w.context ?? null]),
    [
      ["agent", "a1", { chat: "c1" }],
      ["session", "s1", null],
    ],
  );
});

test("a takeover request ends by itself, on dismissal and with the device", async (t) => {
  const { service, create, clock } = fixture(t, { requestMs: 30 * minute });
  const device = await create("Pixel");
  granted(service, device.id);
  service.requestTakeover(device.id, session("s1"));
  await clock.advance(29 * minute);
  assert.equal(service.device(device.id).takeoverRequests.length, 1);
  await clock.advance(minute);
  assert.equal(service.device(device.id).takeoverRequests.length, 0);
  service.requestTakeover(device.id, session("s1"));
  service.requestTakeover(device.id, agent("a1"));
  service.dismissTakeoverRequests(device.id);
  assert.equal(service.device(device.id).takeoverRequests.length, 0);
  // A hold's end is heard when its device is deleted.
  service.requestTakeover(device.id, agent("a1"));
  const ends = [];
  service.hold(device.id, { ms: minute, onEnd: (reason) => ends.push(reason) });
  await service.remove(device.id, { caller: owner });
  assert.deepEqual(ends, ["removed"]);
  assert.equal(clock.pending(), 0);
});

test("reading the screen for the view is no use of the device", async (t) => {
  const { service, create, clock } = fixture(t, { idleMs: 15 * minute });
  const device = await create("Pixel");
  await service.startDevice(device.id, { caller: owner });
  const started = service.device(device.id).lastUsedAt;
  const unwatch = service.watch(device.id);
  assert.equal(service.device(device.id).viewers, 1);
  // Frames for 59 minutes: the device stays, because it is viewed.
  for (let i = 0; i < 59; i++) {
    await clock.advance(minute);
    await service.adb(device.id, ["exec-out", "screencap", "-p"], {
      caller: owner,
      start: false,
      use: false,
    });
    await service.sweep();
  }
  assert.equal(service.device(device.id).state, "running");
  assert.equal(service.device(device.id).lastUsedAt, started);
  // After 60 minutes without any use it stops, viewed or not.
  await clock.advance(minute);
  await service.sweep();
  assert.equal(service.device(device.id).state, "stopped");
  // A frame never starts a stopped device.
  await assert.rejects(
    service.adb(device.id, ["exec-out", "screencap", "-p"], {
      caller: owner,
      start: false,
      use: false,
    }),
    { code: "DEVICE_NOT_RUNNING" },
  );
  unwatch();
  assert.equal(service.device(device.id).viewers, 0);
});

test("the owner's input counts as use, and a viewed device outlives 15 idle minutes", async (t) => {
  const { service, create, clock } = fixture(t, { idleMs: 15 * minute });
  const device = await create("Pixel");
  await service.startDevice(device.id, { caller: owner });
  const unwatch = service.watch(device.id);
  await clock.advance(50 * minute);
  await service.adb(device.id, ["shell", "input tap 1 1"], { caller: owner });
  await clock.advance(50 * minute);
  await service.sweep();
  assert.equal(service.device(device.id).state, "running");
  // Without the viewer the ordinary 15 minutes count.
  unwatch();
  await service.sweep();
  assert.equal(service.device(device.id).state, "stopped");
});

test("quiet says whether a call would run at once", async (t) => {
  const { service, source, create, clock } = fixture(t);
  const device = await create("Pixel");
  assert.equal(service.quiet(device.id), false);
  assert.equal(service.quiet("d-000000000000"), false);
  await service.startDevice(device.id, { caller: owner });
  assert.equal(service.quiet(device.id), true);
  const open = gate(source);
  const call = service.adb(device.id, ["shell", "x"], { caller: owner });
  await clock.settle();
  assert.equal(service.quiet(device.id), false);
  open[0].release();
  await call;
  assert.equal(service.quiet(device.id), true);
});

test("the view names who used a device, and signals a steady user once a minute", async (t) => {
  const { service, create, clock, signals } = fixture(t);
  const device = await create("Pixel");
  granted(service, device.id);
  await service.startDevice(device.id, { caller: owner });
  await service.adb(device.id, ["shell", "x"], { caller: owner });
  assert.deepEqual(service.device(device.id).recentUsers, []);
  await clock.advance(1000);
  await service.adb(device.id, ["shell", "x"], {
    caller: { ...session("s1"), name: "Checkout" },
  });
  await clock.advance(1000);
  const before = signals.count;
  await service.adb(device.id, ["shell", "x"], { caller: agent("a1") });
  assert.equal(signals.count, before + 1);
  await service.adb(device.id, ["shell", "x"], { caller: agent("a1") });
  await service.adb(device.id, ["shell", "x"], { caller: agent("a1"), use: false });
  assert.equal(signals.count, before + 1);
  assert.deepEqual(service.device(device.id).recentUsers, [
    { kind: "agent", id: "a1", name: "", at: 2000 },
    { kind: "session", id: "s1", name: "Checkout", at: 1000 },
  ]);
  assert.equal(service.involvement(session("s1"), device.id).usedAt, 1000);
  await clock.advance(minute);
  await service.adb(device.id, ["shell", "x"], { caller: agent("a1") });
  assert.equal(signals.count, before + 2);
  assert.equal(service.device(device.id).recentUsers[0].at, 62000);
});
