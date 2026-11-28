import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { fakeAndroidSdk, freeDevicePorts, installFakeSdk } from "./fake-android-sdk.js";
import { fakeDevice } from "../fixtures/fake-android-device.mjs";
import { AndroidSdk } from "../../server/features/devices/android-sdk.js";
import { DeviceService } from "../../server/features/devices/device-service.js";
import { EmulatorSource } from "../../server/features/devices/emulator-source.js";

const alive = (pid) => {
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
};

/**
 * The device service on the emulator source with the fake emulator, adb and scrcpy
 * server, as real processes, for the tests of what runs the helper on a device.
 * `scrcpy: false` installs the SDK without scrcpy's server, as an earlier AgentPier
 * version did. Resolves
 *
 * - `fake`, `sdk`, `source`, `service`
 * - `running(name)`: a created and booted device's view
 * - `phone(id)`: the fake device behind device `id` (fake-android-device.mjs)
 * - `helperLog(id)`: what the fake scrcpy servers on that device recorded
 * - `helpers()`: the fake scrcpy servers alive now, by their pid
 *
 * Afterwards everything is shut down, and no process of the fakes may be left.
 */
export async function fakeDeviceService(
  t,
  { scrcpy = true, service: options = {} } = {},
) {
  const fake = await fakeAndroidSdk();
  const ports = await freeDevicePorts(2);
  await installFakeSdk(fake.dataDir, fake.manifest, { scrcpy });
  const sdk = new AndroidSdk({
    dataDir: fake.dataDir,
    manifest: fake.manifest,
    host: fake.host,
    problem: () => null,
    inUse: () => service.inUse(),
    imagesInUse: () => service.imagesInUse(),
  });
  const source = new EmulatorSource({
    dataDir: fake.dataDir,
    manifest: fake.manifest,
    host: fake.host,
    sdk,
    identity: fake.identity,
    pollMs: 20,
    killGraceMs: 2000,
    ...ports,
  });
  const service = new DeviceService({
    dataDir: fake.dataDir,
    sdk,
    sources: { emulator: source },
    ...options,
  });
  const closing = [];
  t.after(async () => {
    for (const close of closing.reverse()) await close();
    await service.shutdown({ graceMs: 1500 });
    const recorded = await fake.cleanup();
    assert.deepEqual(recorded.filter(alive), []);
  });
  await service.start();
  const serial = (id) => source.state(service.store.get(id)).serial;
  const helperLog = (id) => {
    try {
      return fs
        .readFileSync(path.join(fake.state, `scrcpy-${serial(id)}.jsonl`), "utf8")
        .split("\n")
        .filter(Boolean)
        .map((line) => JSON.parse(line));
    } catch {
      return [];
    }
  };
  return {
    fake,
    sdk,
    source,
    service,
    /** `close()` runs before the service shuts down. */
    onClose: (close) => closing.push(close),
    async running(name = "Pixel") {
      const device = await service.create({
        name,
        creator: { kind: "owner", id: "owner", name: "Owner" },
      });
      await service.startDevice(device.id, { caller: { kind: "owner" } });
      return service.device(device.id);
    },
    phone: (id) => fakeDevice(fake.state, serial(id)),
    helperLog,
    helpers: () =>
      fake
        .calls()
        .filter((call) => call.argv.some((word) => word.includes("scrcpy.Server")))
        .map((call) => call.pid)
        .filter(alive),
  };
}
