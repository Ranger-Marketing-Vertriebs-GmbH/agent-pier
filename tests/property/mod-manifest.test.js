import test from "node:test";
import assert from "node:assert/strict";
import fc from "fast-check";
import {
  MOD_PERMISSIONS,
  manifestWidening,
  parseManifest,
} from "../../server/features/mods/mod-manifest.js";

const lower = "abcdefghijklmnopqrstuvwxyz".split("");
const idChars = [...lower, ..."0123456789-".split("")];
const modId = fc
  .tuple(
    fc.constantFrom(...lower),
    fc.array(fc.constantFrom(...idChars), { minLength: 1, maxLength: 30 }),
  )
  .map(([first, rest]) => first + rest.join(""));
const toolName = fc
  .tuple(
    fc.constantFrom(...lower),
    fc.array(fc.constantFrom(...lower, "_", "0"), { maxLength: 40 }),
  )
  .map(([first, rest]) => first + rest.join(""));
const tool = fc.record({
  name: toolName,
  description: fc.string({ maxLength: 100 }),
  inputSchema: fc.constant({ type: "object" }),
  readOnly: fc.boolean(),
});
const manifest = fc
  .record({
    id: modId,
    name: fc.string({ minLength: 1, maxLength: 60 }),
    version: fc.tuple(fc.nat(99), fc.nat(99), fc.nat(99)).map((parts) => parts.join(".")),
    description: fc.string({ maxLength: 200 }),
    author: fc.string({ maxLength: 100 }),
    apiVersion: fc.constant(1),
    appliesTo: fc.oneof(
      fc.constant("all"),
      fc.uniqueArray(fc.constantFrom("claude", "codex", "gemini"), {
        minLength: 1,
        maxLength: 3,
      }),
    ),
    permissions: fc.uniqueArray(fc.constantFrom(...MOD_PERMISSIONS)),
    server: fc.constant("server.js"),
    tools: fc.uniqueArray(tool, { selector: (item) => item.name, maxLength: 5 }),
  })
  .map((m) => ({
    ...m,
    permissions: m.tools.length
      ? [...new Set([...m.permissions, "tools"])]
      : m.permissions,
  }));

test("parsing a parsed manifest changes nothing", () => {
  fc.assert(
    fc.property(manifest, (x) => {
      const once = parseManifest(x);
      assert.deepEqual(parseManifest(once), once);
    }),
  );
});

test("a manifest never widens itself", () => {
  fc.assert(
    fc.property(manifest, (x) => {
      const parsed = parseManifest(x);
      assert.deepEqual(manifestWidening(parsed, parsed), []);
    }),
  );
});
