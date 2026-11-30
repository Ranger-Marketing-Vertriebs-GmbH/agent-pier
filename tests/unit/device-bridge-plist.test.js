import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import { fileURLToPath } from "node:url";
import {
  parseXmlPlist,
  writeXmlPlist,
} from "../../server/features/device-bridges/client/ios/plist-xml.js";
import { readPlist } from "../../server/features/device-bridges/client/ios/simctl.js";

// Property lists as simctl prints them (`listapps`), read through plutil
// (client/ios/simctl.js) and its XML form (client/ios/plist-xml.js). A real listapps
// holds data values, which plutil cannot turn into JSON.
const fixture = (name) =>
  fs.readFileSync(
    fileURLToPath(new URL(`../fixtures/xcode/${name}`, import.meta.url)),
    "utf8",
  );

test("the XML reader keeps strings, numbers, booleans, dates, data, arrays and dictionaries", () => {
  const value = parseXmlPlist(fixture("listapps-xml.plist"));
  assert.deepEqual(Object.keys(value), ["com.apple.mobilesafari", "com.example.Demo"]);
  const safari = value["com.apple.mobilesafari"];
  assert.equal(safari.ApplicationType, "System");
  assert.equal(safari.CFBundleDisplayName, "Safari");
  assert.deepEqual(safari.GroupContainers, {});
  assert.deepEqual(safari.SBAppTags, []);
  assert.equal(safari.Token, Buffer.from("0fbd771c2735ae01", "hex").toString("base64"));
  const demo = value["com.example.Demo"];
  assert.equal(demo.InstalledAt, "2026-11-30T08:15:00Z");
  assert.equal(demo.Count, 3);
  assert.equal(demo.Ready, true);
  assert.equal(demo.Escaped, "a & b <c>");
});

test("the XML reader refuses what is not a property list", () => {
  for (const text of [
    "",
    "<plist><dict><key>a</key></dict></plist>",
    "<html></html>",
    "<plist><string>a</plist>",
  ])
    assert.throws(() => parseXmlPlist(text), /plist/i, text);
});

test(
  "a listapps plist with data values is read through the real plutil",
  { skip: process.platform !== "darwin" && "macOS only (/usr/bin/plutil)" },
  async () => {
    const env = { PATH: "/usr/bin:/bin" };
    for (const name of ["listapps.plist", "listapps-xml.plist"]) {
      const apps = await readPlist(fixture(name), { env });
      assert.equal(apps["com.example.Demo"].CFBundleDisplayName, "Demo App", name);
      assert.equal(apps["com.apple.mobilesafari"].ApplicationType, "System", name);
    }
  },
);

test("the XML writer's plists read back as they were written", () => {
  const value = {
    MessageType: "Connect",
    ClientVersionString: "agentpier-device-bridge",
    DeviceID: 2,
    PortNumber: 21946,
    Escaped: "a & b <c>",
    Ready: true,
    List: ["x", 1, false, {}],
  };
  const xml = writeXmlPlist(value);
  assert.match(xml, /^<\?xml version="1.0" encoding="UTF-8"\?>\n<!DOCTYPE plist/);
  assert.deepEqual(parseXmlPlist(xml), value);
  for (const bad of [1.5, null, undefined, () => {}, Symbol("x")])
    assert.throws(() => writeXmlPlist({ bad }), TypeError);
});
