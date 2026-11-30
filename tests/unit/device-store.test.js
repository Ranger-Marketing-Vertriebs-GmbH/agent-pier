import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fixture as serviceFixture } from "../helpers/device-service-fixture.js";
import { writeAvd } from "../../server/features/devices/avd-files.js";
import { DeviceStore } from "../../server/features/devices/device-store.js";

// The device records in `<data>/devices/devices.json`.
const image = "android-36-google_apis-r7";
const owner = { kind: "owner", id: "owner", name: "Owner" };

function fixture(t) {
  const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), "device-store-"));
  t.after(() => fs.rmSync(dataDir, { recursive: true, force: true }));
  const file = path.join(dataDir, "devices", "devices.json");
  return { dataDir, file, read: () => JSON.parse(fs.readFileSync(file, "utf8")) };
}

test("a device gets an id, its creator and a private file", (t) => {
  const { dataDir, file, read } = fixture(t);
  const store = new DeviceStore({ dataDir, now: () => 1700 });
  assert.deepEqual(store.list(), []);
  assert.equal(fs.existsSync(file), false);
  const record = store.add({
    name: "  Pixel  ",
    creator: { kind: "session", id: "s1", name: "Fix login", extra: "dropped" },
    image,
  });
  assert.match(record.id, /^d-[a-f0-9]{12}$/);
  assert.deepEqual(record, {
    id: record.id,
    name: "Pixel",
    source: "emulator",
    creator: { kind: "session", id: "s1", name: "Fix login" },
    image,
    provisioned: false,
    createdAt: 1700,
    lastUsedAt: null,
    resetAt: null,
  });
  assert.deepEqual(read(), { version: 1, devices: [record] });
  assert.equal(fs.statSync(file).mode & 0o777, 0o600);
  assert.equal(fs.statSync(path.dirname(file)).mode & 0o777, 0o700);
  assert.deepEqual(store.get(record.id), record);
  // What the store hands out is a copy.
  store.get(record.id).name = "changed";
  store.list()[0].creator.kind = "owner";
  assert.deepEqual(store.get(record.id), record);
  // Another instance reads the same records.
  assert.deepEqual(new DeviceStore({ dataDir }).list(), [record]);
  assert.throws(() => store.get("d-000000000000"), {
    code: "DEVICE_NOT_FOUND",
    status: 404,
  });
  assert.throws(
    () => store.add({ name: "x", creator: { kind: "robot" }, image }),
    TypeError,
  );
});

test("a name is trimmed, 1 to 40 characters, without control characters, and unique without regard to case", (t) => {
  const { dataDir } = fixture(t);
  const store = new DeviceStore({ dataDir });
  const invalid = { code: "DEVICE_NAME_INVALID", status: 400 };
  for (const name of [
    "",
    "   ",
    "a".repeat(41),
    "tab\there",
    "line\nbreak",
    "bell\u0007",
    7,
    null,
  ])
    assert.throws(
      () => store.add({ name, creator: owner, image }),
      invalid,
      String(name),
    );
  assert.equal(store.list().length, 0);
  const first = store.add({ name: "Ünïcode Phone 📱", creator: owner, image });
  assert.equal(
    store.add({ name: "a".repeat(40), creator: owner, image }).name.length,
    40,
  );
  const taken = { code: "DEVICE_NAME_TAKEN", status: 409 };
  for (const name of ["ünïcode phone 📱", " ÜNÏCODE PHONE 📱 ", "A".repeat(40)])
    assert.throws(() => store.add({ name, creator: owner, image }), taken, name);
  assert.equal(store.list().length, 2);
  // A rename follows the same rules; a device may keep or recase its own name.
  const second = store.add({ name: "Second", creator: owner, image });
  assert.throws(() => store.patch(second.id, { name: "ünïcode PHONE 📱" }), taken);
  assert.throws(() => store.patch(second.id, { name: " " }), invalid);
  assert.equal(store.patch(second.id, { name: " SECOND " }).name, "SECOND");
  assert.equal(store.get(first.id).name, "Ünïcode Phone 📱");
});

