import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { main } from "../../server/features/device-bridges/client/main.js";
import { readConfig } from "../../server/features/device-bridges/client/bridge-home.js";
import { bridgeApp } from "../helpers/fake-bridge.js";
import { until } from "../helpers/live-hub-subscriber.js";
import { connect, issue } from "../helpers/session-mcp.js";

// A device bridge that goes away and comes back (a laptop asleep, Wi-Fi off): what
// runs on its phones ends at once with DEVICE_UNAVAILABLE / DEVICE_BRIDGE_OFFLINE,
// the owner's takeover ends with "offline", and the phone returns with the same
// id and grants. The real client runs in this process with the fake adb behind it.
const timeout = 120_000;
const errorOf = (result) => JSON.parse(result.content[0].text);

async function setup(t) {
  const a = await bridgeApp(t);
  const { body: phone } = await a.add({ identity: "PIXEL7SERIAL", name: "Pixel" });
  const issued = await issue(a.f);
  const saved = await a.f.request(`/api/sessions/${issued.session.id}/devices`, {
    method: "PUT",
    body: { devices: [{ deviceId: phone.id, manage: false }], create: false },
  });
  assert.equal(saved.status, 200);
  const client = await connect(t, a.f, issued);
  const call = (name, args = {}) => client.callTool({ name, arguments: args });
  const behave = (value) =>
    fs.writeFileSync(path.join(a.bridge.state, "behaviour.json"), JSON.stringify(value));
  const devices = a.f.application.devices;
  return { ...a, phone, issued, call, behave, devices };
}

test(
  "a tool call in flight when the link drops answers DEVICE_UNAVAILABLE with reason DEVICE_BRIDGE_OFFLINE, and the phone returns with its id and grants",
  { timeout },
  async (t) => {
    const s = await setup(t);
    s.behave({ shell: { stdout: "late\n", delayMs: 15_000 } });
    const running = s.call("device_shell", { device: "Pixel", command: "sleep 15" });
    await until(
      () => s.bridge.calls().some((entry) => entry.argv.includes("sleep 15")),
      15_000,
    );
    const dropped = Date.now();
    s.bridge.dropLink();
    const result = await running;
    assert.ok(Date.now() - dropped < 1000, `${Date.now() - dropped} ms`);
    assert.equal(result.isError, true);
    const error = errorOf(result);
    assert.equal(error.code, "DEVICE_UNAVAILABLE");
    assert.match(
      error.error,
      /the computer it is connected to is not connected to AgentPier/,
    );
    assert.match(error.error, /Reason: DEVICE_BRIDGE_OFFLINE\./);
    // The device stays, offline, and says why.
    const offline = s.devices.device(s.phone.id);
    assert.deepEqual(
      [offline.state, offline.presence],
      ["stopped", { online: false, reason: "DEVICE_BRIDGE_OFFLINE" }],
    );
    const listedOffline = await s.call("device_ui", { device: "Pixel" });
    assert.equal(errorOf(listedOffline).code, "DEVICE_UNAVAILABLE");
    // The bridge dials again by itself; the same device comes back with its grant.
    s.behave({});
    await until(() => s.devices.device(s.phone.id).state === "running", 20_000);
    const back = await s.call("device_shell", { device: "Pixel", command: "echo back" });
    assert.equal(back.isError, undefined, JSON.stringify(back.content));
    assert.equal(back.structuredContent.stdout, "echo back\n");
    assert.deepEqual(
      (await (await s.f.request("/api/devices")).json()).devices.map(
        (device) => device.id,
      ),
      [s.phone.id],
    );
  },
);

test(
  "unplugging says the phone is disconnected, and plugging it in again over Wi-Fi keeps its id",
  { timeout },
  async (t) => {
    const s = await setup(t);
    s.bridge.unplug("PIXEL7USB");
    await until(
      () => s.devices.device(s.phone.id).presence?.reason === "DEVICE_PHONE_DISCONNECTED",
      15_000,
    );
    const gone = errorOf(
      await s.call("device_shell", { device: "Pixel", command: "id" }),
    );
    assert.equal(gone.code, "DEVICE_UNAVAILABLE");
    assert.match(gone.error, /its computer is online but does not see the phone/);
    s.bridge.phone("192.168.1.20:40001", {
      state: "device",
      serialno: "PIXEL7SERIAL",
      model: "Pixel 7",
      transport: "wifi",
    });
    await until(() => s.devices.device(s.phone.id).state === "running", 15_000);
    const over = await s.call("device_shell", { device: "Pixel", command: "echo wifi" });
    assert.equal(over.structuredContent.stdout, "echo wifi\n");
    const call = s.bridge.calls().find((entry) => entry.argv.includes("echo wifi"));
    assert.deepEqual(call.argv.slice(0, 2), ["-s", "192.168.1.20:40001"]);
  },
);

test(
  "a re-pair with replaces keeps the bridge id, its phones and their grants",
  { timeout },
  async (t) => {
    const s = await setup(t);
    const before = readConfig(s.bridge.home);
    const made = await (
      await s.f.request("/api/devices/bridges/pairing", { method: "POST" })
    ).json();
    const lines = [];
    const output = { write: (text) => lines.push(String(text)) };
    const paired = await main(["pair", made.code, "--url", s.f.url, "--no-autostart"], {
      env: s.bridge.env,
      stdout: output,
      stderr: output,
      stdin: { isTTY: false },
    });
    assert.equal(paired, 0, lines.join(""));
    const after = readConfig(s.bridge.home);
    assert.equal(after.bridgeId, before.bridgeId);
    assert.notEqual(after.token, before.token);
    // The running bridge's old link was replaced (4001); it dials again with the new
    // pairing, and the phone is the same device with the same grant.
    await until(() => s.devices.device(s.phone.id).state === "running", 20_000);
    await until(
      () => s.f.application.deviceBridges.hub.connection(before.bridgeId) !== null,
      20_000,
    );
    const answer = await s.call("device_shell", {
      device: "Pixel",
      command: "echo again",
    });
    assert.equal(answer.structuredContent.stdout, "echo again\n");
  },
);

test(
  "the owner's takeover ends with reason offline, the session that waited hears the hand-back, and the view's state says why",
  { timeout },
  async (t) => {
    const s = await setup(t);
    const live = s.f.application.deviceLiveView;
    const handBacks = [];
    live.onHandBack = (event) => handBacks.push(event);
    const states = [];
    const view = live.subscribe(
      s.phone.id,
      {
        state: (snapshot) => states.push(snapshot),
        frame() {},
        video: () => true,
        drained: () => true,
        end() {},
      },
      { holder: "owner-login" },
    );
    t.after(() => view.close());
    view.visible(true);
    view.take();
    await until(() => s.devices.device(s.phone.id).held, 10_000);
    // The session is refused while the owner holds the phone, and waits for it.
    const held = errorOf(
      await s.call("device_shell", { device: "Pixel", command: "id" }),
    );
    assert.equal(held.code, "DEVICE_HELD");
    s.bridge.dropLink();
    await until(() => handBacks.length === 1, 15_000);
    assert.equal(handBacks[0].reason, "offline");
    assert.deepEqual(
      handBacks[0].callers.map((caller) => [caller.kind, caller.id]),
      [["session", s.issued.session.id]],
    );
    assert.equal(s.devices.device(s.phone.id).held, false);
    await until(
      () => states.at(-1)?.presence?.reason === "DEVICE_BRIDGE_OFFLINE",
      10_000,
    );
    const last = states.at(-1);
    assert.deepEqual([last.status, last.control], ["stopped", null]);
  },
);
