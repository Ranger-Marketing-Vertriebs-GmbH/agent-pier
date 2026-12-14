import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import { buildModClient, clientFile } from "../../scripts/build-mod-client.mjs";

test("the committed mod client library is built from mod-rpc.js and client-part.js", () => {
  assert.equal(
    fs.readFileSync(clientFile, "utf8"),
    buildModClient(),
    "run node scripts/build-mod-client.mjs and commit the result",
  );
});
