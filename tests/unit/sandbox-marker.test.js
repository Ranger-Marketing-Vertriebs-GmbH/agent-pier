import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { markSandboxed } from "../../server/features/accounts/sandbox-marker.js";

test("a folder that cannot be read is named when the account is marked", (t) => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "agentpier-marker-"));
  const providers = path.join(root, "providers");
  t.after(() => {
    fs.chmodSync(providers, 0o700);
    fs.rmSync(root, { recursive: true, force: true });
  });
  fs.mkdirSync(providers);
  fs.symlinkSync("/elsewhere", path.join(root, "cache"));
  fs.chmodSync(providers, 0);
  if (process.getuid?.() === 0) return t.skip("root reads every folder");
  const account = { id: "a" };
  const warnings = [];
  const accounts = { accounts: [account], profile: () => root, save: () => {} };
  markSandboxed(accounts, "a", { log: { warn: (text) => warnings.push(text) } });
  assert.deepEqual(account.ownLinks, { cache: "/elsewhere" });
  assert.equal(warnings.length, 1);
  assert.match(warnings[0], /account a .*providers cannot be read \(EACCES\)/);
});

test("an account without a profile folder is marked without a warning", () => {
  const account = { id: "a" };
  const accounts = {
    accounts: [account],
    profile: () => path.join(os.tmpdir(), "agentpier-no-such-profile"),
    save: () => {},
  };
  const warn = () => assert.fail("nothing to warn about");
  markSandboxed(accounts, "a", { log: { warn } });
  assert.ok(account.sandboxedAt);
});
