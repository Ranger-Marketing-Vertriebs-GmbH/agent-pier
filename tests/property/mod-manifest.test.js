import test from "node:test";
import assert from "node:assert/strict";
import fc from "fast-check";
import {
  MOD_PERMISSIONS,
  exposedToolName,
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
  .map(([first, rest]) => first + rest.join(""))
  .filter((id) => !id.includes("--"));
const toolName = fc
  .tuple(
    fc.constantFrom(...lower),
    fc.array(fc.constantFrom(...lower, "_", "0"), { maxLength: 40 }),
  )
  .map(([first, rest]) => first + rest.join(""))
  .filter((name) => !name.includes("__"));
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
    web: fc.option(fc.constantFrom("web/main.mjs", "web/a/b.js"), { nil: null }),
    tools: fc.uniqueArray(tool, { selector: (item) => item.name, maxLength: 5 }),
    hooks: fc.uniqueArray(
      fc.record({
        point: fc.constantFrom(
          "session.turnFinished",
          "run.finished",
          "notification.beforeSend",
        ),
        version: fc.integer({ min: 1, max: 5 }),
      }),
      { selector: (item) => item.point },
    ),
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

test("widening reports web:new exactly when only the next manifest has a web part", () => {
  fc.assert(
    fc.property(manifest, manifest, (a, b) => {
      const previous = parseManifest(a);
      const next = parseManifest(b);
      const gained = manifestWidening(previous, next).includes("web:new");
      assert.equal(gained, Boolean(next.web) && !previous.web);
    }),
  );
});

test("two different (mod id, tool name) pairs never share an exposed name", () => {
  fc.assert(
    fc.property(modId, toolName, modId, toolName, (idA, toolA, idB, toolB) => {
      fc.pre(idA !== idB || toolA !== toolB);
      assert.notEqual(exposedToolName(idA, toolA), exposedToolName(idB, toolB));
    }),
  );
});

test("an id with -- or a tool name with __ is refused", () => {
  fc.assert(
    fc.property(modId, modId, (left, right) => {
      assert.throws(() => parseManifest({ ...base, id: `${left}--${right}` }), {
        code: "MOD_MANIFEST_INVALID",
      });
    }),
  );
  fc.assert(
    fc.property(toolName, toolName, (left, right) => {
      const name = `${left}__${right}`;
      fc.pre(name.length <= 41);
      assert.throws(
        () =>
          parseManifest({
            ...base,
            permissions: ["tools"],
            tools: [{ name, description: "", inputSchema: { type: "object" } }],
          }),
        { code: "MOD_MANIFEST_INVALID" },
      );
    }),
  );
});

const base = {
  id: "demo",
  name: "Demo",
  version: "1.0.0",
  apiVersion: 1,
  server: "server.js",
};

test("hooks round-trip and widening names exactly the new points", () => {
  fc.assert(
    fc.property(manifest, manifest, (a, b) => {
      const previous = parseManifest(a);
      const next = parseManifest(b);
      assert.deepEqual(
        JSON.parse(JSON.stringify(next.hooks)),
        JSON.parse(JSON.stringify(b.hooks)),
      );
      const known = new Set(previous.hooks.map((hook) => hook.point));
      const expected = next.hooks
        .filter((hook) => !known.has(hook.point))
        .map((hook) => `hook:${hook.point}`);
      const got = manifestWidening(previous, next).filter((x) => x.startsWith("hook:"));
      assert.deepEqual(got, expected);
    }),
  );
});
