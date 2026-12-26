import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import net from "node:net";
import path from "node:path";
import { WebSocket } from "ws";
import { applicationFixture } from "../helpers/application.js";
import { fakeBridge, fakeKit } from "../helpers/fake-bridge.js";
import { fakeWdaRunner, fakeXcode, releaseFetch } from "../helpers/fake-xcode.js";
import { until as reached } from "../helpers/live-hub-subscriber.js";

// The owner's live view of an iOS Simulator over its WebSocket
// (/api/devices/:id/stream, device-websocket.js) on a whole application, with the
// real bridge client in this process (fake-bridge.js), the fake Xcode and the fake
// WebDriverAgent's MJPEG broadcaster behind it (fake-xcode.js, fake-wda.mjs):
// screenshots while WebDriverAgent is fetched, then its frames as JPEG pictures in
// device pixels, the takeover's input as WebDriverAgent's points, a stalled socket
// that skips frames instead of falling behind, and a simulator that shuts down or
// a Mac that goes offline. Nothing reaches a real simulator, the default set or the
// network.
const timeout = 120_000;
const UDID = "5A1E0000-0000-4000-8000-0000000000F1";

// `reached` that names what it waited for.
let step = 0;
async function until(check, ms) {
  const at = ++step;
  try {
    await reached(check, ms);
  } catch (error) {
    error.message = `step ${at}: ${error.message}`;
    throw error;
  }
}

// `until` for a check that has to ask the application.
async function eventually(check, ms) {
  for (const end = Date.now() + ms; !(await check());) {
    if (Date.now() > end) throw new Error("condition not reached");
    await new Promise((resolve) => setTimeout(resolve, 20));
  }
}

async function portRange(size = 8) {
  const free = (port) =>
    new Promise((resolve) => {
      const server = net.createServer();
      server.once("error", () => resolve(false));
      server.listen(port, "127.0.0.1", () => server.close(() => resolve(true)));
    });
  for (let attempt = 0; attempt < 50; attempt++) {
    const first = 20000 + 2 * Math.floor(Math.random() * 10000);
    const all = await Promise.all(
      Array.from({ length: size }, (_, i) => free(first + i)),
    );
    if (all.every(Boolean)) return [first, first + size - 1];
  }
  throw new Error("no free ports");
}

// The stream of device `id`, recording states, picture frames and errors.
function openStream(f, id) {
  const ws = new WebSocket(`${f.url.replace("http", "ws")}/api/devices/${id}/stream`, {
    origin: f.url,
    headers: { cookie: f.cookie },
  });
  const seen = { states: [], frames: [], errors: [], other: 0 };
  ws.on("message", (data, binary) => {
    if (binary) {
      const bytes = Buffer.from(data);
      if (bytes[0] !== 0) return void seen.other++;
      const length = bytes.readUInt32BE(0);
      seen.frames.push({
        header: JSON.parse(bytes.subarray(4, 4 + length).toString()),
        image: bytes.subarray(4 + length),
        at: Date.now(),
      });
      return;
    }
    const message = JSON.parse(String(data));
    if (message.type === "state") seen.states.push(message.state);
    else if (message.type === "error") seen.errors.push(message);
  });
  ws.on("error", () => {});
  const opened = new Promise((resolve) => ws.once("open", resolve));
  return {
    ws,
    ...seen,
    opened,
    send: (message) => ws.send(JSON.stringify(message)),
    state: () => seen.states.at(-1),
  };
}
// The number of a fake WebDriverAgent frame ("frame <n> <udid>"), or null for a
// screenshot ("fake <udid>").
const frameNumber = (frame) => {
  const match = /frame (\d+) /.exec(frame.image.subarray(0, 80).toString("latin1"));
  return match ? Number(match[1]) : null;
};

