import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { helper, lockOf, sources } from "../../scripts/build-android-helper.mjs";
import {
  HELPER_FILE,
  HELPER_LIMITS,
  HELPER_PROTOCOL,
} from "../../server/features/devices/overview-helper.js";

// The overview helper is committed as a built file (scripts/build-android-helper.mjs).
// Without Java, this says that the file is the one its lock names and that no source
// changed since it was built; CI builds it anew and compares (`--check`).
const root = path.resolve(import.meta.dirname, "../..");
const source = fs.readFileSync(
  path.join(root, helper.source, "dev/agentpier/overview/Overview.java"),
  "utf8",
);

test("the committed helper is the file its lock names, built from these sources", () => {
  assert.equal(HELPER_FILE, path.join(root, helper.output));
  const lock = JSON.parse(fs.readFileSync(path.join(root, helper.lock), "utf8"));
  assert.deepEqual(
    lock,
    lockOf(root, HELPER_FILE, lock.builtWith),
    "run node scripts/build-android-helper.mjs after changing android-helper/",
  );
  // The compiler that built the file is on record, for a build that differs.
  assert.match(lock.builtWith, /^javac 21\.\d+/);
  assert.deepEqual(sources(path.join(root, helper.source)), [
    "dev/agentpier/overview/Overview.java",
  ]);
  // A dex file, as `app_process` takes it.
  assert.equal(fs.readFileSync(HELPER_FILE).subarray(0, 4).toString("latin1"), "dex\n");
});

test("the helper's source and the server agree on the protocol and its bounds", () => {
  const constant = (name) =>
    new RegExp(`static final (?:int|long) ${name} = ([^;]+);`).exec(source)?.[1];
  assert.equal(constant("PROTOCOL"), String(HELPER_PROTOCOL));
  assert.equal(constant("MAX_NODES"), String(HELPER_LIMITS.nodes));
  assert.equal(constant("MAX_TEXT"), String(HELPER_LIMITS.text));
  assert.equal(constant("MAX_QUIET_MS"), String(HELPER_LIMITS.quietMs));
  assert.equal(constant("MAX_WAIT_MS"), String(HELPER_LIMITS.maxMs));
  // The helper stops at that many characters and may finish the node it is at; a
  // character is at most three bytes.
  assert.equal(constant("MAX_CHARS"), "1 << 20");
  assert.ok(3 * (2 ** 20 + 65536) <= HELPER_LIMITS.bytes);
});
