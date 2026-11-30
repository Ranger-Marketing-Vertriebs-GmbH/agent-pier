import test from "node:test";
import assert from "node:assert/strict";
import {
  SNAPSHOT_LIMITS,
  snapshotOf,
} from "../../server/features/browsers/browser-snapshot.js";

const prop = (name, value) => ({ name, value: { type: "boolean", value } });
const ax = (nodeId, role, extra = {}) => ({
  nodeId: String(nodeId),
  ignored: false,
  role: { type: "role", value: role },
  childIds: [],
  ...extra,
});

function page() {
  return [
    ax(1, "RootWebArea", {
      name: { value: "Sign in" },
      childIds: ["2", "3", "4", "5", "6", "7", "8"],
      backendDOMNodeId: 1,
    }),
    ax(2, "heading", { name: { value: "Welcome  back" }, backendDOMNodeId: 2 }),
    ax(3, "generic", { backendDOMNodeId: 3, childIds: ["9"] }),
    ax(4, "textbox", {
      name: { value: "Email" },
      value: { value: "me@example.com" },
      properties: [
        prop("focusable", true),
        prop("focused", true),
        prop("required", true),
      ],
      backendDOMNodeId: 4,
    }),
    ax(5, "textbox", {
      name: { value: "Password" },
      value: { value: "••••" },
      properties: [prop("focusable", true), prop("password", true)],
      backendDOMNodeId: 5,
      childIds: ["11"],
    }),
    ax(6, "button", {
      name: { value: "Continue" },
      properties: [prop("focusable", true), prop("disabled", true)],
      backendDOMNodeId: 6,
      childIds: ["10"],
    }),
    ax(7, "checkbox", {
      name: { value: "Remember me" },
      properties: [
        prop("focusable", true),
        { name: "checked", value: { type: "tristate", value: "true" } },
      ],
      backendDOMNodeId: 7,
    }),
    ax(8, "link", { name: { value: "Help" }, ignored: true, backendDOMNodeId: 8 }),
    ax(9, "StaticText", { name: { value: "Fine print" }, backendDOMNodeId: 9 }),
    // The button's own label, already its name.
    ax(10, "StaticText", { name: { value: "Continue" }, backendDOMNodeId: 10 }),
    // The field's own text: its value, and for a password field never shown.
    ax(11, "generic", { backendDOMNodeId: 11, childIds: ["12"] }),
    ax(12, "StaticText", { name: { value: "••••" }, backendDOMNodeId: 12 }),
  ];
}

test("snapshotOf numbers actionable nodes from 1 and marks password fields", () => {
  const snapshot = snapshotOf(page(), SNAPSHOT_LIMITS, { url: "https://x.test/" });
  assert.equal(snapshot.title, "Sign in");
  assert.equal(snapshot.url, "https://x.test/");
  assert.deepEqual(snapshot.elements.split("\n"), [
    '1 heading "Welcome back"',
    '2 StaticText "Fine print"',
    '3 textbox "Email" value="me@example.com" focused required',
    '4 textbox "Password" password',
    '5 button "Continue" disabled',
    '6 checkbox "Remember me" checked',
  ]);
  assert.deepEqual(
    snapshot.targets.map(({ n, backendNodeId }) => [n, backendNodeId]),
    [
      [1, 2],
      [2, 9],
      [3, 4],
      [4, 5],
      [5, 6],
      [6, 7],
    ],
  );
  assert.equal(snapshot.shown, 6);
  assert.equal(snapshot.total, 6);
  assert.equal(snapshot.truncated, false);
  assert.equal(snapshot.note, undefined);
});

test("snapshotOf keeps unnamed focusable nodes and drops bare containers", () => {
  const nodes = [
    ax(1, "RootWebArea", { childIds: ["2", "3"], backendDOMNodeId: 1 }),
    ax(2, "textbox", { properties: [prop("focusable", true)], backendDOMNodeId: 2 }),
    ax(3, "generic", { backendDOMNodeId: 3 }),
  ];
  const snapshot = snapshotOf(nodes);
  assert.equal(snapshot.elements, "1 textbox");
  assert.equal(snapshot.title, "");
});

test("snapshotOf cuts at 150 entries / 16000 bytes and adds the note", () => {
  const many = (count, name) => [
    ax(0, "RootWebArea", {
      childIds: Array.from({ length: count }, (_, i) => String(i + 1)),
    }),
    ...Array.from({ length: count }, (_, i) =>
      ax(i + 1, "link", { name: { value: name(i) }, backendDOMNodeId: i + 1 }),
    ),
  ];
  const byCount = snapshotOf(many(200, (i) => `Link ${i}`));
  assert.equal(byCount.shown, 150);
  assert.equal(byCount.total, 200);
  assert.equal(byCount.truncated, true);
  assert.equal(byCount.targets.length, 150);
  assert.equal(
    byCount.note,
    "Showing the first 150 of 200 elements. Scroll to see the rest.",
  );

  const long = snapshotOf(many(140, (i) => `${i} ${"x".repeat(300)}`));
  assert.ok(Buffer.byteLength(long.elements) <= SNAPSHOT_LIMITS.bytes);
  assert.ok(long.shown < 140);
  assert.equal(long.truncated, true);
  // Each name is cut to 120 characters with an ellipsis.
  assert.ok(long.elements.split("\n")[0].includes(`${"x".repeat(117)}…"`));
  assert.equal(
    long.note,
    `Showing the first ${long.shown} of 140 elements. Scroll to see the rest.`,
  );
});
