import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import test from "node:test";
import { capture } from "../../server/features/operations/snapshot.js";
import { ensureAccessKey } from "../../server/features/ssh/vault-access-key.js";

test("backups capture nothing of the vault access key", (t) => {
  const dataDir = fs.realpathSync(fs.mkdtempSync("/tmp/apv-"));
  t.after(() => fs.rmSync(dataDir, { recursive: true, force: true }));
  const key = ensureAccessKey(dataDir);
  fs.writeFileSync(path.join(dataDir, "preferences.json"), "{}");
  for (const withCredentials of [false, true]) {
    const snapshot = capture({ dataDir, includeHistory: true, withCredentials });
    const members = [...snapshot.files, ...snapshot.credentials];
    assert.ok(members.length > 0);
    assert.deepEqual(
      members.filter((member) => member.path.includes("vault-access")),
      [],
    );
    assert.ok(!JSON.stringify(members).includes(key));
  }
});
