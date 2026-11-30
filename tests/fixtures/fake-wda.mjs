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
// <state>/wda-log.jsonl gets one line per request: { udid, port, method, path, body }.
// <state>/wda-behaviour.json { fail: { "<METHOD> <path>": { status, error } },
// startMs, frameBytes } changes the answers. The process ends by itself once its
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

const server = http.createServer(async (request, response) => {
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
    case "GET /status":
      return answer(response, 200, {
        ready: true,
        state: "success",
        build: { version: "16.15.3" },
        os: { name: "iOS", version: "26.5" },
      });
    case "POST /session":
      sessionId = randomUUID().toUpperCase();
      return answer(response, 200, { sessionId, capabilities: {} });
    case "GET /source":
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
      return answer(response, 200, locked);
    case "POST /wda/lock":
      locked = true;
      return answer(response, 200, null);
    case "POST /wda/unlock":
      locked = false;
      return answer(response, 200, null);
    case "POST /session/:id/actions":
    case "POST /session/:id/wda/keys":
    case "POST /wda/homescreen":
      return answer(response, 200, null);
    default:
      return answer(response, 404, { error: "unknown command", message: route });
  }
});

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

// Ends with its simulator (shut down, erased, deleted) or with the test's folder.
function booted() {
  if (!fs.existsSync(state)) return false;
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

const startMs = behaviour().startMs ?? 0;
setTimeout(() => {
  server.listen(port, host);
  mjpeg.listen(mjpegPort, host);
}, startMs);
// Keeps the process alive while it waits to listen.
setInterval(() => {}, 1 << 30);
