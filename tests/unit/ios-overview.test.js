import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import {
  settle,
  sourceTree,
  wdaNodes,
} from "../../server/features/devices/ios/ios-overview.js";
import {
  OVERVIEW_LIMITS,
  overviewOf,
} from "../../server/features/devices/ui-overview.js";

// WebDriverAgent's element tree as the numbered overview Android has
// (ios/ios-overview.js): the fixtures are `/source?format=json` answers of an
// iPhone 17 (402x874 points at scale 3) as the bridge's `source` channel sends them.
const screen = { width: 1206, height: 2622, scale: 3 };
const fixture = (name) =>
  sourceTree(
    fs.readFileSync(new URL(`../fixtures/ios/wda-source-${name}.json`, import.meta.url)),
  );
const overview = (name) => overviewOf(wdaNodes(fixture(name), screen));

test("the Settings fixture gives numbered elements with pixel bounds at scale 3", () => {
  const { targets, ...result } = overview("settings");
  assert.deepEqual(result, {
    package: "Settings",
    elements: [
      '1 NavigationBar desc="Settings" [0,186][1206,474]',
      '2 StaticText "Settings" [48,330][468,453]',
      "3 Table [0,474][1206,2622] scrollable",
      '4 Cell "Wi-Fi" desc="com.apple.settings.wifi" [48,600][1158,756] clickable',
      '5 Cell "Airplane Mode" desc="com.apple.settings.airplaneMode" [48,756][1158,912] clickable',
      '6 Switch "Airplane Mode" [966,789][1119,882] clickable checked',
      '7 Cell "Bluetooth" desc="com.apple.settings.bluetooth" [48,912][1158,1068] clickable disabled',
    ],
    shown: 7,
    total: 7,
    truncated: false,
  });
  // The centre of each element, in pixels; the invisible Developer row is left out.
  assert.deepEqual(targets[3], { n: 4, x: 603, y: 678 });
  assert.deepEqual(targets[5], { n: 6, x: 1043, y: 836 });
});

test("a form's fields are editable with their placeholder as hint, a secure one says password", () => {
  assert.deepEqual(overview("form").elements, [
    '1 TextField desc="email" hint="Email" [60,600][1146,732] editable',
    '2 SecureTextField desc="password" hint="Password" [60,780][1146,912] editable password',
    '3 Button "Sign in" desc="signIn" [60,990][1146,1140] clickable',
  ]);
});

test("a web view scrolls, its links and labelled images are clickable, bounds are cut to the screen", () => {
  assert.deepEqual(overview("webview").elements, [
    "1 WebView [0,360][1206,2460] scrollable",
    '2 Link "Read more" [60,1200][420,1266] clickable',
    '3 Image "Logo" [0,390][450,570] clickable',
    '4 StaticText "Welcome" [60,600][660,690]',
  ]);
});

test("an overview over OVERVIEW_LIMITS is cut and says so", () => {
  const children = Array.from({ length: OVERVIEW_LIMITS.entries + 20 }, (_, i) => ({
    type: "Button",
    label: `Item ${i}`,
    isVisible: "1",
    rect: { x: 0, y: i, width: 100, height: 1 },
  }));
  const result = overviewOf(
    wdaNodes({ type: "Application", label: "Long", children }, screen),
  );
  assert.equal(result.truncated, true);
  assert.equal(result.shown, OVERVIEW_LIMITS.entries);
  assert.equal(result.total, OVERVIEW_LIMITS.entries + 20);
  assert.match(result.note, /^Showing the first 150 of 170 elements/);
});

test("what is no tree, and elements without a usable rect, give nothing", () => {
  for (const bytes of ["", "{}", '{"value":null}', "not json"])
    assert.throws(() => sourceTree(Buffer.from(bytes)), {
      code: "DEVICE_SCREEN_UNAVAILABLE",
    });
  assert.deepEqual(wdaNodes(null, screen), []);
  const nodes = wdaNodes(
    {
      type: "Other",
      children: [
        { type: "Button", label: "No rect" },
        { type: "Button", label: "NaN", rect: { x: "a", y: 0, width: 1, height: 1 } },
        { type: "Button", label: "Off", rect: { x: 0, y: 5000, width: 10, height: 10 } },
      ],
    },
    screen,
  );
  assert.deepEqual(overviewOf(nodes).elements, []);
});

test("settle reads once for none, until two equal reads for short, and says when the screen kept changing", async () => {
  let time = 0;
  const clock = { now: () => time, sleep: async (ms) => (time += ms) };
  const reads = (values) => {
    let at = 0;
    const read = async () => values[Math.min(at++, values.length - 1)];
    read.count = () => at;
    return read;
  };
  const once = reads([["a"]]);
  assert.deepEqual(await settle(once, "none", clock), { nodes: ["a"], settled: true });
  assert.equal(once.count(), 1);
  const calm = reads([["a"], ["a"]]);
  assert.deepEqual(await settle(calm, "short", clock), { nodes: ["a"], settled: true });
  assert.equal(calm.count(), 2);
  time = 0;
  const busy = reads([["a"], ["b"], ["c"], ["d"]]);
  const busyResult = await settle(busy, "short", clock);
  assert.equal(busyResult.settled, false);
  // An idle wait wants a second without change.
  time = 0;
  const loading = reads([["a"], ["b"], ["b"], ["b"], ["b"], ["b"]]);
  const idle = await settle(loading, "idle", clock);
  assert.deepEqual(idle, { nodes: ["b"], settled: true });
  assert.ok(time >= 1250 && time <= 10000, String(time));
});

test("settle waits for the screen, not for a slow read: a still iPhone screen read in 4.5 s is settled", async () => {
  let time = 0;
  const clock = { now: () => time, sleep: async (ms) => (time += ms) };
  // A real iPhone's WebDriverAgent takes seconds for one tree.
  const slow = (values) => {
    let at = 0;
    const read = async () => {
      time += 4500;
      return values[Math.min(at++, values.length - 1)];
    };
    read.count = () => at;
    return read;
  };
  const still = slow([["a"]]);
  assert.deepEqual(await settle(still, "short", clock), { nodes: ["a"], settled: true });
  // As on Android: compared with a second look, not given up after the first read.
  assert.equal(still.count(), 2);
  time = 0;
  const moving = slow([["a"], ["b"], ["c"]]);
  assert.equal((await settle(moving, "short", clock)).settled, false);
  assert.equal(moving.count(), 2);
  time = 0;
  const once = slow([["a"]]);
  assert.deepEqual(await settle(once, "none", clock), { nodes: ["a"], settled: true });
  assert.equal(once.count(), 1);
});