test(
  "a simulator's live view: screenshots while WebDriverAgent is fetched, then its frames, the owner's input, a stalled socket, shutdown and an offline Mac",
  { timeout },
  async (t) => {
    const xcode = fakeXcode(t, {
      simulators: [{ name: "Owner's iPhone", udid: UDID, state: "Booted" }],
    });
    const runner = await fakeWdaRunner();
    const host = releaseFetch(new Map([[runner.runner.url, runner.bytes]]));
    // The runner's download waits until the test lets it through.
    let release;
    const downloaded = new Promise((resolve) => (release = resolve));
    const fetch = async (url, options) => {
      if (new URL(url).hostname === "release-assets.githubusercontent.com")
        await downloaded;
      return host.fetch(url, options);
    };
    const kit = fakeKit();
    const f = await applicationFixture(t, {
      deviceBridges: { kit: { manifest: kit.manifest, fetchImpl: kit.fetchImpl } },
    });
    const bridge = await fakeBridge(t, f, {
      name: "Studio",
      xcode,
      ios: {
        pollMs: 250,
        manifest: runner.manifest,
        fetch,
        arch: "arm64",
        wdaPorts: await portRange(),
      },
    });
    await bridge.start().online();
    const { hub } = f.application.deviceBridges;
    const mac = bridge.bridgeId;
    await until(() => hub.listed(mac) && hub.simulators(mac).length === 1, 10_000);
    const added = await f.request(`/api/devices/bridges/${mac}/simulators`, {
      method: "POST",
      body: { udid: UDID, name: "iPhone" },
    });
    assert.equal(added.status, 201);
    const device = await added.json();
    await until(
      () => f.application.devices.status(device.id)?.state === "running",
      10_000,
    );
    const wda = () =>
      fs
        .readFileSync(path.join(xcode.state, "wda-log.jsonl"), "utf8")
        .split("\n")
        .filter(Boolean)
        .map((line) => JSON.parse(line));

    const stream = openStream(f, device.id);
    t.after(() => stream.ws.terminate());
    await stream.opened;
    await until(() => stream.state()?.status === "live", 10_000);
    assert.equal(stream.state().platform, "ios");
    assert.ok(stream.state().keys.includes("home"));
    assert.equal(stream.state().keys.includes("back"), false);

    // WebDriverAgent is still downloading: simctl's screenshots, as JPEG.
    await until(() => stream.state().driver === "preparing", 10_000);
    // The same screen each time: sent once.
    await until(() => stream.frames.length >= 1, 10_000);
    for (const frame of stream.frames) {
      assert.equal(frame.header.mimeType, "image/jpeg");
      assert.equal(frame.header.width, 1206);
      assert.equal(frame.header.height, 2622);
      assert.equal(frameNumber(frame), null);
    }
    assert.deepEqual(stream.state().screen, { width: 1206, height: 2622 });

    // Fetched: the view switches to WebDriverAgent's frames, in device pixels.
    release();
    await until(() => stream.state().driver === "video", 20_000);
    await until(() => stream.frames.filter(frameNumber).length >= 5, 10_000);
    const video = stream.frames.filter(frameNumber);
    for (const frame of video) {
      assert.equal(frame.header.mimeType, "image/jpeg");
      assert.equal(frame.header.width, 1206);
      assert.equal(frame.header.height, 2622);
      assert.deepEqual([...frame.image.subarray(0, 2)], [0xff, 0xd8]);
    }
    const numbers = video.map(frameNumber);
    assert.deepEqual(
      [...numbers].sort((a, b) => a - b),
      numbers,
    );
    // A viewer, as on Android.
    const listed = async () =>
      (await (await f.request("/api/devices")).json()).devices.find(
        (entry) => entry.id === device.id,
      );
    assert.equal((await listed()).viewers, 1);

    // The owner takes over; taps, swipes, text and keys reach WebDriverAgent in points.
    stream.send({ type: "take" });
    await until(() => stream.state().control?.mine === true, 5_000);
    const before = wda().length;
    stream.send({ type: "tap", x: 300, y: 600 });
    stream.send({ type: "text", text: "Grüße 👋" });
    stream.send({ type: "key", key: "home" });
    await until(
      () =>
        wda()
          .slice(before)
          .some((entry) => entry.path === "/wda/homescreen"),
      10_000,
    );
    const asked = wda().slice(before);
    const tap = asked.find((entry) => entry.path.endsWith("/actions"));
    assert.ok(tap, JSON.stringify(asked.map((entry) => entry.path)));
    const moves = JSON.stringify(tap.body);
    assert.match(moves, /"x":100/);
    assert.match(moves, /"y":200/);
    const keys = asked.find((entry) => entry.path.endsWith("/wda/keys"));
    assert.ok(JSON.stringify(keys.body).includes("Grüße 👋"));
    // A live finger and a key the simulator lacks are refused.
    stream.send({ type: "touch", action: "down", x: 3, y: 3 });
    stream.send({ type: "key", key: "back" });
    await until(() => stream.errors.length >= 2, 5_000);
    assert.deepEqual(
      stream.errors.map((error) => error.code),
      ["DEVICE_INPUT_INVALID", "DEVICE_KEY_NOT_SUPPORTED"],
    );
    stream.send({ type: "handBack" });
    await until(() => stream.state().control?.held === false, 5_000);

    // A socket that stops reading skips frames: when it reads again, the newest
    // frame comes soon, not a backlog of old ones. A second view that keeps
    // reading tells which frame is the newest at any moment.
    fs.writeFileSync(
      path.join(xcode.state, "wda-behaviour.json"),
      JSON.stringify({ frameBytes: 200_000 }),
    );
    await until(() => stream.frames.at(-1).image.length > 200_000, 10_000);
    const watcher = openStream(f, device.id);
    t.after(() => watcher.ws.terminate());
    await watcher.opened;
    const newest = () => watcher.frames.map(frameNumber).findLast(Boolean) ?? 0;
    await until(() => newest() > 0, 10_000);
    const paused = frameNumber(stream.frames.at(-1));
    stream.ws._socket.pause();
    // Stalled for a hundred of the simulator's frames: 2 s at its 50 a second.
    await until(() => newest() - paused >= 100, 30_000);
    const count = stream.frames.length;
    const resumed = newest();
    stream.ws._socket.resume();
    const since = () => stream.frames.slice(count).map(frameNumber).filter(Boolean);
    await until(() => since().some((number) => number > resumed), 10_000);
    // What arrives of the stall is what was sent before the socket stood still: two
    // frames in AgentPier (a view is sent none while a quarter megabyte waits for
    // it) and what the system's socket buffers took, 8 frames on macOS and up to 22
    // on Linux as measured. Without the skipping, the 60 that 2 s make at 30 a
    // second. Frames newer than the stall are the live video and do not count:
    // how many of those arrive depends on how long the test looks.
    const old = since().filter((number) => number <= resumed);
    t.diagnostic(
      `after the stall: ${old.length} old frames, ${paused} -> ${resumed} -> ${since().at(-1)}`,
    );
    assert.ok(old.length < 40, `${old.length} frames of the stall`);
    watcher.ws.close();
    await eventually(async () => (await listed()).viewers === 1, 10_000);

    // Shut down in Simulator.app: the view says so; the viewer still counts.
    xcode.setState(UDID, "Shutdown");
    await until(() => stream.state().status === "stopped", 10_000);
    assert.equal(stream.state().driver, null);
    assert.equal((await listed()).viewers, 1);
    const stopped = stream.frames.length;
    await new Promise((resolve) => setTimeout(resolve, 500));
    assert.equal(stream.frames.length, stopped);

    // Booted again, then the Mac goes offline.
    xcode.setState(UDID, "Booted");
    await until(() => stream.state().status === "live", 10_000);
    await until(() => stream.state().driver === "video", 20_000);
    await bridge.stop();
    await until(() => stream.state().presence?.online === false, 10_000);
    assert.equal(stream.state().presence.reason, "DEVICE_BRIDGE_OFFLINE");
    assert.equal(stream.state().status, "stopped");
  },
);
