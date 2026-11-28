import zlib from "node:zlib";
import { expect } from "./browser-test.js";
import { device, installed, view } from "./devices-fixture.js";
import { h264Stream } from "./h264-fixture.js";
import { isLiveStubRequest, liveStubOf } from "./live-stub.js";
import { operationsFixture } from "../browser/operations-fixture.js";

// The owner's live view of a device (web/features/devices/view/) against a stubbed
// device stream (`/api/devices/<id>/stream`, server/http/device-websocket.js) and the
// device routes: device-view.spec.js and the specs of the chat strips.

export const pixel = "d-0000000000a1";

const crcTable = Array.from({ length: 256 }, (_, n) => {
  let c = n;
  for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
  return c >>> 0;
});
function crc(buffer) {
  let c = 0xffffffff;
  for (const byte of buffer) c = crcTable[(c ^ byte) & 0xff] ^ (c >>> 8);
  return (c ^ 0xffffffff) >>> 0;
}
function chunk(type, data) {
  const head = Buffer.alloc(4);
  head.writeUInt32BE(data.length);
  const body = Buffer.concat([Buffer.from(type), data]);
  const tail = Buffer.alloc(4);
  tail.writeUInt32BE(crc(body));
  return Buffer.concat([head, body, tail]);
}

/**
 * A real PNG of `width` x `height`: a phone screen in bands (a status bar, a title, a
 * list, a navigation bar), so a screenshot shows a picture with the device's
 * proportions and a test sees whether the browser decodes it.
 */
export function screenPng(width = 720, height = 1600) {
  const bands = [
    [0.04, [32, 34, 40]],
    [0.12, [56, 96, 168]],
    [0.92, [236, 238, 242]],
    [1, [24, 26, 30]],
  ];
  const row = (y) => {
    const line = Buffer.alloc(1 + width * 3);
    const [, colour] = bands.find(([end]) => y / height < end);
    const stripe = y / height > 0.14 && y / height < 0.9 && Math.floor(y / 96) % 2;
    for (let x = 0; x < width; x++) {
      const inset = stripe && x > width * 0.08 && x < width * 0.92;
      const [r, g, b] = inset ? [205, 210, 220] : colour;
      line.writeUInt8(r, 1 + x * 3);
      line.writeUInt8(g, 2 + x * 3);
      line.writeUInt8(b, 3 + x * 3);
    }
    return line;
  };
  const header = Buffer.alloc(13);
  header.writeUInt32BE(width, 0);
  header.writeUInt32BE(height, 4);
  header.writeUInt8(8, 8);
  header.writeUInt8(2, 9);
  const rows = Buffer.concat(Array.from({ length: height }, (_, y) => row(y)));
  return Buffer.concat([
    Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
    chunk("IHDR", header),
    chunk("IDAT", zlib.deflateSync(rows)),
    chunk("IEND", Buffer.alloc(0)),
  ]);
}

/** One frame as the server sends it: header length, JSON header, the PNG. */
export function frame(seq, width, height, png) {
  const header = Buffer.from(
    JSON.stringify({ seq, width, height, mimeType: "image/png" }),
  );
  const length = Buffer.alloc(4);
  length.writeUInt32BE(header.length);
  return Buffer.concat([length, header, png]);
}

/**
 * A video message as the server sends it (device-video-stream.js): the session's
 * size (kind 1), or a config packet, key frame or delta frame (2, 3, 4) with its
 * time in microseconds.
 */
export function videoMessage(kind, payload, pts = 0) {
  if (kind === 1) {
    const bytes = Buffer.alloc(9);
    bytes[0] = 1;
    bytes.writeUInt32BE(payload.width, 1);
    bytes.writeUInt32BE(payload.height, 5);
    return bytes;
  }
  const head = Buffer.alloc(9);
  head[0] = kind;
  head.writeBigUInt64BE(BigInt(pts), 1);
  return Buffer.concat([head, payload]);
}

/** The picture loaded and decoded (the page's CSP allows blob: images). */
export const decoded = (picture) =>
  expect
    .poll(() => picture.evaluate((img) => img.complete && img.naturalWidth))
    .toBeGreaterThan(0);

/**
 * Stubs the device routes of `page` and the stream of device `id`. Call it after the
 * page's own fixture, or leave `app` true to get the settings fixture
 * (operations-fixture.js). Returns the stub:
 *
 * - `commands`: every message the page sent, in order; `connects`: how many sockets.
 * - `requests`: the device routes' writes (`{ method, path }`).
 * - `push(patch)`: sends a state with `patch` merged in; `sendFrame()`; `error(code)`;
 *   `close(code)` closes every socket.
 * - `devices`: the device list the routes answer, changed in place by `list(patch)`.
 * - With `video: true` the stub answers a view that asks for video as a server with
 *   a running video session does: the session's size, the config packet and a key
 *   frame of real H.264 (h264-fixture.js), and no pictures. `videoKey(shades)` sends
 *   a further key frame (grey bands, top to bottom), `videoDelta()` a frame that
 *   changes nothing, `videoBroken()` a key frame no decoder takes. `wanted` is what
 *   the page last asked for (`true`, `false`, or null while it never asked).
 *
 * The stub answers like the server: `take` (refused with DEVICE_LEASE_HELD while
 * another login holds, unless it says `move`), `extend`, `handBack`, input without the
 * lease (DEVICE_NOT_HOLDER), and `refuse[type]`, a code that answers that command.
 */
