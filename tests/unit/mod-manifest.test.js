import test from "node:test";
import assert from "node:assert/strict";
import {
  MOD_API_VERSION,
  MOD_PERMISSIONS,
  exposedToolName,
  manifestWidening,
  parseManifest,
} from "../../server/features/mods/mod-manifest.js";

const valid = {
  id: "reminders",
  name: "Reminders",
  version: "1.0.0",
  description: "Set reminders",
  author: "Ada",
  apiVersion: 1,
  appliesTo: "all",
  server: "server.js",
  permissions: ["storage", "tools"],
  tools: [
    {
      name: "set",
      description: "Set a reminder",
      inputSchema: { type: "object" },
      readOnly: false,
    },
  ],
};

test("constants", () => {
  assert.equal(MOD_API_VERSION, 1);
  assert.deepEqual(MOD_PERMISSIONS, [
    "notify",
    "sessions.read",
    "sessions.send",
    "sessions.start",
    "storage",
    "tools",
  ]);
});

test("accepts a minimal server mod", () => {
  const m = parseManifest({
    id: "reminders",
    name: "Reminders",
    version: "1.0.0",
    apiVersion: 1,
    server: "server.js",
    permissions: ["storage", "tools"],
    tools: [
      { name: "set", description: "Set a reminder", inputSchema: { type: "object" } },
    ],
  });
  assert.equal(m.appliesTo, "all");
  assert.equal(m.tools[0].readOnly, false);
  assert.equal(m.author, "");
  assert.equal(m.description, "");
});

test("rejects unknown fields, permissions, api versions and bad ids", () => {
  for (const bad of [
    { web: "web.js" },
    { permissions: ["secrets"] },
    { apiVersion: 2 },
    { id: "Bad_Id" },
    { server: "../x.js" },
    { server: "a/../x.js" },
    { server: "/abs.js" },
    { server: "x.txt" },
    { version: "1.0" },
    { tools: [{ name: "set" }], permissions: [] },
    { permissions: ["storage"] },
    { server: null },
    { tools: [{ name: "Bad", description: "d", inputSchema: { type: "object" } }] },
    { tools: [{ name: "set", description: "d", inputSchema: { type: "string" } }] },
    { name: "x".repeat(61) },
    { description: "x".repeat(501) },
    { author: "x".repeat(101) },
  ]) {
    assert.throws(() => parseManifest({ ...valid, ...bad }), {
      code: "MOD_MANIFEST_INVALID",
      status: 400,
    });
  }
});

test("rejects too many tools and oversized schemas, reports issues", () => {
  const tool = (name) => ({ name, description: "d", inputSchema: { type: "object" } });
  assert.throws(
    () =>
      parseManifest({
        ...valid,
        tools: Array.from({ length: 51 }, (_, i) => tool(`t${i}`)),
      }),
    { code: "MOD_MANIFEST_INVALID" },
  );
  const big = { type: "object", description: "x".repeat(17 * 1024) };
  assert.throws(
    () => parseManifest({ ...valid, tools: [{ ...tool("a"), inputSchema: big }] }),
    { code: "MOD_MANIFEST_INVALID" },
  );
  try {
    parseManifest({ ...valid, apiVersion: 2 });
    assert.fail("expected throw");
  } catch (error) {
    assert.ok(Array.isArray(error.issues) && error.issues.length > 0);
    assert.equal(typeof error.issues[0], "string");
  }
  assert.throws(() => parseManifest(null), { code: "MOD_MANIFEST_INVALID" });
});

test("accepts a list of CLI ids in appliesTo and rejects an empty list", () => {
  assert.deepEqual(
    parseManifest({ ...valid, appliesTo: ["claude", "codex"] }).appliesTo,
    ["claude", "codex"],
  );
  assert.throws(() => parseManifest({ ...valid, appliesTo: [] }), {
    code: "MOD_MANIFEST_INVALID",
  });
});

test("widening lists only what was added", () => {
  assert.deepEqual(manifestWidening(null, valid), ["new"]);
  assert.deepEqual(
    manifestWidening(valid, { ...valid, permissions: [...valid.permissions, "notify"] }),
    ["permission:notify"],
  );
  assert.deepEqual(manifestWidening(valid, { ...valid, permissions: ["tools"] }), []);
  assert.deepEqual(
    manifestWidening(valid, {
      ...valid,
      tools: [...valid.tools, { ...valid.tools[0], name: "list" }],
    }),
    ["tool:list"],
  );
});

test("exposed tool names", () =>
  assert.equal(exposedToolName("web-watch", "add_page"), "mod__web_watch__add_page"));

test("ids with -- and tool names with __ are refused, so exposed names stay unique", () => {
  const tool = (name) => ({ name, description: "d", inputSchema: { type: "object" } });
  for (const bad of [
    { id: "foo--bar" },
    { id: "a---b" },
    { tools: [tool("bar__baz")] },
    { tools: [tool("a___b")] },
  ])
    assert.throws(() => parseManifest({ ...valid, ...bad }), {
      code: "MOD_MANIFEST_INVALID",
    });
  assert.equal(parseManifest({ ...valid, id: "foo-bar" }).id, "foo-bar");
  assert.equal(
    parseManifest({ ...valid, tools: [tool("bar_baz")] }).tools[0].name,
    "bar_baz",
  );
});

test("a tool schema with top-level composition keywords is refused", () => {
  for (const keyword of [
    "anyOf",
    "oneOf",
    "allOf",
    "patternProperties",
    "propertyNames",
  ]) {
    const inputSchema = {
      type: "object",
      [keyword]: keyword === "propertyNames" ? {} : [],
    };
    try {
      parseManifest({ ...valid, tools: [{ ...valid.tools[0], inputSchema }] });
      assert.fail(`${keyword} was accepted`);
    } catch (error) {
      assert.equal(error.code, "MOD_MANIFEST_INVALID");
      assert.ok(
        error.issues.some((issue) => issue.includes(keyword)),
        error.issues[0],
      );
    }
  }
  const nested = {
    type: "object",
    properties: { when: { anyOf: [{ type: "string" }, { type: "number" }] } },
  };
  assert.ok(
    parseManifest({ ...valid, tools: [{ ...valid.tools[0], inputSchema: nested }] }),
  );
});
