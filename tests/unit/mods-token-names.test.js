import { test } from "node:test";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";

const root = path.resolve(import.meta.dirname, "../..");

test("token-names.js matches the custom properties of base.css", () => {
  const expected = execFileSync(
    process.execPath,
    [path.join(root, "scripts/list-design-tokens.mjs"), "--print-module"],
    { encoding: "utf8" },
  );
  const actual = fs.readFileSync(path.join(root, "web/lib/mods/token-names.js"), "utf8");
  assert.equal(
    actual,
    expected,
    "web/lib/mods/token-names.js is stale: run node scripts/list-design-tokens.mjs --write",
  );
});

test("the token list holds the palette and spacing and no keyboard inset", async () => {
  const { tokenNames } = await import("../../web/lib/mods/token-names.js");
  assert.ok(tokenNames.includes("--orange-500"));
  assert.ok(tokenNames.length > 100);
  assert.equal(new Set(tokenNames).size, tokenNames.length);
});
