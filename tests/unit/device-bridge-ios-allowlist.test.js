import test from "node:test";
import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { checkIos } from "../../server/features/device-bridges/client/ios/ios-channels.js";
import { CreatedSimulators } from "../../server/features/device-bridges/client/ios/created.js";
import {
  checkBundleId,
  checkDevicePath,
  checkIphoneUdid,
  checkLast,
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
  appsAllowed: () => true,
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
  for (const bundleId of [
    "com.example.App; rm",
    "../x",
    "",
    "a".repeat(201),
    "a b",
    "-com.example",
    ".hidden",
  ])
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
    { name: "-rf" },
    { name: " leading space" },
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
  const outside = refusedWith("DEVICE_CONTAINER_PATH_INVALID");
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
      (error) =>
        ["DEVICE_CONTAINER_PATH_INVALID", "DEVICE_FILE_NOT_FOUND"].includes(error?.code),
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

function containerFixture(t) {
  const dir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "ios-guards-")));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const container = path.join(dir, "container");
  const elsewhere = path.join(dir, "elsewhere");
  fs.mkdirSync(path.join(container, "Documents"), { recursive: true });
  fs.mkdirSync(elsewhere);
  const secret = path.join(elsewhere, "secret.txt");
  fs.writeFileSync(secret, "the owner's");
  return { dir, container, elsewhere, secret };
}

test("a hard link in the container to a file outside is neither read nor overwritten", (t) => {
  const { container, secret } = containerFixture(t);
  fs.linkSync(secret, path.join(container, "Documents", "hard.txt"));
  assert.throws(
    () => openInContainer(container, "Documents/hard.txt"),
    refusedWith("DEVICE_CONTAINER_PATH_INVALID"),
  );
  assert.throws(
    () => openInContainer(container, "Documents/hard.txt", { write: true }),
    refusedWith("DEVICE_CONTAINER_PATH_INVALID"),
  );
  // Not emptied by the refused write.
  assert.equal(fs.readFileSync(secret, "utf8"), "the owner's");
});

test("a write empties an existing file only after it was checked", (t) => {
  const { container } = containerFixture(t);
  const file = path.join(container, "Documents", "old.txt");
  fs.writeFileSync(file, "old content");
  const opened = openInContainer(container, "Documents/old.txt", { write: true });
  fs.writeSync(opened.fd, "new");
  fs.closeSync(opened.fd);
  assert.equal(fs.readFileSync(file, "utf8"), "new");
});

test("a folder swapped for a link after the walk is refused, and nothing is left outside", (t) => {
  const { container, elsewhere, secret } = containerFixture(t);
  const swap = () => {
    fs.rmSync(path.join(container, "Documents"), { recursive: true });
    fs.symlinkSync(elsewhere, path.join(container, "Documents"));
  };
  assert.throws(
    () => openInContainer(container, "Documents/secret.txt", { beforeOpen: swap }),
    refusedWith("DEVICE_CONTAINER_PATH_INVALID"),
  );
  fs.rmSync(path.join(container, "Documents"));
  fs.mkdirSync(path.join(container, "Documents"));
  assert.throws(
    () =>
      openInContainer(container, "Documents/new.txt", { write: true, beforeOpen: swap }),
    refusedWith("DEVICE_CONTAINER_PATH_INVALID"),
  );
  assert.deepEqual(fs.readdirSync(elsewhere), ["secret.txt"]);
  fs.rmSync(path.join(container, "Documents"));
  fs.mkdirSync(path.join(container, "Documents"));
  assert.throws(
    () =>
      openInContainer(container, "Documents/secret.txt", {
        write: true,
        beforeOpen: swap,
      }),
    refusedWith("DEVICE_CONTAINER_PATH_INVALID"),
  );
  assert.equal(fs.readFileSync(secret, "utf8"), "the owner's");
});

test("a FIFO in the container is refused at once, for reading and writing", (t) => {
  const { container } = containerFixture(t);
  execFileSync("mkfifo", [path.join(container, "Documents", "pipe")]);
  // In a child process: a blocking open would hang it, not the test runner.
  const guards = new URL(
    "../../server/features/device-bridges/client/ios/ios-guards.js",
    import.meta.url,
  ).href;
  const script = `
    const { openInContainer } = await import(${JSON.stringify(guards)});
    const codes = [];
    for (const write of [false, true]) {
      try { openInContainer(${JSON.stringify(container)}, "Documents/pipe", { write }); codes.push("opened"); }
      catch (error) { codes.push(error.code); }
    }
    console.log(codes.join(","));`;
  const child = spawnSync(process.execPath, ["--input-type=module", "-e", script], {
    timeout: 10_000,
    encoding: "utf8",
  });
  assert.equal(child.signal, null, "the open blocked");
  assert.equal(
    child.stdout.trim(),
    "DEVICE_FILE_NOT_FOUND,DEVICE_CONTAINER_PATH_INVALID",
    child.stderr,
  );
});

