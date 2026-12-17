import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { cliDriver } from "../../server/features/clis/drivers.js";

test("Claude grants only the session folder without persisting trust on launch or reload", (t) => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "claude-attachment-trust-"));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const profile = path.join(root, "profile");
  fs.mkdirSync(profile);
  const directory = path.join(root, 'Agent "Pier"', "chat-attachments", "a1", "s1");
  fs.mkdirSync(directory, { recursive: true });
  const original = JSON.stringify({
    projects: { "/other": { hasTrustDialogAccepted: true } },
  });
  for (const env of [{ HOME: root }, { HOME: root, CLAUDE_CONFIG_DIR: profile }]) {
    const file = path.join(env.CLAUDE_CONFIG_DIR || root, ".claude.json");
    fs.writeFileSync(file, original);
    for (const reload of [false, true]) {
      const launch = { args: ["--permission-mode", "auto"], env };
      assert.equal(
        cliDriver("claude").grantDirectory(launch, directory, {
          reload,
          ensure: () => true,
        }),
        true,
      );
      assert.deepEqual(launch.args.slice(0, -1), [
        "--permission-mode",
        "auto",
        "--settings",
      ]);
      assert.deepEqual(JSON.parse(launch.args.at(-1)), {
        permissions: { additionalDirectories: [directory] },
      });
      assert.equal(fs.readFileSync(file, "utf8"), original);
    }
  }
});