test("patch changes the fields that change, remove removes the record", (t) => {
  const { dataDir, read } = fixture(t);
  const store = new DeviceStore({ dataDir, now: () => 5 });
  const a = store.add({ name: "A", creator: owner, image });
  const b = store.add({ name: "B", creator: owner, image });
  const next = store.patch(a.id, {
    image: "android-37-google_apis-r1",
    provisioned: true,
    lastUsedAt: 9,
    resetAt: 8,
  });
  assert.deepEqual(next, {
    ...a,
    image: "android-37-google_apis-r1",
    provisioned: true,
    lastUsedAt: 9,
    resetAt: 8,
  });
  assert.deepEqual(read().devices, [next, b]);
  assert.throws(() => store.patch(a.id, { id: "d-ffffffffffff" }), TypeError);
  assert.throws(() => store.patch(a.id, { creator: owner }), TypeError);
  assert.throws(() => store.patch("d-000000000000", { provisioned: true }), {
    code: "DEVICE_NOT_FOUND",
  });
  store.remove(a.id);
  assert.deepEqual(read().devices, [b]);
  assert.throws(() => store.remove(a.id), { code: "DEVICE_NOT_FOUND", status: 404 });
});

// A device's folder as the emulator source writes it, on `made` (an image id).
function avd(dataDir, id, made = image) {
  writeAvd(
    { avd: path.join(dataDir, "devices", "avd") },
    {
      id,
      image: made,
      abi: "arm64-v8a",
      shape: {
        width: 720,
        height: 1600,
        density: 320,
        cores: 4,
        memoryMb: 2048,
        dataPartition: "6G",
      },
    },
  );
}
const asides = (file) =>
  fs
    .readdirSync(path.dirname(file))
    .filter((name) => name.startsWith("devices.json.damaged-"))
    .sort();

test("a damaged file is kept aside and its devices return from their folders", (t) => {
  const { dataDir, file, read } = fixture(t);
  const logged = [];
  const open = (now = () => 7000) =>
    new DeviceStore({ dataDir, now, log: (line) => logged.push(line) });
  const earlier = "android-35-google_apis-r4";
  avd(dataDir, "d-0000000000aa");
  avd(dataDir, "d-0000000000bb", earlier);
  // A folder that is no device's, and a device folder without a readable config.
  fs.mkdirSync(path.join(dataDir, "devices", "avd", "Pixel_9.avd"));
  fs.mkdirSync(path.join(dataDir, "devices", "avd", "d-0000000000cc.avd"));
  fs.writeFileSync(file, "{ not json");
  const store = open();
  assert.deepEqual(
    store.list().map(({ id, name, image: made, creator, source }) => ({
      id,
      name,
      image: made,
      creator,
      source,
    })),
    [
      ["d-0000000000aa", "Recovered device 1", image],
      ["d-0000000000bb", "Recovered device 2", earlier],
      ["d-0000000000cc", "Recovered device 3", "unknown"],
    ].map(([id, name, made]) => ({
      id,
      name,
      image: made,
      creator: { kind: "owner", id: "owner", name: "" },
      source: "emulator",
    })),
  );
  // The damaged file is still there, the new one is written, and the log says so.
  assert.deepEqual(asides(file), ["devices.json.damaged-7000"]);
  assert.equal(
    fs.readFileSync(path.join(path.dirname(file), "devices.json.damaged-7000"), "utf8"),
    "{ not json",
  );
  assert.equal(
    fs.statSync(path.join(path.dirname(file), asides(file)[0])).mode & 0o77,
    0,
  );
  assert.deepEqual(read().devices, store.list());
  assert.equal(logged.length, 1);
  assert.match(logged[0], /devices\.json\.damaged-7000/);
  assert.match(logged[0], /3 /);
  // The owner sees them, can rename and delete them; the next start changes nothing.
  store.patch("d-0000000000aa", { name: "Mine" });
  store.remove("d-0000000000cc");
  const again = open(() => 8000);
  assert.deepEqual(
    again.list().map(({ name }) => name),
    ["Mine", "Recovered device 2"],
  );
  assert.deepEqual(asides(file), ["devices.json.damaged-7000"]);
  assert.equal(logged.length, 1);
  // The images of recovered devices are in use: an update of the SDK keeps them.
  assert.deepEqual(serviceFixture(t, { dataDir }).service.imagesInUse(), [
    image,
    earlier,
  ]);

  // Every other shape that is not a list of devices is damage too.
  for (const [index, content] of [
    "[]",
    '{"version":1,"devices":"none"}',
    "null",
  ].entries()) {
    fs.writeFileSync(file, content);
    const names = open(() => 9000 + index)
      .list()
      .map(({ id }) => id);
    assert.deepEqual(names, ["d-0000000000aa", "d-0000000000bb", "d-0000000000cc"]);
    assert.equal(asides(file).length, 2 + index, content);
  }
  // No file at all is a host without devices: nothing is adopted, nothing kept aside.
  fs.rmSync(file);
  assert.deepEqual(open().list(), []);
  assert.equal(asides(file).length, 4);
  assert.equal(fs.existsSync(file), false);
});