test("without the owner's consent on the Mac, nothing is put on a simulator: no install, no push", async () => {
  const off = { ...context, appsAllowed: () => false };
  await assert.rejects(
    checkIos("ios.install", { udid: FOUND, blob: "a".repeat(64) }, off),
    refusedWith("DEVICE_BRIDGE_SIMULATOR_APPS_OFF"),
  );
  await assert.rejects(
    checkIos(
      "ios.push",
      { udid: FOUND, bundleId: "com.example.App", path: "/x", blob: "a".repeat(64) },
      off,
    ),
    refusedWith("DEVICE_BRIDGE_SIMULATOR_APPS_OFF"),
  );
  // Launching what is installed is no boundary (WDA can launch any app), so it,
  // an app's own URL scheme and pulling a file stay allowed.
  assert.equal(
    (await checkIos("ios.launch", { udid: FOUND, bundleId: "com.example.App" }, off))
      .bundleId,
    "com.example.App",
  );
  assert.equal(
    (await checkIos("ios.openurl", { udid: FOUND, url: "myapp://open" }, off)).url,
    "myapp://open",
  );
  assert.equal(
    (
      await checkIos(
        "pull",
        { udid: FOUND, bundleId: "com.example.App", path: "/x", maxBytes: 10 },
        off,
      )
    ).bundleId,
    "com.example.App",
  );
});

test("the created list is the bridge's own record: a change to the file while it runs counts for nothing", (t) => {
  const dir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "ios-created-")));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const file = path.join(dir, "ios", "created.json");
  const created = new CreatedSimulators(file);
  created.add(OWN);
  // Another program of the owner's user (a simulator app) adds the owner's own.
  fs.writeFileSync(file, JSON.stringify({ udids: [OWN, FOUND] }));
  assert.equal(created.has(FOUND), false);
  created.remove(OWN);
  assert.deepEqual(JSON.parse(fs.readFileSync(file, "utf8")).udids, []);
  assert.equal((fs.statSync(file).mode & 0o777).toString(8), "600");
  assert.equal((fs.statSync(path.dirname(file)).mode & 0o777).toString(8), "700");
});

test("logs reach back a day at most", () => {
  for (const last of ["15m", "1d", "24h", "1440m", "86400s", "30s"])
    assert.equal(checkLast(last), last);
  for (const last of ["2d", "25h", "1441m", "86401s", "9999d", "0m", "1w", "15"])
    assert.throws(() => checkLast(last), refusedWith("DEVICE_BRIDGE_VERB_REFUSED"), last);
});

test("openurl takes http, https and an app's own scheme, never file:", async () => {
  for (const url of ["https://example.com", "http://x", "myapp://open", "fb123://x"])
    assert.equal((await checkIos("ios.openurl", { udid: FOUND, url }, context)).url, url);
  for (const url of [
    "file:///etc/passwd",
    "FILE:///x",
    "data:text/html,x",
    "javascript:alert(1)",
    "about:blank",
  ])
    await assert.rejects(
      checkIos("ios.openurl", { udid: FOUND, url }, context),
      refusedWith("DEVICE_BRIDGE_VERB_REFUSED"),
      url,
    );
});

test("an iPhone container path is relative, without .., a leading - or a control character", () => {
  assert.equal(checkDevicePath("Documents/a.txt"), "Documents/a.txt");
  // A leading / is the container's root.
  assert.equal(checkDevicePath("/Library/Caches/x.db"), "Library/Caches/x.db");
  assert.equal(checkDevicePath("Documents//a b-c.txt"), "Documents/a b-c.txt");
  assert.equal(checkDevicePath("é".repeat(512)), "é".repeat(512));
  for (const bad of [
    "",
    "/",
    "..",
    "../a",
    "Documents/../../a",
    "./a",
    "-a",
    "Documents/-r",
    "Documents/",
    "a\u0000b",
    "a\nb",
    "a\u007fb",
    "é".repeat(513),
    7,
    null,
    ["a"],
  ])
    assert.throws(
      () => checkDevicePath(bad),
      refusedWith("DEVICE_CONTAINER_PATH_INVALID"),
      JSON.stringify(bad),
    );
});

test("an iPhone udid is a hardware UDID, never a simulator's", () => {
  for (const udid of ["00008150-001234560A38801C", "a".repeat(40)])
    assert.equal(checkIphoneUdid(udid), udid);
  for (const udid of [FOUND, "00008150-001234560a38801c", "A".repeat(40), "", 7])
    assert.throws(() => checkIphoneUdid(udid), refusedWith("DEVICE_BRIDGE_VERB_REFUSED"));
});

test("AgentPier's iPhone runners are no bundle id AgentPier may name", () => {
  for (const id of [
    "dev.agentpier.wda.abcde12345.xctrunner",
    "dev.agentpier.wda.abcde12345",
    "DEV.AGENTPIER.WDA.X",
    "dev.agentpier.wda",
    "com.facebook.WebDriverAgentRunner.xctrunner",
  ])
    assert.throws(() => checkBundleId(id), refusedWith("DEVICE_BRIDGE_VERB_REFUSED"), id);
  for (const id of ["dev.agentpier.wdafoo", "dev.agentpier.app", "com.example.Demo"])
    assert.equal(checkBundleId(id), id);
});
