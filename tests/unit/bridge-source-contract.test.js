import test from "node:test";
import assert from "node:assert/strict";
import { BridgeSource } from "../../server/features/devices/bridge-source.js";
import { assertSource } from "../../server/features/devices/device-source.js";

// The device source of a bridge's phones (devices/bridge-source.js) against the
// contract of device-source.js, with a hub and a bridge store that are plain values.
const record = {
  id: "d-000000000001",
  source: "bridge",
  kind: "phone",
  bridge: { id: "b-000000000001", identity: "PIXEL7SERIAL" },
};
const android = { adb: { version: "37.0.3", origin: "bundled" }, problem: null };

function setup({
  paired = true,
  link = true,
  supported = true,
  adb = android,
  phones,
} = {}) {
  const listeners = { connection: [], phones: [] };
  const found = phones ?? [
    {
      identity: "PIXEL7SERIAL",
      state: "device",
      serials: [{ serial: "PIXEL7USB", transport: "usb", state: "device" }],
    },
  ];
  const hub = {
    connection: () =>
      link ? { mux: null, supported, hello: { capabilities: { android: adb } } } : null,
    found: () => (link ? found : []),
    route: (_id, identity) =>
      link
        ? (found
            .find((phone) => phone.identity === identity)
            ?.serials.find((entry) => entry.state === "device")?.serial ?? null)
        : null,
    onConnection: (listener) => (listeners.connection.push(listener), () => {}),
    onPhones: (listener) => (listeners.phones.push(listener), () => {}),
  };
  const bridges = {
    get: () => {
      if (!paired)
        throw Object.assign(Error("gone"), { code: "DEVICE_BRIDGE_NOT_FOUND" });
      return { id: record.bridge.id };
    },
  };
  const source = new BridgeSource({
    kit: () => ({ scrcpyServer: () => ({ file: "/k", version: "5.0.1" }) }),
  });
  const presence = [];
  source.onPresence = (id, value) => presence.push([id, value]);
  source.attach({ hub, bridges, phones: () => [record] });
  return { source, presence, listeners };
}

test("assertSource(new BridgeSource()) passes, and it is not counted", () => {
  const source = assertSource(new BridgeSource());
  assert.equal(source.counted, false);
  // Before the hub attaches every phone is offline.
  assert.equal(source.availability(record), "DEVICE_BRIDGE_OFFLINE");
});

test("availability names why a phone is not there, and a present phone runs", async () => {
  const cases = [
    [{}, null],
    [{ paired: false }, "DEVICE_BRIDGE_UNPAIRED"],
    [{ link: false }, "DEVICE_BRIDGE_OFFLINE"],
    [{ supported: false }, "DEVICE_BRIDGE_OUTDATED"],
    [
      { adb: { adb: null, problem: "ADB_TERMS_NOT_ACCEPTED" } },
      "DEVICE_BRIDGE_ADB_UNAVAILABLE",
    ],
    [{ adb: null }, "DEVICE_BRIDGE_ADB_UNAVAILABLE"],
    [
      {
        phones: [
          {
            identity: "PIXEL7SERIAL",
            state: "unauthorized",
            serials: [{ serial: "PIXEL7USB", transport: "usb", state: "unauthorized" }],
          },
        ],
      },
      "DEVICE_PHONE_UNAUTHORIZED",
    ],
    [{ phones: [] }, "DEVICE_PHONE_DISCONNECTED"],
  ];
  for (const [options, reason] of cases) {
    const { source, presence } = setup(options);
    assert.equal(source.availability(record), reason, JSON.stringify(options));
    // Told at once when attached.
    assert.deepEqual(presence, [[record.id, { online: !reason, reason }]]);
    if (reason) {
      assert.deepEqual(source.state(record), { state: "stopped", serial: null });
      await assert.rejects(source.start(record), { code: "DEVICE_UNAVAILABLE", reason });
      await assert.rejects(source.exec(record, ["shell", "true"]), {
        code: "DEVICE_UNAVAILABLE",
        reason,
      });
    } else {
      assert.deepEqual(source.state(record), { state: "running", serial: "PIXEL7USB" });
      assert.deepEqual(await source.start(record), { serial: "PIXEL7USB" });
    }
  }
});

test("a phone is never created, reset or removed, holds no ports or disk, and brings the kit's scrcpy server", async () => {
  const { source, listeners } = setup();
  for (const [name, action] of [
    ["create", "create"],
    ["reset", "reset"],
    ["remove", "delete"],
  ])
    await assert.rejects(source[name](record), { code: "DEVICE_NOT_SUPPORTED", action });
  await source.stop(record);
  assert.deepEqual(source.ports(record), []);
  assert.equal(await source.diskBytes(record), 0);
  assert.deepEqual(await source.reclaim([record]), []);
  assert.deepEqual(source.scrcpyServer(), { file: "/k", version: "5.0.1" });
  assert.equal(listeners.connection.length, 1);
  assert.equal(listeners.phones.length, 1);
  await source.close();
});