test("records that are none are left out only after the file was kept aside", (t) => {
  const { dataDir, file, read } = fixture(t);
  const logged = [];
  const good = new DeviceStore({ dataDir }).add({ name: "Good", creator: owner, image });
  const before = JSON.stringify({
    version: 1,
    devices: [
      good,
      { ...good, id: "../../etc" },
      { ...good, id: "d-aaaaaaaaaaaa", name: "" },
      { ...good, id: "d-bbbbbbbbbbbb", creator: null },
      "text",
    ],
  });
  fs.writeFileSync(file, before);
  // One of the broken records has its folder: the device returns under a new name.
  avd(dataDir, "d-aaaaaaaaaaaa");
  avd(dataDir, good.id);
  const store = new DeviceStore({
    dataDir,
    now: () => 4000,
    log: (line) => logged.push(line),
  });
  assert.deepEqual(
    store.list().map(({ id, name }) => [id, name]),
    [
      [good.id, "Good"],
      ["d-aaaaaaaaaaaa", "Recovered device 1"],
    ],
  );
  assert.deepEqual(store.get(good.id), good);
  assert.deepEqual(asides(file), ["devices.json.damaged-4000"]);
  assert.equal(
    fs.readFileSync(path.join(path.dirname(file), "devices.json.damaged-4000"), "utf8"),
    before,
  );
  assert.equal(read().devices.length, 2);
  assert.equal(logged.length, 1);
});

test("a damaged file that cannot be kept aside is never overwritten", (t) => {
  const { dataDir, file } = fixture(t);
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, "{ not json");
  avd(dataDir, "d-0000000000aa");
  const logged = [];
  const store = new DeviceStore({
    dataDir,
    log: (line) => logged.push(line),
    keepAside: () => {
      throw Object.assign(Error("no space"), { code: "ENOSPC" });
    },
  });
  // The devices are shown, but nothing is written over the only copy of the file.
  assert.deepEqual(
    store.list().map(({ name }) => name),
    ["Recovered device 1"],
  );
  assert.throws(() => store.add({ name: "New", creator: owner, image }), {
    code: "ENOSPC",
  });
  assert.equal(fs.readFileSync(file, "utf8"), "{ not json");
  assert.equal(logged.length, 1);
  assert.match(logged[0], /could not be kept aside/);
  assert.deepEqual(asides(file), []);
  // Once the copy succeeds, the write follows it.
  store.keepAside = (from, to) => fs.copyFileSync(from, to);
  store.add({ name: "New", creator: owner, image });
  assert.equal(asides(file).length, 1);
  assert.equal(JSON.parse(fs.readFileSync(file, "utf8")).devices.length, 2);
});

test("a write is atomic: a failure leaves the file and the store as they were", (t) => {
  const { dataDir, file, read } = fixture(t);
  const store = new DeviceStore({ dataDir });
  const kept = store.add({ name: "Kept", creator: owner, image });
  const before = fs.readFileSync(file, "utf8");
  // The file system refuses the write: a full disk, for example.
  const failing = new DeviceStore({
    dataDir,
    write: () => {
      throw Object.assign(Error("no space"), { code: "ENOSPC" });
    },
  });
  assert.throws(() => failing.add({ name: "Lost", creator: owner, image }), {
    code: "ENOSPC",
  });
  assert.throws(() => failing.patch(kept.id, { provisioned: true }), { code: "ENOSPC" });
  assert.throws(() => failing.remove(kept.id), { code: "ENOSPC" });
  assert.deepEqual(failing.list(), [kept]);
  assert.equal(fs.readFileSync(file, "utf8"), before);
  // The real write replaces the file by a rename and leaves nothing temporary, even
  // when the rename fails because something else took the file's place.
  store.add({ name: "Second", creator: owner, image });
  assert.deepEqual(fs.readdirSync(path.dirname(file)), ["devices.json"]);
  fs.rmSync(file);
  fs.mkdirSync(file);
  fs.writeFileSync(path.join(file, "occupied"), "");
  assert.throws(() => store.add({ name: "Third", creator: owner, image }));
  assert.deepEqual(fs.readdirSync(path.dirname(file)), ["devices.json"]);
  assert.equal(store.list().length, 2);
  fs.rmSync(file, { recursive: true });
  store.add({ name: "Third", creator: owner, image });
  assert.equal(read().devices.length, 3);
});

// A phone a device bridge offers (device-bridges): a record without an image.
const phone = {
  name: "Pixel 8",
  bridgeId: "b-000000000001",
  identity: "37211FDJH00ABC",
  model: "Pixel 8",
};

