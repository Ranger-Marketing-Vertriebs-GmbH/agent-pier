import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import {
  buildModClient,
  clientFile,
  exampleClientFile,
} from "../../scripts/build-mod-client.mjs";

test("the committed mod client library is built from mod-rpc.js and client-part.js", () => {
  assert.equal(
    fs.readFileSync(clientFile, "utf8"),
    buildModClient(),
    "run node scripts/build-mod-client.mjs and commit the result",
  );
});

test("the reminder example carries the same client library, byte for byte", () => {
  const copy = new URL(
    "../../docs/mods/examples/reminders/agentpier-mod.mjs",
    import.meta.url,
  );
  assert.ok(exampleClientFile.href === copy.href);
  assert.ok(
    fs.readFileSync(copy).equals(fs.readFileSync(clientFile)),
    "run node scripts/build-mod-client.mjs and commit the result",
  );
});
