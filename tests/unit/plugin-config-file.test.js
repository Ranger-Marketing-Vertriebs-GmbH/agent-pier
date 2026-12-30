import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { configFile } from "../../server/features/plugins/plugin-schema.js";
import { serverMessages } from "../../server/lib/i18n/de.js";

test("a plugin setting that is no list is refused in both OpenCode formats", (t) => {
  const root = fs.realpathSync(
    fs.mkdtempSync(path.join(os.tmpdir(), "agentpier-plugins-")),
  );
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const file = path.join(root, "opencode.json");
  for (const key of ["plugin", "plugins"]) {
    for (const value of ["a-package", { a: 1 }, null]) {
      fs.writeFileSync(file, JSON.stringify({ [key]: value }));
      assert.throws(() => configFile(file, root), {
        message: serverMessages.plugins.invalidExistingConfig,
        status: 409,
      });
    }
    fs.writeFileSync(file, JSON.stringify({ [key]: ["a-package"] }));
    assert.deepEqual(configFile(file, root).data, { [key]: ["a-package"] });
  }
});