test("addPhone keeps a phone without an image and refuses a second record for the same bridge and identity", (t) => {
  const { dataDir, read } = fixture(t);
  const store = new DeviceStore({ dataDir, now: () => 1900 });
  const record = store.addPhone(phone);
  assert.match(record.id, /^d-[a-f0-9]{12}$/);
  assert.deepEqual(record, {
    id: record.id,
    name: "Pixel 8",
    source: "bridge",
    kind: "phone",
    platform: "android",
    bridge: { id: "b-000000000001", identity: "37211FDJH00ABC" },
    model: "Pixel 8",
    creator: { kind: "owner", id: "owner", name: "" },
    image: null,
    provisioned: true,
    createdAt: 1900,
    lastUsedAt: null,
    resetAt: null,
  });
  assert.equal(store.get(record.id).image, null);
  assert.deepEqual(read().devices, [record]);
  assert.deepEqual(store.phoneOf("b-000000000001", "37211FDJH00ABC"), record);
  assert.equal(store.phoneOf("b-000000000001", "other"), null);
  assert.equal(store.phoneOf("b-000000000002", "37211FDJH00ABC"), null);
  assert.throws(() => store.addPhone({ ...phone, name: "Another name" }), {
    code: "DEVICE_BRIDGE_PHONE_ADDED",
    status: 409,
  });
  // The same phone on another bridge is another record.
  store.addPhone({ ...phone, name: "Pixel 8 at work", bridgeId: "b-000000000002" });
  assert.equal(store.list().length, 2);
  for (const wrong of [
    { bridgeId: "b-1" },
    { bridgeId: "B-000000000001" },
    { identity: "" },
    { identity: "x".repeat(101) },
    { identity: 7 },
  ])
    assert.throws(
      () => store.addPhone({ ...phone, name: "Wrong", ...wrong }),
      TypeError,
      JSON.stringify(wrong),
    );
  assert.throws(() => store.addPhone({ ...phone, name: "" }), {
    code: "DEVICE_NAME_INVALID",
  });
});

test("a phone record survives a reload and is not counted as damaged", (t) => {
  const { dataDir } = fixture(t);
  const store = new DeviceStore({ dataDir });
  const emulator = store.add({ name: "Emulator", creator: owner, image });
  const record = store.addPhone(phone);
  const logged = [];
  const again = new DeviceStore({ dataDir, log: (line) => logged.push(line) });
  assert.equal(again.damaged, false);
  assert.deepEqual(logged, []);
  assert.deepEqual(again.list(), [emulator, record]);
  // An emulator record still needs its image, a phone record its bridge.
  assert.equal(emulator.kind, undefined);
});

test("records of a bridge that are none count as damaged", (t) => {
  const { dataDir, file } = fixture(t);
  const store = new DeviceStore({ dataDir });
  const record = store.addPhone(phone);
  const stored = JSON.parse(fs.readFileSync(file, "utf8"));
  const broken = [
    { ...record, id: "d-000000000001", name: "No kind", kind: undefined },
    { ...record, id: "d-000000000002", name: "No bridge", bridge: null },
    {
      ...record,
      id: "d-000000000003",
      name: "Bad bridge",
      bridge: { id: "bridge", identity: "x" },
    },
    {
      ...record,
      id: "d-000000000004",
      name: "No identity",
      bridge: { id: "b-000000000001", identity: "" },
    },
  ];
  fs.writeFileSync(
    file,
    JSON.stringify({ ...stored, devices: [...stored.devices, ...broken] }),
  );
  const again = new DeviceStore({ dataDir, log: () => {} });
  assert.deepEqual(again.list(), [record]);
});

test("phonesOf lists only that bridge's phones", (t) => {
  const { dataDir } = fixture(t);
  const store = new DeviceStore({ dataDir });
  const emulator = store.add({ name: "Emulator", creator: owner, image });
  const first = store.addPhone(phone);
  const second = store.addPhone({ ...phone, name: "Pixel 7", identity: "OTHER" });
  const elsewhere = store.addPhone({
    ...phone,
    name: "Elsewhere",
    bridgeId: "b-000000000002",
  });
  assert.deepEqual(store.phonesOf("b-000000000001"), [first, second]);
  assert.deepEqual(store.phonesOf("b-000000000002"), [elsewhere]);
  assert.deepEqual(store.phonesOf("b-000000000009"), []);
  // Listing removes nothing, and what it hands out is a copy.
  store.phonesOf("b-000000000001")[0].name = "changed";
  assert.deepEqual(store.list(), [emulator, first, second, elsewhere]);
});

