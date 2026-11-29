import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import {
  HELPER_LIMITS,
  HELPER_PROTOCOL,
  HELPER_REMOTE,
  OVERVIEW_WAITS,
  helperAnswer,
  helperCommand,
  helperRan,
} from "../../server/features/devices/overview-helper.js";
import { overview, overviewOf } from "../../server/features/devices/ui-overview.js";

// The wire format between AgentPier and the overview helper on a device
// (overview-helper.js), on what the pinned emulator printed: the helper's answer and
// `uiautomator dump` of the same screen (Android 16, Settings, 2026-11-29).
const fixture = (name) =>
  fs.readFileSync(new URL(`../fixtures/android/${name}`, import.meta.url));
const real = fixture("ui-helper-settings.txt");
const answer = (body, { protocol = HELPER_PROTOCOL, bytes } = {}) => {
  const text = Buffer.from(typeof body === "string" ? body : JSON.stringify(body));
  return Buffer.concat([
    Buffer.from(`agentpier-overview ${protocol} ${bytes ?? text.length}\n`),
    text,
  ]);
};
const protocol = (detail) => (error) =>
  error.code === "OVERVIEW_HELPER_PROTOCOL" && (!detail || detail.test(error.message));

test("the helper's answer of a real screen lists what uiautomator's dump lists", () => {
  const read = helperAnswer(real);
  assert.equal(read.settled, true);
  assert.equal(read.waitedMs, 0);
  const fast = overviewOf(read.nodes);
  const slow = overview(fixture("ui-dump-settings.xml").toString());
  assert.equal(fast.package, "com.android.settings");
  assert.ok(fast.shown > 20, String(fast.shown));
  assert.deepEqual(fast, slow);
  // A node is what a dump's node is: attributes by their names there, as text.
  assert.deepEqual(read.nodes[0], {
    bounds: "[0,0][720,1600]",
    class: "android.widget.FrameLayout",
    package: "com.android.settings",
  });
  assert.ok(read.nodes.some((node) => node.clickable === "true"));
  assert.ok(read.nodes.some((node) => node.scrollable === "true"));
});

test("every attribute and flag of a node arrives under its name in a dump", () => {
  const { nodes, settled, waitedMs } = helperAnswer(
    answer({
      settled: false,
      waitedMs: 500,
      truncated: false,
      nodes: [
        {
          bounds: [1, 2, 30, 40],
          text: 'Say "hi"\n<&>',
          "resource-id": "com.example:id/field",
          class: "android.widget.EditText",
          package: "com.example",
          "content-desc": "Greeting",
          hint: "Type here",
          checkable: true,
          checked: true,
          clickable: true,
          enabled: false,
          focused: true,
          scrollable: true,
          "long-clickable": true,
          password: true,
          selected: true,
          // Not an attribute of a node: ignored.
          surprise: "x",
        },
        { bounds: [0, 0, 0, 0] },
      ],
    }),
  );
  assert.deepEqual([settled, waitedMs], [false, 500]);
  assert.deepEqual(nodes, [
    {
      bounds: "[1,2][30,40]",
      text: 'Say "hi"\n<&>',
      "resource-id": "com.example:id/field",
      class: "android.widget.EditText",
      package: "com.example",
      "content-desc": "Greeting",
      hint: "Type here",
      checkable: "true",
      checked: "true",
      clickable: "true",
      enabled: "false",
      focused: "true",
      scrollable: "true",
      "long-clickable": "true",
      password: "true",
      selected: "true",
    },
    { bounds: "[0,0][0,0]" },
  ]);
  assert.deepEqual(overviewOf(nodes).elements, [
    '1 EditText#field "Say \\"hi\\" <&>" desc="Greeting" [1,2][30,40] clickable long-clickable scrollable editable checked selected focused password disabled',
  ]);
});

