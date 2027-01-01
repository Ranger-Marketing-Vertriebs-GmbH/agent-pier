// A stand-in for WebDriverAgent's runner on a simulator, started by the fake
// `simctl launch` of the runner's bundle id (tests/fixtures/fake-xcrun.mjs) as the
// real one is: a process of its own, configured by the SIMCTL_CHILD_* environment.
//
//   node fake-wda.mjs --udid <udid> --state <dir> --app <path of the runner>
//
// Like the real runner it listens on USE_PORT (HTTP) and MJPEG_SERVER_PORT (the
// MJPEG broadcaster), both on USE_IP. It refuses to start unless USE_IP is
// 127.0.0.1, so a bridge that would expose WDA to the network fails its test.
//
// Routes, as far as the bridge calls them (client/ios/wda-runner.js):
//   GET  /status                       { value: { ready: true, build }, sessionId }
//   POST /session                      { value: { sessionId }, sessionId }
//   GET  /source?format=json           <state>/wda-source.json, or a small tree
//   GET  /wda/screen                   <state>/wda-screen.json, or 402x874 at scale 3
//   POST /session/:id/actions          recorded
//   POST /session/:id/wda/keys         recorded
//   POST /session/:id/appium/settings  recorded; mjpegServerFramerate sets the rate
//   POST /wda/homescreen, /wda/lock, /wda/unlock; GET /wda/locked
// A request for another session answers 404 "invalid session id" as WDA does.
//
// The MJPEG server sends WDA's multipart format (`--BoundaryString` parts with
// Content-Length) from numbered fake JPEGs while a client is connected.
//
// With --iphone it stands in for the runner on a real iPhone, started by the fake
// `xcodebuild test-without-building` (fake-xcodebuild-device.mjs) with
// `--parent <pid> --device-port <port> --device-mjpeg-port <port>`: it listens on
// ports of this machine (USE_PORT 0) and names them in <state>/ports.json under the
// phone's ports, for the fake usbmuxd (fake-usbmuxd.mjs). It then also answers
//   GET  /screenshot                   a base64 PNG (fake-xcode.js `fakePng`)
//   POST /session/:id/wda/pressButton  recorded (volumeUp, volumeDown, home)
//   POST /session/:id/url              recorded
//   GET  /wda/activeAppInfo            <state>/wda-active.json, or SpringBoard
// takes the lock state from the phone's `locked` in iphones.json (`/wda/unlock`
// unlocks only a phone without `passcode`; with one it fails as the real one
// does after its 7 s), reports WDA_PRODUCT_BUNDLE_IDENTIFIER
// (or Facebook's id) and a Wi-Fi address in /status as the real one does, and ends
// with its parent or the test's folder.
//
// <state>/wda-log.jsonl gets one line per request: { udid, port, method, path, body }.
// <state>/wda-behaviour.json { fail: { "<METHOD> <path>": { status, error } },
// startMs, frameBytes, sourceMs, slowStatus: { nth, ms } } changes the answers
// (`sourceMs`: a slow tree; `slowStatus`: the process's nth /status takes `ms`).
// An iPhone's runner, like the real one, handles one route at a time. The process ends by itself once its
// simulator is no longer booted in the fake's devices.json, or the state folder is
// gone, so a test never leaves one behind.
import fs from "node:fs";
import http from "node:http";
import path from "node:path";
import { randomUUID } from "node:crypto";

const args = process.argv.slice(2);
const option = (name) => {
  const at = args.indexOf(`--${name}`);
  return at >= 0 ? args[at + 1] : undefined;
};
const udid = option("udid");
const state = option("state");
const iphone = args.includes("--iphone");
const parent = Number(option("parent"));
const host = process.env.USE_IP;
const port = Number(process.env.USE_PORT);
const mjpegPort = Number(process.env.MJPEG_SERVER_PORT);
if (host !== "127.0.0.1") {
  process.stderr.write(`fake WDA: refusing to listen on ${host ?? "every address"}\n`);
  process.exit(65);
}
if (!Number.isInteger(port) || !Number.isInteger(mjpegPort)) {
  process.stderr.write("fake WDA: USE_PORT and MJPEG_SERVER_PORT are required\n");
  process.exit(64);
}

const read = (name, fallback) => {
  try {
    return JSON.parse(fs.readFileSync(path.join(state, name), "utf8"));
  } catch {
    return fallback;
  }
};
// Written whole, then renamed: the fake usbmuxd, the fake test session and the
// tracker's devicectl read these files at any moment, and half a phone list reads
// as no phone, which is a phone unplugged.
const write = (name, text) => {
  const file = path.join(state, name);
  const temporary = `${file}.${process.pid}.tmp`;
  fs.writeFileSync(temporary, text);
  fs.renameSync(temporary, file);
};
const behaviour = () => read("wda-behaviour.json", {});
const log = (entry) => {
  try {
    fs.appendFileSync(
      path.join(state, "wda-log.jsonl"),
      `${JSON.stringify({ udid, port, ...entry })}\n`,
    );
  } catch {}
};

