import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { settleEarlierInstall } from "../../server/application/earlier-installs.js";

// Removing a tool's old CLI binding can install a skill copy, which imports the accounts'
// extensions: those with an earlier sandboxed session must be marked by then.
test("earlier sandboxed accounts are marked before the old tool bindings go", async (t) => {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), "earlier-"));
  t.after(() => fs.rmSync(directory, { recursive: true, force: true }));
  fs.writeFileSync(path.join(directory, "s1.json"), "{}");
  const account = { id: "boxed" };
  const seen = [];
  await settleEarlierInstall({
    accounts: { accounts: [account], profile: () => directory, save: () => {} },
    sessions: {
      directory,
      metadata: async (id) => ({
        id,
        createdAt: "2026-01-01",
        accountId: "boxed",
        sandbox: { profile: "mine" },
      }),
    },
    mcpServers: {
      managed: { byTool: () => void seen.push(Boolean(account.sandboxedAt)) },
    },
  });
  assert.ok(seen.length);
  assert.ok(seen.every(Boolean));
});
