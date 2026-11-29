import test from "node:test";
import assert from "node:assert/strict";
import { fixture, owner } from "../helpers/device-service-fixture.js";
import { DeviceScrcpy } from "../../server/features/devices/device-scrcpy.js";

// The helper on a phone of a bridge (device-scrcpy.js): its scrcpy server comes from
// the phone's source, and nothing of a phone's settings is changed for it.
const kit = { file: "/kit/scrcpy-server", version: "5.0.1" };
const quietPaste = "shell settings put secure clipboard_show_access_notifications 0";

// A session of the scrcpy server that is up until it is ended.
function fakeSession() {
  let ended;
  const session = {
    ended: false,
    over: new Promise((resolve) => (ended = resolve)),
    end() {
      session.ended = true;
      ended();
    },
  };
  session.exited = session.over;
  return session;
}

function setup(t, { sdkServer = null } = {}) {
  const f = fixture(t, { phoneScrcpy: kit });
  // The helper needs a long-running command and a stream on the device.
  for (const source of [f.source, f.phones]) {
    source.spawnOn = async () => ({});
    source.connect = async () => ({});
  }
  const started = [];
  const pushed = [];
  const scrcpy = new DeviceScrcpy({
    devices: f.service,
    sdk: { scrcpyServer: () => sdkServer },
    start: async (options) => {
      started.push(options.file);
      return fakeSession();
    },
    push: async (_transport, file) => {
      pushed.push(file);
    },
  });
  t.after(() => scrcpy.close());
  const execs = (id) =>
    f.source.log
      .concat(f.phones.log)
      .filter(([call, device]) => call === "exec" && device === id)
      .map(([, , line]) => line);
  return { ...f, scrcpy, started, pushed, execs };
}

test("the scrcpy server of a phone comes from its source", async (t) => {
  const { scrcpy, phone, service, started, pushed } = setup(t);
  const pixel = phone("Phone");
  assert.deepEqual(scrcpy.server(pixel.id), kit);
  assert.equal(scrcpy.available(pixel.id), true);
  const borrowed = await service.call(
    pixel.id,
    (transport) => scrcpy.borrow(pixel.id, transport, transport.signal),
    { caller: owner },
  );
  borrowed.release();
  assert.deepEqual(started, [kit.file]);
  assert.deepEqual(pushed, [kit.file]);
});

test("an emulator's scrcpy server stays the SDK's", async (t) => {
  const installed = { file: "/sdk/scrcpy-server", version: "3.3.4" };
  const { scrcpy, create, service } = setup(t, { sdkServer: installed });
  const emulator = await create("Pixel");
  assert.deepEqual(scrcpy.server(emulator.id), installed);
  assert.equal(scrcpy.available(emulator.id), false);
  await service.startDevice(emulator.id, { caller: owner });
  assert.equal(scrcpy.available(emulator.id), true);
  // Without an id, and without the SDK's file, there is none.
  assert.deepEqual(scrcpy.server(), installed);
  const without = setup(t);
  const other = await without.create("Other");
  assert.equal(without.scrcpy.server(other.id), null);
});

test("a phone gets no clipboard-notice setting", async (t) => {
  const installed = { file: "/sdk/scrcpy-server", version: "3.3.4" };
  const { scrcpy, phone, create, service, execs } = setup(t, { sdkServer: installed });
  const pixel = phone("Phone");
  const emulator = await create("Pixel");
  await service.startDevice(emulator.id, { caller: owner });
  for (const id of [pixel.id, emulator.id]) {
    const borrowed = await service.call(
      id,
      (transport) => scrcpy.borrow(id, transport, transport.signal),
      { caller: owner },
    );
    borrowed.release();
  }
  assert.deepEqual(execs(pixel.id), []);
  assert.deepEqual(execs(emulator.id), [quietPaste]);
});