export async function deviceView(
  page,
  {
    id = pixel,
    name = "Pixel test",
    status = "live",
    failure = null,
    screen = { width: 720, height: 1600 },
    control = { held: false, mine: false },
    takeoverRequests = [],
    recentUsers = [],
    refuse = {},
    closeWith = null,
    video = false,
    app = true,
    now = Date.now,
    listed = {},
  } = {},
) {
  if (app) await operationsFixture(page);
  // A device that is not up yet reports no screen; its frames have a size all the same.
  const size = screen ?? { width: 720, height: 1600 };
  const png = screenPng(size.width, size.height);
  const sockets = new Set();
  const stub = {
    commands: [],
    requests: [],
    connects: 0,
    state: { id, name, status, failure, screen, frameMs: 350, control, takeoverRequests },
    devices: [
      device({
        id,
        name,
        state: status === "live" ? "running" : status === "busy" ? "stopped" : status,
        failure,
        takeoverRequests,
        recentUsers,
        ...listed,
      }),
    ],
    seq: 0,
    wanted: null,
  };
  const send = (ws, message) => ws.send(JSON.stringify(message));
  const stream = video ? h264Stream(size.width, size.height) : null;
  let pts = 0;
  // The views that are shown video: they asked, and the stub serves it.
  const watching = new Set();
  const videoStart = (ws, shades) => {
    ws.send(videoMessage(1, size));
    ws.send(videoMessage(2, stream.config));
    ws.send(videoMessage(3, stream.key(shades), (pts += 33333)));
  };
  stub.videoKey = (shades) => {
    for (const ws of watching) videoStart(ws, shades);
  };
  stub.videoDelta = () => {
    const bytes = videoMessage(4, stream.delta(), (pts += 33333));
    for (const ws of watching) ws.send(bytes);
  };
  stub.videoBroken = () => {
    // The start of an IDR slice, and then nothing a decoder can read.
    const bytes = videoMessage(
      3,
      Buffer.concat([Buffer.from([0, 0, 0, 1, 0x65]), Buffer.alloc(64, 0xff)]),
      (pts += 33333),
    );
    for (const ws of watching) ws.send(bytes);
  };
  stub.push = (patch = {}) => {
    stub.state = { ...stub.state, ...patch };
    for (const ws of sockets) send(ws, { type: "state", state: stub.state });
  };
  stub.sendFrame = () => {
    stub.seq++;
    for (const ws of sockets)
      if (!watching.has(ws)) ws.send(frame(stub.seq, size.width, size.height, png));
  };
  stub.error = (code) => {
    for (const ws of sockets) send(ws, { type: "error", code });
  };
  stub.close = (code) => {
    for (const ws of [...sockets]) {
      sockets.delete(ws);
      ws.close({ code });
    }
  };
  stub.list = (patch) => {
    stub.devices = stub.devices.map((entry) =>
      entry.id === id ? { ...entry, ...patch } : entry,
    );
  };
  await page.route(/\/api\/devices(\/[^?]*)?$/, async (route) => {
    const request = route.request();
    const method = request.method();
    const target = new URL(request.url()).pathname.slice("/api/devices".length);
    if (method === "GET")
      return route.fulfill({
        json: target === "/installation" ? installed() : view(stub.devices),
      });
    if (isLiveStubRequest(request)) return route.fulfill({ status: 404, json: {} });
    stub.requests.push({ method, path: target });
    // The server pushes the `devices` topic with every such change: the live stub
    // reads it now, not at its next interval (which is as long as an assertion waits).
    const pushed = () =>
      void liveStubOf(page)
        ?.reread("devices")
        .catch(() => {});
    if (method === "DELETE" && target.endsWith("/takeover-requests")) {
      stub.list({ takeoverRequests: [] });
      stub.push({ takeoverRequests: [] });
      await route.fulfill({ status: 204, body: "" });
      return pushed();
    }
    if (method === "POST" && target.endsWith("/start")) {
      stub.list({ state: "starting" });
      stub.push({ status: "starting" });
      await route.fulfill({ status: 202, json: stub.devices[0] });
      return pushed();
    }
    return route.fulfill({ status: 404, json: { code: "DEVICE_NOT_FOUND" } });
  });
  await page.routeWebSocket(`**/api/devices/${id}/stream`, (ws) => {
    stub.connects++;
    if (closeWith !== null && stub.connects <= (closeWith.times ?? 1))
      return ws.close({ code: closeWith.code });
    sockets.add(ws);
    ws.onClose(() => {
      sockets.delete(ws);
      watching.delete(ws);
    });
    ws.onMessage((message) => {
      const command = JSON.parse(message);
      stub.commands.push(command);
      const held = stub.state.control;
      if (refuse[command.type])
        return send(ws, { type: "error", code: refuse[command.type] });
      if (command.type === "visible") return undefined;
      if (command.type === "video") {
        stub.wanted = command.wanted === true;
        if (!video) return undefined;
        if (stub.wanted) {
          watching.add(ws);
          if (stub.state.status === "live") videoStart(ws);
        } else watching.delete(ws);
        return undefined;
      }
      if (command.type === "take") {
        if (held.held && !held.mine && !command.move)
          return send(ws, { type: "error", code: "DEVICE_LEASE_HELD" });
        return stub.push({
          control: { held: true, mine: true, warning: false, expiresAt: now() + 600000 },
          takeoverRequests: [],
        });
      }
      if (command.type === "handBack")
        return stub.push({ control: { held: false, mine: false } });
      if (!held.mine) return send(ws, { type: "error", code: "DEVICE_NOT_HOLDER" });
      if (command.type === "extend")
        return stub.push({
          control: { held: true, mine: true, warning: false, expiresAt: now() + 600000 },
        });
      return undefined;
    });
    send(ws, { type: "state", state: stub.state });
    // A stub with video serves a view its video once it asks, and no picture before.
    if (stub.state.status === "live" && !video) {
      stub.seq++;
      ws.send(frame(stub.seq, size.width, size.height, png));
    }
  });
  return stub;
}