let sessionId = null;
let framerate = 10;
let locked = false;
const phones = () => read("iphones.json", []);
const phone = () => phones().find((entry) => entry.udid === udid) ?? {};
const setPhone = (change) => {
  const list = phones();
  const found = list.find((entry) => entry.udid === udid);
  if (!found) return;
  Object.assign(found, change);
  write("iphones.json", `${JSON.stringify(list, null, 2)}\n`);
};
const isLocked = () => (iphone ? phone().locked === true : locked);
const fakePng = () =>
  Buffer.concat([Buffer.from("89504e470d0a1a0a", "hex"), Buffer.from(`fake ${udid}`)]);
const DEFAULT_SOURCE = {
  type: "Application",
  label: "Home",
  name: "Home",
  isVisible: "1",
  isAccessible: "0",
  rect: { x: 0, y: 0, width: 402, height: 874 },
  children: [
    {
      type: "Icon",
      label: "Safari",
      name: "Safari",
      isVisible: "1",
      isAccessible: "1",
      rect: { x: 100, y: 200, width: 64, height: 64 },
    },
  ],
};

const answer = (response, status, value, id = sessionId) => {
  response.writeHead(status, { "content-type": "application/json" });
  response.end(JSON.stringify({ value, sessionId: id }));
};

function body(request) {
  return new Promise((resolve) => {
    const chunks = [];
    request.on("data", (chunk) => chunks.push(chunk));
    request.on("end", () => {
      const text = Buffer.concat(chunks).toString("utf8");
      try {
        resolve(text ? JSON.parse(text) : null);
      } catch {
        resolve(text);
      }
    });
  });
}

// One route at a time on an iPhone, as WDA's main thread serves them.
let queue = Promise.resolve();
let statusReads = 0;
const server = http.createServer((request, response) => {
  if (!iphone) return handle(request, response);
  const turn = queue.then(() => handle(request, response));
  queue = turn.catch(() => {});
  return turn;
});
async function handle(request, response) {
  const url = new URL(request.url, "http://wda");
  const value = await body(request);
  const route = `${request.method} ${url.pathname.replace(/\/session\/[^/]+/, "/session/:id")}`;
  log({ method: request.method, path: url.pathname, body: value });
  const forced = behaviour().fail?.[route];
  if (forced)
    return answer(response, forced.status ?? 500, {
      error: forced.error ?? "unknown error",
      message: forced.message ?? "forced",
    });
  const session = /^\/session\/([^/]+)\//.exec(url.pathname)?.[1];
  if (session !== undefined && session !== sessionId)
    return answer(response, 404, { error: "invalid session id", message: session }, null);
  switch (route) {
    case "GET /status": {
      const slow = behaviour().slowStatus;
      if (slow && ++statusReads === slow.nth)
        await new Promise((resolve) => setTimeout(resolve, slow.ms));
      return answer(
        response,
        200,
        iphone
          ? {
              ready: true,
              state: "success",
              device: "iphone",
              build: {
                version: "16.15.3",
                time: "Nov 30 2026 09:12:28",
                productBundleIdentifier:
                  process.env.WDA_PRODUCT_BUNDLE_IDENTIFIER ??
                  "com.facebook.WebDriverAgentRunner",
              },
              ios: { ip: "192.0.2.10" },
              os: { name: "iOS", version: "27.2.1", sdkVersion: "26.4" },
            }
          : {
              ready: true,
              state: "success",
              build: { version: "16.15.3" },
              os: { name: "iOS", version: "26.5" },
            },
      );
    }
    case "GET /screenshot":
      return answer(response, 200, fakePng().toString("base64"));
    case "GET /wda/activeAppInfo":
      return answer(
        response,
        200,
        read("wda-active.json", { bundleId: "com.apple.springboard", name: "" }),
      );
    case "POST /session":
      sessionId = randomUUID().toUpperCase();
      return answer(response, 200, { sessionId, capabilities: {} });
    case "GET /source":
      if (behaviour().sourceMs)
        await new Promise((resolve) => setTimeout(resolve, behaviour().sourceMs));
      return answer(response, 200, read("wda-source.json", DEFAULT_SOURCE));
    case "GET /wda/screen":
      return answer(
        response,
        200,
        read("wda-screen.json", { screenSize: { width: 402, height: 874 }, scale: 3 }),
      );
    case "POST /session/:id/appium/settings": {
      const rate = value?.settings?.mjpegServerFramerate;
      if (Number.isInteger(rate) && rate > 0) framerate = rate;
      return answer(response, 200, value?.settings ?? {});
    }
    case "GET /wda/locked":
      return answer(response, 200, isLocked());
    case "POST /wda/lock":
      if (iphone) setPhone({ locked: true });
      locked = true;
      return answer(response, 200, null);
    case "POST /wda/unlock":
      // A passcode is the owner's alone: XCTest cannot enter it.
      // Real WDA gives up after about 7 s on a passcode phone.
      if (iphone) {
        if (phone().locked && phone().passcode)
          return answer(response, 500, {
            error: "unknown error",
            message: "Timed out while waiting until the screen gets unlocked",
          });
        setPhone({ locked: false });
      } else locked = false;
      return answer(response, 200, null);
    case "POST /session/:id/wda/pressButton":
    case "POST /session/:id/url":
    case "POST /session/:id/actions":
    case "POST /session/:id/wda/keys":
    case "POST /wda/homescreen":
      return answer(response, 200, null);
    default:
      return answer(response, 404, { error: "unknown command", message: route });
  }
}