test("names stay unique across emulators and phones", (t) => {
  const { dataDir } = fixture(t);
  const store = new DeviceStore({ dataDir });
  store.add({ name: "Pixel 8", creator: owner, image });
  assert.throws(() => store.addPhone(phone), { code: "DEVICE_NAME_TAKEN", status: 409 });
  const record = store.addPhone({ ...phone, name: "My phone" });
  assert.throws(() => store.add({ name: "MY PHONE", creator: owner, image }), {
    code: "DEVICE_NAME_TAKEN",
  });
  assert.throws(() => store.patch(record.id, { name: "pixel 8" }), {
    code: "DEVICE_NAME_TAKEN",
  });
});

test("freeName gives a phone's model as a name no device has", (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "device-store-name-"));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const store = new DeviceStore({ dataDir: dir });
  assert.equal(store.freeName("Pixel\u0007 7\n Pro"), "Pixel 7 Pro");
  assert.equal(store.freeName(""), "Phone");
  store.addPhone({ name: "Pixel 7", bridgeId: "b-000000000001", identity: "A" });
  store.addPhone({ name: "pixel 7 2", bridgeId: "b-000000000001", identity: "B" });
  assert.equal(store.freeName("Pixel 7"), "Pixel 7 3");
  const long = "x".repeat(60);
  assert.equal(store.freeName(long), "x".repeat(40));
  store.addPhone({ name: "x".repeat(40), bridgeId: "b-000000000001", identity: "C" });
  assert.equal(store.freeName(long), `${"x".repeat(38)} 2`);
});

// An iOS Simulator of a paired Mac (device bridge stage 2): found there and added
// for use only, or created by AgentPier (its udid comes from the bridge after the
// record exists).
const simulator = {
  name: "iPhone 17",
  creator: owner,
  bridgeId: "b-000000000001",
  udid: "6C7A5E1B-0F1D-4C55-9C1B-3E0E4D2B1A11",
  model: "com.apple.CoreSimulator.SimDeviceType.iPhone-17",
  runtime: "com.apple.CoreSimulator.SimRuntime.iOS-26-5",
  owned: false,
};

test("addSimulator keeps a found simulator with owned false and refuses a second one for the same bridge and udid", (t) => {
  const { dataDir, read } = fixture(t);
  const store = new DeviceStore({ dataDir, now: () => 1900 });
  const record = store.addSimulator(simulator);
  assert.deepEqual(record, {
    id: record.id,
    name: "iPhone 17",
    source: "simulator",
    kind: "simulator",
    platform: "ios",
    bridge: { id: "b-000000000001", identity: simulator.udid },
    owned: false,
    model: simulator.model,
    runtime: simulator.runtime,
    creator: owner,
    image: null,
    provisioned: true,
    createdAt: 1900,
    lastUsedAt: null,
    resetAt: null,
  });
  assert.deepEqual(read().devices, [record]);
  assert.deepEqual(store.simulatorOf("b-000000000001", simulator.udid), record);
  assert.equal(store.simulatorOf("b-000000000002", simulator.udid), null);
  assert.throws(() => store.addSimulator({ ...simulator, name: "Another name" }), {
    code: "DEVICE_BRIDGE_SIMULATOR_ADDED",
    status: 409,
  });
  // The same udid at another Mac is another record.
  store.addSimulator({ ...simulator, name: "At work", bridgeId: "b-000000000002" });
  assert.throws(
    () => store.addSimulator({ ...simulator, name: "iphone 17", udid: "X" }),
    {
      code: "DEVICE_NAME_TAKEN",
    },
  );
  for (const wrong of [
    { bridgeId: "b-1" },
    { udid: "" },
    { udid: "x".repeat(101) },
    { owned: "yes" },
    { creator: { kind: "stranger" } },
  ])
    assert.throws(
      () => store.addSimulator({ ...simulator, name: "Wrong", ...wrong }),
      TypeError,
      JSON.stringify(wrong),
    );
});

