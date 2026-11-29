import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import net from "node:net";
import os from "node:os";
import path from "node:path";
import { WebSocket } from "ws";
import {
  AdbServer,
  adbEnvironment,
  runFile,
} from "../../server/features/device-bridges/client/adb-tools.js";
import { PhoneTracker } from "../../server/features/device-bridges/client/adb-tracker.js";
import { routeOf } from "../../server/features/device-bridges/bridge-phones.js";
import { applicationFixture } from "../helpers/application.js";
import { launcher } from "../helpers/fake-android-sdk.js";
import { subscribe, until } from "../helpers/live-hub-subscriber.js";

// The phones a device bridge finds (client/adb-tracker.js) on the fake adb server,
// and how AgentPier keeps them (bridge-hub.js, bridge-phones.js).
const freePort = () =>
  new Promise((resolve) => {
    const server = net.createServer();
    server.listen(0, "127.0.0.1", () => {
      const { port } = server.address();
      server.close(() => resolve(port));
    });
  });

async function trackerFixture(t) {
  const dir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "bridge-track-")));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const state = path.join(dir, "state");
  fs.mkdirSync(state);
  const adb = path.join(dir, "adb");
  fs.writeFileSync(adb, launcher("fake-adb.mjs", state, { FAKE_ANDROID_ADB: "37.0.3" }), {
    mode: 0o755,
  });
  const port = await freePort();
  const env = adbEnvironment({
    base: { PATH: "/usr/bin:/bin" },
    home: path.join(dir, "adb-home"),
    port,
  });
  const server = new AdbServer({ adb, port, env });
  await server.start();
  t.after(() => server.stop());
  const lists = [];
  const tracker = new PhoneTracker({
    open: (requests) => server.open(requests),
    exec: (serial, args) => runFile(adb, ["-s", serial, ...args], { env }),
    onChange: (list) => lists.push(list),
    throttleMs: 50,
  });
  tracker.start();
  t.after(() => tracker.stop());
  const phone = (serial, fields) =>
    fs.writeFileSync(path.join(state, `phone-${serial}.json`), JSON.stringify(fields));
  const unplug = (serial) => fs.rmSync(path.join(state, `phone-${serial}.json`));
  const latest = () => lists.at(-1) ?? [];
  const settle = (check) => until(() => check(latest()), 5000);
  return { tracker, phone, unplug, latest, settle, lists };
}

const pixel = {
  state: "device",
  serialno: "PIXEL7SERIAL",
  model: "Pixel 7",
  manufacturer: "Google",
  release: "16",
  sdk: "36",
};

test("a phone on USB and Wi-Fi is one found phone routed over USB, and over Wi-Fi when USB goes", async (t) => {
  const f = await trackerFixture(t);
  f.phone("PIXEL7USB", { ...pixel, transport: "usb" });
  f.phone("192.168.1.20:41234", { ...pixel, transport: "wifi" });
  await f.settle((list) => list[0]?.serials.length === 2);
  const [found] = f.latest();
  assert.deepEqual(
    {
      ...found,
      serials: [...found.serials].sort((a, b) => a.serial.localeCompare(b.serial)),
    },
    {
      identity: "PIXEL7SERIAL",
      state: "device",
      serials: [
        { serial: "192.168.1.20:41234", transport: "wifi", state: "device" },
        { serial: "PIXEL7USB", transport: "usb", state: "device" },
      ],
      model: "Pixel 7",
      manufacturer: "Google",
      android: "16",
      sdk: 36,
    },
  );
  assert.equal(f.latest().length, 1);
  assert.equal(routeOf(found), "PIXEL7USB");
  f.unplug("PIXEL7USB");
  await f.settle((list) => list[0]?.serials.length === 1);
  assert.equal(f.latest()[0].identity, "PIXEL7SERIAL");
  assert.equal(routeOf(f.latest()[0]), "192.168.1.20:41234");
});

test("a Wi-Fi phone whose ip:port changes keeps its identity", async (t) => {
  const f = await trackerFixture(t);
  f.phone("10.0.0.5:37001", { ...pixel, transport: "wifi" });
  await f.settle((list) => list[0]?.identity === "PIXEL7SERIAL");
  f.unplug("10.0.0.5:37001");
  f.phone("10.0.0.5:39555", { ...pixel, transport: "wifi" });
  await f.settle((list) => list[0]?.serials[0]?.serial === "10.0.0.5:39555");
  assert.equal(f.latest()[0].identity, "PIXEL7SERIAL");
});

test("an unauthorized phone is found by its serial with state unauthorized", async (t) => {
  const f = await trackerFixture(t);
  f.phone("R58M00UNAUTH", { state: "unauthorized", transport: "usb" });
  await f.settle((list) => list.length === 1);
  assert.deepEqual(f.latest()[0], {
    identity: "serial:R58M00UNAUTH",
    state: "unauthorized",
    serials: [{ serial: "R58M00UNAUTH", transport: "usb", state: "unauthorized" }],
    model: "",
    manufacturer: "",
    android: "",
    sdk: null,
  });
  // Once allowed, the same phone is asked who it is.
  f.phone("R58M00UNAUTH", { ...pixel, serialno: "R58M00", transport: "usb" });
  await f.settle((list) => list[0]?.identity === "R58M00");
  assert.equal(f.latest()[0].state, "device");
});

test("found phones reach the devices.bridges topic and go when the link ends", async (t) => {
  const f = await applicationFixture(t);
  const live = subscribe(f.application.live, "devices.bridges");
  t.after(() => live.stop());
  const made = await (
    await f.request("/api/devices/bridges/pairing", { method: "POST" })
  ).json();
  const claimed = await (
    await fetch(`${f.url}/bridge/claim`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ code: made.code, name: "Desk" }),
    })
  ).json();
  const ws = new WebSocket(`${f.url.replace("http", "ws")}/bridge/connect`, {
    headers: { authorization: `Bearer ${claimed.token}` },
  });
  t.after(() => ws.terminate());
  await new Promise((resolve) => ws.once("open", resolve));
  ws.send(JSON.stringify({ t: "hello", protocol: 1 }));
  ws.send(
    JSON.stringify({
      t: "phones",
      list: [
        {
          identity: "PIXEL7SERIAL",
          state: "device",
          serials: [
            { serial: "192.168.1.20:41234", transport: "wifi", state: "device" },
            { serial: "PIXEL7USB", transport: "usb", state: "device" },
          ],
          model: "Pixel 7",
          manufacturer: "Google",
          android: "16",
          sdk: 36,
        },
        { identity: "bad identity with spaces", state: "device", serials: [] },
      ],
    }),
  );
  const frame = await live.next((next) => next.data?.bridges?.[0]?.found?.length === 1);
  assert.deepEqual(frame.data.bridges[0].found, [
    {
      identity: "PIXEL7SERIAL",
      state: "device",
      model: "Pixel 7",
      manufacturer: "Google",
      android: "16",
      sdk: 36,
      transport: "usb",
      transports: ["wifi", "usb"],
      deviceId: null,
    },
  ]);
  const { hub } = f.application.deviceBridges;
  assert.equal(hub.route(claimed.bridgeId, "PIXEL7SERIAL"), "PIXEL7USB");
  ws.terminate();
  await live.next((next) => next.data?.bridges?.[0]?.online === false);
  assert.deepEqual(f.application.deviceBridges.view().bridges[0].found, []);
  assert.equal(hub.route(claimed.bridgeId, "PIXEL7SERIAL"), null);
});
