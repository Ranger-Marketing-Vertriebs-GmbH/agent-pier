import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { checkIos } from "../../server/features/device-bridges/client/ios/ios-channels.js";
import {
  checkPredicate,
  openInContainer,
} from "../../server/features/device-bridges/client/ios/ios-guards.js";

// What AgentPier may ask of a bridge's simulators (client/ios/ios-channels.js,
// ios-guards.js): typed values only, files only inside one app's container, and
// erase and delete only of simulators the bridge created.
const FOUND = "273E72B3-F994-4214-8E57-55DDDF660859";
const OWN = "EBC15B3C-7870-4715-8690-E13E2ACF7D8C";
const OFF = "0B7338CE-6CFE-4629-8222-3562814D409C";
const known = {
  [FOUND]: { udid: FOUND, state: "booted" },
  [OWN]: { udid: OWN, state: "shutdown" },
  [OFF]: { udid: OFF, state: "shutdown" },
};
const context = {
  simulator: async (udid) => known[udid] ?? null,
  owned: (udid) => udid === OWN,
};
const refusedWith = (code) => (error) => error?.code === code;

test("erase and delete need the bridge's own word that it created the simulator", async () => {
  for (const op of ["ios.erase", "ios.delete"]) {
    await assert.rejects(
      checkIos(op, { udid: FOUND }, context),
      refusedWith("DEVICE_SIMULATOR_NOT_OWNED"),
    );
    assert.deepEqual(await checkIos(op, { udid: OWN }, context), { udid: OWN });
  }
  // Boot and shutdown are for found simulators too.
  assert.deepEqual(await checkIos("ios.boot", { udid: FOUND }, context), { udid: FOUND });
});

test("a udid the tracker does not list is missing; one of the wrong shape is refused", async () => {
  await assert.rejects(
    checkIos("ios.boot", { udid: "11111111-2222-3333-4444-555555555555" }, context),
    refusedWith("DEVICE_SIMULATOR_MISSING"),
  );
  for (const udid of ["booted", "all", "../x", "273e72b3-f994-4214-8e57-55dddf660859", 7])
    await assert.rejects(
      checkIos("ios.shutdown", { udid }, context),
      refusedWith("DEVICE_BRIDGE_VERB_REFUSED"),
      String(udid),
    );
});

test("app, file and screen operations need a booted simulator", async () => {
  for (const [op, fields] of [
    ["ios.launch", { bundleId: "com.example.App" }],
    ["ios.openurl", { url: "https://example.com" }],
    ["ios.apps", {}],
    ["screenshot", {}],
    ["logs", { maxBytes: 1000 }],
  ])
    await assert.rejects(
      checkIos(op, { udid: OFF, ...fields }, context),
      refusedWith("DEVICE_NOT_RUNNING"),
      op,
    );
  // Crash reports are on the Mac, so a shut down simulator has them too.
  assert.equal(
    (await checkIos("crashes", { udid: OFF, maxBytes: 1000 }, context)).count,
    5,
  );
});

test("bundle ids, URLs, names and identifiers are checked", async () => {
  for (const bundleId of ["com.example.App; rm", "../x", "", "a".repeat(201), "a b"])
    await assert.rejects(
      checkIos("ios.launch", { udid: FOUND, bundleId }, context),
      refusedWith("DEVICE_BRIDGE_VERB_REFUSED"),
      bundleId,
    );
  for (const url of ["no-scheme", `https://x/${"a".repeat(2048)}`, "https://x/\n"])
    await assert.rejects(
      checkIos("ios.openurl", { udid: FOUND, url }, context),
      refusedWith("DEVICE_BRIDGE_VERB_REFUSED"),
    );
  assert.equal(
    (await checkIos("ios.openurl", { udid: FOUND, url: "myapp://open?x=1" }, context))
      .url,
    "myapp://open?x=1",
  );
  const create = {
    name: "AgentPier iPhone",
    deviceType: "com.apple.CoreSimulator.SimDeviceType.iPhone-17",
    runtime: "com.apple.CoreSimulator.SimRuntime.iOS-26-5",
  };
  assert.deepEqual(await checkIos("ios.create", create, context), create);
  for (const bad of [
    { name: "" },
    { name: "x".repeat(65) },
    { name: "a\nb" },
    { deviceType: "--set" },
    { runtime: "com.apple.CoreSimulator.SimRuntime.watchOS-26-5" },
  ])
    await assert.rejects(
      checkIos("ios.create", { ...create, ...bad }, context),
      refusedWith("DEVICE_BRIDGE_VERB_REFUSED"),
      JSON.stringify(bad),
    );
  await assert.rejects(
    checkIos("screenshot", { udid: FOUND, type: "gif" }, context),
    refusedWith("DEVICE_BRIDGE_VERB_REFUSED"),
  );
  await assert.rejects(
    checkIos("pull", { udid: FOUND, bundleId: "a.b", path: "x", maxBytes: 0 }, context),
    refusedWith("DEVICE_BRIDGE_VERB_REFUSED"),
  );
});