test("an answer that is not the protocol is refused", () => {
  const body = { settled: true, waitedMs: 0, truncated: false, nodes: [] };
  assert.deepEqual(helperAnswer(answer(body)).nodes, []);
  const cases = [
    [Buffer.alloc(0), /header/],
    [Buffer.from("Aborted \n"), /header/],
    [Buffer.from("agentpier-overview: no-window\n"), /header/],
    [answer(body, { protocol: 2 }), /header/],
    [answer(body, { bytes: 3 }), /length/],
    [answer(body, { bytes: 9999 }), /length/],
    [Buffer.concat([answer(body), Buffer.from("more")]), /length/],
    [answer("{not json"), /JSON/],
    [answer("[]"), /shape/],
    [answer("null"), /shape/],
    [answer({ ...body, nodes: {} }), /shape/],
    [answer({ ...body, settled: "yes" }), /shape/],
    [answer({ ...body, waitedMs: -1 }), /shape/],
    [answer({ ...body, truncated: true }), /truncated/],
    [answer({ ...body, nodes: [null] }), /node/],
    [answer({ ...body, nodes: [[]] }), /node/],
    [answer({ ...body, nodes: [{}] }), /node/],
    [answer({ ...body, nodes: [{ bounds: [0, 0, 1] }] }), /node/],
    [answer({ ...body, nodes: [{ bounds: [0, 0, 1, 1.5] }] }), /node/],
    [answer({ ...body, nodes: [{ bounds: [0, 0, 1, "1"] }] }), /node/],
    [answer({ ...body, nodes: [{ bounds: [0, 0, 1, 1], text: 5 }] }), /node/],
    [answer({ ...body, nodes: [{ bounds: [0, 0, 1, 1], clickable: "true" }] }), /node/],
    [answer({ ...body, nodes: [{ bounds: [0, 0, 1, 1], enabled: true }] }), /node/],
    [
      answer({
        ...body,
        nodes: [{ bounds: [0, 0, 1, 1], text: "x".repeat(HELPER_LIMITS.text + 1) }],
      }),
      /node/,
    ],
    [
      answer({
        ...body,
        nodes: Array(HELPER_LIMITS.nodes + 1).fill({ bounds: [0, 0, 1, 1] }),
      }),
      /nodes/,
    ],
  ];
  for (const [bytes, detail] of cases)
    assert.throws(
      () => helperAnswer(bytes),
      protocol(detail),
      bytes.toString().slice(0, 80),
    );
  // An answer beyond the bound is not even read.
  const large = Buffer.concat([
    Buffer.from(`agentpier-overview 1 ${HELPER_LIMITS.bytes + 1}\n`),
    Buffer.alloc(16),
  ]);
  assert.throws(() => helperAnswer(large), protocol(/length/));
});

test("whether the helper ran at all shows in what came back", () => {
  assert.equal(helperRan(real), true);
  assert.equal(helperRan(Buffer.from("agentpier-overview: no-window\n")), true);
  assert.equal(
    helperRan("agentpier-overview: failed: java.lang.SecurityException"),
    true,
  );
  // What the device's shell prints when app_process finds no such class.
  assert.equal(helperRan(Buffer.from("Aborted \n")), false);
  assert.equal(helperRan(""), false);
});

test("the command names the pushed file, the protocol and a bounded wait", () => {
  assert.equal(
    helperCommand(OVERVIEW_WAITS.short),
    `CLASSPATH=${HELPER_REMOTE} app_process / --nice-name=agentpier-overview ` +
      "dev.agentpier.overview.Overview 1 150 500",
  );
  assert.match(helperCommand(OVERVIEW_WAITS.none), / 1 0 0$/);
  assert.match(helperCommand(OVERVIEW_WAITS.idle), / 1 1000 10000$/);
  assert.deepEqual(Object.keys(OVERVIEW_WAITS), ["none", "short", "idle"]);
  for (const wait of [
    {},
    { quietMs: -1, maxMs: 0 },
    { quietMs: 1.5, maxMs: 10 },
    { quietMs: 0, maxMs: 60001 },
    { quietMs: 10001, maxMs: 20000 },
    { quietMs: "0; rm -rf /", maxMs: 0 },
  ])
    assert.throws(() => helperCommand(wait), TypeError, JSON.stringify(wait));
});