test("a simulator AgentPier creates gets its udid by a patch and survives a reload", (t) => {
  const { dataDir } = fixture(t);
  const store = new DeviceStore({ dataDir });
  const agent = { kind: "agent", id: "a1", name: "Tester" };
  const record = store.addSimulator({
    ...simulator,
    creator: agent,
    udid: null,
    owned: true,
  });
  assert.deepEqual(record.bridge, { id: "b-000000000001", identity: null });
  assert.equal(record.owned, true);
  assert.deepEqual(record.creator, agent);
  // Two created simulators may wait for their udid at once.
  store.addSimulator({ ...simulator, name: "Second", udid: null, owned: true });
  const patched = store.patch(record.id, {
    bridge: { id: "b-000000000001", identity: "UDID-1" },
  });
  assert.equal(patched.bridge.identity, "UDID-1");
  assert.deepEqual(store.simulatorOf("b-000000000001", "UDID-1"), patched);
  // A udid another record of that bridge holds is refused.
  const second = store.list().find((device) => device.name === "Second");
  assert.throws(
    () =>
      store.patch(second.id, { bridge: { id: "b-000000000001", identity: "UDID-1" } }),
    { code: "DEVICE_BRIDGE_SIMULATOR_ADDED", status: 409 },
  );
  // The bridge of a record never changes, and its udid is a udid.
  for (const bridge of [
    { id: "b-000000000002", identity: "UDID-1" },
    { id: "b-000000000001", identity: "" },
    null,
  ])
    assert.throws(() => store.patch(record.id, { bridge }), TypeError);
  const emulator = store.add({ name: "Emulator", creator: owner, image });
  assert.throws(
    () => store.patch(emulator.id, { bridge: { id: "b-000000000001", identity: "x" } }),
    TypeError,
  );
  const logged = [];
  const again = new DeviceStore({ dataDir, log: (line) => logged.push(line) });
  assert.equal(again.damaged, false);
  assert.deepEqual(logged, []);
  assert.deepEqual(again.get(record.id), patched);
});

test("records of a simulator that are none count as damaged", (t) => {
  const { dataDir, file } = fixture(t);
  const store = new DeviceStore({ dataDir });
  const record = store.addSimulator(simulator);
  const stored = JSON.parse(fs.readFileSync(file, "utf8"));
  const broken = [
    { ...record, id: "d-000000000001", name: "No kind", kind: undefined },
    { ...record, id: "d-000000000002", name: "No owned", owned: undefined },
    { ...record, id: "d-000000000005", name: "No platform", platform: undefined },
    { ...record, id: "d-000000000006", name: "Android", platform: "android" },
    { ...record, id: "d-000000000003", name: "No bridge", bridge: null },
    {
      ...record,
      id: "d-000000000004",
      name: "Bad udid",
      bridge: { id: "b-000000000001", identity: "" },
    },
  ];
  fs.writeFileSync(
    file,
    JSON.stringify({ ...stored, devices: [...stored.devices, ...broken] }),
  );
  const again = new DeviceStore({ dataDir, log: () => {} });
  assert.deepEqual(again.list(), [record]);
});

test("onBridge lists a bridge's phones and simulators, phonesOf its phones only", (t) => {
  const { dataDir } = fixture(t);
  const store = new DeviceStore({ dataDir });
  store.add({ name: "Emulator", creator: owner, image });
  const pixel = store.addPhone(phone);
  const iphone = store.addSimulator(simulator);
  store.addSimulator({ ...simulator, name: "Elsewhere", bridgeId: "b-000000000002" });
  assert.deepEqual(store.onBridge("b-000000000001"), [pixel, iphone]);
  assert.deepEqual(store.phonesOf("b-000000000001"), [pixel]);
  assert.equal(store.phoneOf("b-000000000001", simulator.udid), null);
});

// An iPhone plugged into a paired Mac, as the owner adds it (stage 3).
const handset = {
  name: "Test iPhone",
  creator: { kind: "owner" },
  bridgeId: "b-000000000001",
  udid: "00008110-0000000000000001",
  model: "iPhone 17 Pro Max",
  os: "27.2.1",
};