test("a predicate outside the grammar is refused", () => {
  for (const good of [
    'subsystem == "com.example.app"',
    'process == "My App" AND messageType == error',
    '(messageType == error OR messageType == fault) AND category == "network"',
  ])
    assert.equal(checkPredicate(good), good);
  assert.equal(checkPredicate(undefined), null);
  for (const bad of [
    'subsystem CONTAINS "x"',
    'eventMessage == "x"',
    'subsystem == "a" OR 1 == 1',
    'subsystem == "a\\" OR \\"b"',
    'subsystem == "a"; ls',
    "messageType == secret",
    '((subsystem == "a"))',
    'subsystem == "a" AND',
    `subsystem == "${"a".repeat(201)}"`,
    'subsystem == "a"\nprocess == "b"',
  ])
    assert.throws(
      () => checkPredicate(bad),
      refusedWith("DEVICE_BRIDGE_VERB_REFUSED"),
      bad,
    );
  assert.throws(() => checkPredicate('subsystem == "a"'.repeat(200)));
});

test("a container path with .., through a link or to a folder is refused", (t) => {
  const dir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "ios-guards-")));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const container = path.join(dir, "container");
  const elsewhere = path.join(dir, "elsewhere");
  fs.mkdirSync(path.join(container, "Documents"), { recursive: true });
  fs.mkdirSync(elsewhere);
  fs.writeFileSync(path.join(elsewhere, "secret.txt"), "the owner's");
  fs.symlinkSync(elsewhere, path.join(container, "Linked"));
  fs.symlinkSync(
    path.join(elsewhere, "secret.txt"),
    path.join(container, "Documents", "file-link"),
  );
  const outside = refusedWith("DEVICE_PATH_OUTSIDE");
  for (const devicePath of [
    "../elsewhere/secret.txt",
    "Documents/../../elsewhere/secret.txt",
    "Linked/secret.txt",
    "Documents/file-link",
    "Documents/",
    "/",
    "",
    "a\u0000b",
  ]) {
    assert.throws(
      () => openInContainer(container, devicePath),
      (error) => ["DEVICE_PATH_OUTSIDE", "DEVICE_FILE_NOT_FOUND"].includes(error?.code),
    );
    assert.throws(
      () => openInContainer(container, devicePath, { write: true }),
      outside,
      devicePath,
    );
  }
  // Nothing was written through the links.
  assert.equal(
    fs.readFileSync(path.join(elsewhere, "secret.txt"), "utf8"),
    "the owner's",
  );
  assert.deepEqual(fs.readdirSync(elsewhere), ["secret.txt"]);
  // A leading slash is the container's root; missing folders are made for a write.
  const made = openInContainer(container, "/Documents/new/notes.txt", { write: true });
  fs.writeSync(made.fd, "hi");
  fs.closeSync(made.fd);
  assert.equal(
    fs.readFileSync(path.join(container, "Documents", "new", "notes.txt"), "utf8"),
    "hi",
  );
  const read = openInContainer(container, "Documents/new/notes.txt");
  assert.equal(read.size, 2);
  fs.closeSync(read.fd);
  assert.throws(
    () => openInContainer(container, "Documents/none.txt"),
    refusedWith("DEVICE_FILE_NOT_FOUND"),
  );
  assert.throws(
    () => openInContainer(container, "Documents/new"),
    refusedWith("DEVICE_FILE_NOT_FOUND"),
  );
});
