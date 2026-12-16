import test from "node:test";
import assert from "node:assert/strict";
import {
  MOD_API_VERSION,
  MOD_PERMISSIONS,
  exposedToolName,
  manifestWidening,
  parseManifest,
  webRootOf,
  reservedIdIssue,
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
    "routes",
    "live",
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

test("the reserved id docs still parses, so a mod that has it keeps working", () => {
  assert.equal(parseManifest({ ...valid, id: "docs" }).id, "docs");
  assert.equal(reservedIdIssue("docs"), "id: is reserved");
  assert.equal(reservedIdIssue("docs-helper"), null);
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

const webBase = {
  id: "demo",
  name: "Demo",
  version: "1.0.0",
  apiVersion: 1,
  server: "server.js",
};

test("accepts a web entry under web/ and defaults web and live", () => {
  const withWeb = parseManifest({ ...webBase, web: "web/main.mjs" });
  assert.equal(withWeb.web, "web/main.mjs");
  assert.deepEqual(withWeb.live, []);
  assert.equal(webRootOf(withWeb), "web");
  const without = parseManifest(webBase);
  assert.equal(without.web, null);
  assert.equal(webRootOf(without), null);
});

test("refuses a web entry outside web/ or with another extension", () => {
  for (const web of [
    "main.mjs",
    "web/../server.mjs",
    "web/main.jsx",
    "/abs/web/main.mjs",
  ])
    assert.throws(() => parseManifest({ ...webBase, web }), {
      code: "MOD_MANIFEST_INVALID",
    });
});

test("live topics need the live permission and a server", () => {
  const ok = parseManifest({ ...webBase, permissions: ["live"], live: ["status"] });
  assert.deepEqual(ok.live, ["status"]);
  assert.throws(
    () => parseManifest({ ...webBase, live: ["status"] }),
    (error) => {
      assert.equal(error.code, "MOD_MANIFEST_INVALID");
      assert.match(error.issues.join("\n"), /live permission/);
      return true;
    },
  );
});

test("routes and live permissions need a server entry", () => {
  for (const permission of ["routes", "live"])
    assert.throws(
      () =>
        parseManifest({
          ...webBase,
          server: null,
          web: "web/main.mjs",
          permissions: [permission],
        }),
      (error) => {
        assert.equal(error.code, "MOD_MANIFEST_INVALID");
        assert.match(error.issues.join("\n"), new RegExp(permission));
        return true;
      },
    );
});

test("refuses too many, duplicate or badly named live topics", () => {
  const names = Array.from({ length: 11 }, (_, i) => `topic${i}`);
  for (const live of [names, ["a", "a"], ["Bad-Name"]])
    assert.throws(() => parseManifest({ ...webBase, permissions: ["live"], live }), {
      code: "MOD_MANIFEST_INVALID",
    });
  assert.equal(
    parseManifest({ ...webBase, permissions: ["live"], live: names.slice(0, 10) }).live
      .length,
    10,
  );
});

test("widening reports web:new only when a web part appears", () => {
  const without = parseManifest(webBase);
  const withWeb = parseManifest({ ...webBase, web: "web/main.mjs" });
  const moved = parseManifest({ ...webBase, web: "web/other.mjs" });
  assert.deepEqual(manifestWidening(without, withWeb), ["web:new"]);
  assert.deepEqual(manifestWidening(withWeb, moved), []);
  assert.deepEqual(manifestWidening(withWeb, without), []);
});

test("widening reports a new routes permission", () => {
  const before = parseManifest(webBase);
  const after = parseManifest({ ...webBase, permissions: ["routes"] });
  assert.deepEqual(manifestWidening(before, after), ["permission:routes"]);
});

test("hooks default to none and are accepted for known points with a server", () => {
  assert.deepEqual(parseManifest(valid).hooks, []);
  const hooks = [
    { point: "session.turnFinished", version: 1 },
    { point: "notification.beforeSend", version: 2 },
  ];
  assert.deepEqual(parseManifest({ ...valid, hooks }).hooks, hooks);
});

test("hooks are refused for unknown points, duplicates, bad versions, too many, or without a server", () => {
  const refused = (hooks, pattern, extra = {}) =>
    assert.throws(
      () => parseManifest({ ...valid, ...extra, hooks }),
      (error) => {
        assert.equal(error.code, "MOD_MANIFEST_INVALID");
        assert.match(error.issues.join("\n"), pattern);
        return true;
      },
    );
  refused([{ point: "nope", version: 1 }], /hooks\.0\.point.*run\.finished/);
  refused(
    [
      { point: "run.finished", version: 1 },
      { point: "run.finished", version: 1 },
    ],
    /hooks\.1\.point: duplicate hook point/,
  );
  for (const version of [0, -1, 1.5, "1"])
    refused([{ point: "run.finished", version }], /hooks\.0\.version/);
  // Eleven entries are too many by themselves (the repeats add duplicates on top).
  refused(
    Array.from({ length: 11 }, () => ({ point: "run.finished", version: 1 })),
    /hooks: .*(?:<=\s?10|at most 10|too big)/i,
  );
  // The shape of the list and of its entries.
  refused("run.finished", /hooks/);
  refused({ point: "run.finished", version: 1 }, /hooks/);
  refused([{ point: 5, version: 1 }], /hooks\.0\.point/);
  refused([{ point: "run.finished" }], /hooks\.0\.version/);
  refused([{ point: "run.finished", version: 1, extra: true }], /hooks\.0/);
  // The same point twice is a duplicate, whatever its versions.
  refused(
    [
      { point: "run.finished", version: 1 },
      { point: "run.finished", version: 2 },
    ],
    /hooks\.1\.point: duplicate hook point/,
  );
  refused([{ point: "run.finished", version: 1 }], /hooks need a server entry/, {
    server: null,
    permissions: [],
    tools: [],
  });
});

test("widening reports a new hook point, not a removed one or a changed version", () => {
  const a = parseManifest({
    ...valid,
    hooks: [{ point: "session.turnFinished", version: 1 }],
  });
  const b = parseManifest({
    ...valid,
    hooks: [
      { point: "session.turnFinished", version: 2 },
      { point: "run.finished", version: 1 },
    ],
  });
  assert.deepEqual(manifestWidening(a, b), ["hook:run.finished"]);
  assert.deepEqual(manifestWidening(b, a), []);
});