test("addIphone keeps owned false and refuses a second add of the same udid with DEVICE_BRIDGE_IPHONE_ADDED", (t) => {
  const { dataDir, read } = fixture(t);
  const store = new DeviceStore({ dataDir, now: () => 2000 });
  const record = store.addIphone(handset);
  assert.deepEqual(record, {
    id: record.id,
    name: "Test iPhone",
    source: "iphone",
    kind: "phone",
    platform: "ios",
    bridge: { id: "b-000000000001", identity: handset.udid },
    owned: false,
    model: "iPhone 17 Pro Max",
    os: "27.2.1",
    creator: { kind: "owner", id: "owner", name: "" },
    image: null,
    provisioned: true,
    createdAt: 2000,
    lastUsedAt: null,
    resetAt: null,
  });
  assert.deepEqual(read().devices, [record]);
  assert.deepEqual(store.iphoneOf("b-000000000001", handset.udid), record);
  assert.equal(store.iphoneOf("b-000000000002", handset.udid), null);
  // Not an Android phone of that bridge, nor a simulator.
  assert.equal(store.phoneOf("b-000000000001", handset.udid), null);
  assert.deepEqual(store.phonesOf("b-000000000001"), []);
  assert.deepEqual(store.onBridge("b-000000000001"), [record]);
  assert.throws(() => store.addIphone({ ...handset, name: "Another name" }), {
    code: "DEVICE_BRIDGE_IPHONE_ADDED",
    status: 409,
  });
  assert.throws(
    () => store.addIphone({ ...handset, name: "test iphone", udid: "a".repeat(40) }),
    { code: "DEVICE_NAME_TAKEN" },
  );
  for (const wrong of [
    { bridgeId: "b-1" },
    { udid: "" },
    { udid: null },
    { udid: "x".repeat(101) },
  ])
    assert.throws(
      () => store.addIphone({ ...handset, name: "Wrong", ...wrong }),
      TypeError,
      JSON.stringify(wrong),
    );
  // Its udid never changes, and it survives a reload.
  assert.throws(
    () => store.patch(record.id, { bridge: { id: "b-000000000001", identity: "X" } }),
    TypeError,
  );
  const logged = [];
  const again = new DeviceStore({ dataDir, log: (line) => logged.push(line) });
  assert.deepEqual([again.damaged, logged], [false, []]);
  assert.deepEqual(again.get(record.id), record);
});

test("records of an iPhone that are none count as damaged", (t) => {
  const { dataDir, file } = fixture(t);
  const store = new DeviceStore({ dataDir });
  const record = store.addIphone(handset);
  const stored = JSON.parse(fs.readFileSync(file, "utf8"));
  const broken = [
    { ...record, id: "d-000000000001", name: "A simulator", kind: "simulator" },
    { ...record, id: "d-000000000002", name: "Android", platform: "android" },
    { ...record, id: "d-000000000003", name: "No bridge", bridge: null },
    { ...record, id: "d-000000000004", name: "Owned", owned: true },
    {
      ...record,
      id: "d-000000000005",
      name: "No udid",
      bridge: { id: "b-000000000001", identity: null },
    },
  ];
  fs.writeFileSync(
    file,
    JSON.stringify({ ...stored, devices: [...stored.devices, ...broken] }),
  );
  const again = new DeviceStore({ dataDir, log: () => {} });
  assert.deepEqual(again.list(), [record]);
});

// A record of a kind a later version adds (a watch, say): well formed, but of a
// source this version does not know. It is kept in the file and nowhere else.
const laterKind = {
  id: "d-00000000005e",
  name: "Apple Watch",
  source: "watch",
  kind: "watch",
  platform: "watchos",
  watch: { udid: "8C1F3D2A-0000-4000-8000-000000000001", runtime: "watchOS-11-2" },
  creator: { kind: "session", id: "s1", name: "Fix login" },
  image: null,
  provisioned: true,
  createdAt: 1500,
  lastUsedAt: 1600,
  resetAt: null,
  later: { nested: [1, "two", { three: null }] },
};
const keptRecord = (read) => read().devices.find((device) => device.id === laterKind.id);

// The file of an emulator, a phone and a watch, as a later version wrote it.
function laterFile(t) {
  const files = fixture(t);
  const store = new DeviceStore({ dataDir: files.dataDir, now: () => 1700 });
  const emulator = store.add({ name: "Emulator", creator: owner, image });
  const added = store.addPhone(phone);
  fs.writeFileSync(
    files.file,
    JSON.stringify({ version: 1, devices: [emulator, laterKind, added] }),
  );
  return { ...files, emulator, phone: added };
}

