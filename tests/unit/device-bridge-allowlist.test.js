import test from "node:test";
import assert from "node:assert/strict";
import { checkArgs } from "../../server/features/device-bridges/client/adb-channels.js";

// What AgentPier may have a device bridge run (client/adb-channels.js): commands on
// the phone, and files AgentPier sent as blobs. Nothing that reads or changes the
// bridge computer.
const sha = "a".repeat(64);
const refused = (args) =>
  assert.throws(
    () => checkArgs(args),
    { code: "DEVICE_BRIDGE_VERB_REFUSED" },
    JSON.stringify(args),
  );

test("shell, exec-out, a push of a blob and an install of a blob are allowed", () => {
  assert.deepEqual(checkArgs(["shell", "input tap 1 2"]).blob, null);
  assert.deepEqual(checkArgs(["exec-out", "screencap", "-p"]).blob, null);
  assert.deepEqual(checkArgs(["push", `blob:${sha}:notes.txt`, "/sdcard/"]).blob, {
    sha256: sha,
    name: "notes.txt",
    at: 1,
  });
  assert.deepEqual(checkArgs(["install", "-r", `blob:${sha}:app.apk`]).blob, {
    sha256: sha,
    name: "app.apk",
    at: 2,
  });
  assert.equal(checkArgs(["install", `blob:${sha}`]).blob.name, sha);
  // A name of the caller's own, spaces and umlauts included.
  assert.equal(
    checkArgs(["push", `blob:${sha}:my notes ü.txt`, "/sdcard/"]).blob.name,
    "my notes ü.txt",
  );
});

test("pull, forward, reverse, root, disable-verity, emu and a push from a path of the bridge computer are refused", () => {
  for (const args of [
    ["pull", "/sdcard/x", "/tmp/x"],
    ["forward", "tcp:1234", "tcp:1234"],
    ["reverse", "tcp:1234", "tcp:1234"],
    ["root"],
    ["disable-verity"],
    ["emu", "kill"],
    ["push", "/etc/passwd", "/sdcard/"],
    ["push", `blob:${sha}`, "relative/path"],
    ["push", `blob:${sha}:../../x`, "/sdcard/"],
    ["push", `blob:${sha}:..`, "/sdcard/"],
    ["push", `blob:${sha}:a\nb`, "/sdcard/"],
    ["install", "/Users/ann/app.apk"],
    ["install", "-g", `blob:${sha}`],
    ["shell"],
    ["kill-server"],
    ["-s", "other", "shell", "id"],
    ["connect", "10.0.0.2:5555"],
    ["shell", "x\0y"],
    [],
    "shell id",
  ])
    refused(args);
});