// A JPEG of the screen at WDA's scaling of 50 % (tests/fixtures/ios/), with the
// frame's number (and padding when asked) in comment segments after its start, so
// every frame differs and still decodes.
const screen = fs.readFileSync(new URL("./ios/screen-603x1311.jpg", import.meta.url));
const comment = (bytes) => {
  const segments = [];
  for (let at = 0; at < bytes.length; at += 65533) {
    const part = bytes.subarray(at, at + 65533);
    const head = Buffer.from([0xff, 0xfe, 0, 0]);
    head.writeUInt16BE(part.length + 2, 2);
    segments.push(head, part);
  }
  return segments;
};
const frame = (n) =>
  Buffer.concat([
    Buffer.from([0xff, 0xd8]),
    ...comment(Buffer.from(`frame ${n} ${udid}`)),
    ...comment(Buffer.alloc(behaviour().frameBytes ?? 0, 0x20)),
    screen.subarray(2),
  ]);

const mjpeg = http.createServer((request, response) => {
  log({ method: request.method, path: "mjpeg" });
  response.writeHead(200, {
    Server: "WDA MJPEG Server",
    Connection: "close",
    "Content-Type": "multipart/x-mixed-replace; boundary=--BoundaryString",
  });
  let n = 0;
  let timer = null;
  const next = () => {
    const jpeg = frame(++n);
    response.write(
      `--BoundaryString\r\nContent-type: image/jpeg\r\nContent-Length: ${jpeg.length}\r\n\r\n`,
    );
    response.write(jpeg);
    response.write("\r\n\r\n");
    timer = setTimeout(next, Math.max(1, Math.round(1000 / framerate)));
  };
  next();
  request.on("close", () => clearTimeout(timer));
});

// Ends with its simulator (shut down, erased, deleted) or with the test's folder; an
// iPhone's with its test session (the parent) or the test's folder.
function parentAlive() {
  try {
    process.kill(parent, 0);
    return true;
  } catch {
    return false;
  }
}
function booted() {
  if (!fs.existsSync(state)) return false;
  if (iphone) return !Number.isInteger(parent) || parentAlive();
  const devices = read("devices.json", null);
  if (!devices) return true;
  for (const list of Object.values(devices.devices ?? {}))
    for (const device of list) if (device.udid === udid) return device.state === "Booted";
  return false;
}
setInterval(() => {
  if (!booted()) process.exit(0);
}, 100).unref();
process.on("SIGTERM", () => process.exit(0));

// An iPhone's runner names the ports it got under the phone's own (fake-usbmuxd.mjs).
const devicePorts = [option("device-port"), option("device-mjpeg-port")];
const routes = (change) => {
  const ports = read("ports.json", {});
  ports[udid] = change(ports[udid] ?? {});
  try {
    write("ports.json", JSON.stringify(ports));
  } catch {}
};
const listen = (target, listenPort) =>
  new Promise((resolve) => target.listen(listenPort, host, resolve));
const startMs = behaviour().startMs ?? 0;
setTimeout(async () => {
  await Promise.all([listen(server, port), listen(mjpeg, mjpegPort)]);
  if (iphone && devicePorts[0])
    routes((ports) => ({
      ...ports,
      [devicePorts[0]]: server.address().port,
      [devicePorts[1]]: mjpeg.address().port,
    }));
}, startMs);
if (iphone)
  process.on("exit", () =>
    routes((ports) => {
      const rest = { ...ports };
      for (const devicePort of devicePorts)
        if (rest[devicePort] === server.address()?.port) delete rest[devicePort];
        else if (rest[devicePort] === mjpeg.address()?.port) delete rest[devicePort];
      return rest;
    }),
  );
// Keeps the process alive while it waits to listen.
setInterval(() => {}, 1 << 30);