test("a record of a source this version does not know is kept in the file, unchanged, and nowhere else", (t) => {
  const { dataDir, file, read, emulator, phone: added } = laterFile(t);
  const logged = [];
  const store = new DeviceStore({ dataDir, now: () => 1800, log: (l) => logged.push(l) });
  assert.equal(store.damaged, false);
  assert.deepEqual(asides(file), []);
  assert.deepEqual(store.list(), [emulator, added]);
  assert.throws(() => store.get(laterKind.id), { code: "DEVICE_NOT_FOUND" });
  assert.throws(() => store.patch(laterKind.id, { name: "x" }), {
    code: "DEVICE_NOT_FOUND",
  });
  assert.throws(() => store.remove(laterKind.id), { code: "DEVICE_NOT_FOUND" });
  // One line with the count, never the record.
  assert.equal(logged.length, 1);
  assert.match(logged[0], /\b1 record/);
  assert.doesNotMatch(logged[0], /Watch|watch|d-00000000005e|8C1F3D2A/);
  // Every rewrite keeps it, byte-equal as JSON.
  const before = JSON.stringify(laterKind);
  store.patch(emulator.id, { name: "Renamed", lastUsedAt: 1900 });
  assert.equal(JSON.stringify(keptRecord(read)), before);
  const other = store.add({ name: "Second", creator: owner, image });
  assert.notEqual(other.id, laterKind.id);
  store.remove(added.id);
  assert.equal(JSON.stringify(keptRecord(read)), before);
  assert.deepEqual(
    read().devices.map((device) => device.id),
    [emulator.id, other.id, laterKind.id],
  );
  // And so does the next process.
  const again = new DeviceStore({ dataDir, log: () => {} });
  assert.equal(again.damaged, false);
  assert.deepEqual(
    again.list().map((device) => device.name),
    ["Renamed", "Second"],
  );
  again.remove(other.id);
  assert.equal(JSON.stringify(keptRecord(read)), before);
  assert.deepEqual(asides(file), []);
});

test("records that are none still damage the file; one of an unknown source survives that too", (t) => {
  const { dataDir, file, read, emulator } = laterFile(t);
  const stored = read();
  const broken = [
    // No source, no name, no creator, a bad id: none of them is well formed.
    { ...laterKind, id: "d-000000000061", source: undefined },
    { ...laterKind, id: "d-000000000062", name: "" },
    { ...laterKind, id: "d-000000000063", creator: null },
    { ...laterKind, id: "../../etc" },
    // A known source still needs its own fields.
    { ...emulator, id: "d-000000000064", name: "No image", image: null },
  ];
  fs.writeFileSync(
    file,
    JSON.stringify({ ...stored, devices: [...stored.devices, ...broken] }),
  );
  const logged = [];
  const store = new DeviceStore({ dataDir, now: () => 5000, log: (l) => logged.push(l) });
  assert.deepEqual(asides(file), ["devices.json.damaged-5000"]);
  assert.equal(store.list().length, 2);
  assert.equal(JSON.stringify(keptRecord(read)), JSON.stringify(laterKind));
  assert.equal(read().devices.length, 3);
  assert.equal(logged.length, 2);
  // A device folder of the kept record's id is not recovered as a second record.
  fs.writeFileSync(file, JSON.stringify({ version: 1, devices: [laterKind, "text"] }));
  avd(dataDir, laterKind.id);
  const later = new DeviceStore({ dataDir, now: () => 6000, log: () => {} });
  assert.deepEqual(later.list(), []);
  assert.deepEqual(read().devices, [laterKind]);
});

test("the device service leaves a record of an unknown source alone", async (t) => {
  const { dataDir, read, emulator, phone: added } = laterFile(t);
  const before = JSON.stringify(laterKind);
  const { service, source, phones, clock } = serviceFixture(t, { dataDir });
  const ids = (devices) => devices.map((device) => device.id);
  await service.start();
  assert.deepEqual(ids(service.view().devices), [emulator.id, added.id]);
  assert.deepEqual(service.view().counts, { total: 1, running: 0, phones: 1 });
  assert.deepEqual(service.imagesInUse(), [image]);
  assert.throws(() => service.device(laterKind.id), { code: "DEVICE_NOT_FOUND" });
  assert.throws(() => service.permission({ kind: "session", id: "s1" }, laterKind.id), {
    code: "DEVICE_NOT_FOUND",
  });
  // Its creator sees nothing of it, and a grant of it resolves to nothing.
  service.registerGrants("agent", () => [{ deviceId: laterKind.id, manage: true }]);
  assert.deepEqual(service.devicesFor({ kind: "session", id: "s1" }), []);
  assert.deepEqual(service.devicesFor({ kind: "agent", id: "a1" }), []);
  assert.equal(service.isPhone(laterKind.id), false);
  await assert.rejects(service.startDevice(laterKind.id, { caller: owner }), {
    code: "DEVICE_NOT_FOUND",
  });
  // The sweep and removing every device pass it by.
  await service.startDevice(emulator.id, { caller: owner });
  await clock.advance(24 * 60 * 60 * 1000);
  await service.sweep();
  await clock.settle();
  await service.removeAll();
  assert.deepEqual(
    service.view().devices.map((device) => device.kind),
    ["phone"],
  );
  for (const log of [source.log, phones.log])
    assert.equal(
      log.some((entry) => entry.flat(2).includes(laterKind.id)),
      false,
    );
  assert.equal(JSON.stringify(keptRecord(read)), before);
});
