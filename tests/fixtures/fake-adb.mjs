// A stand-in for the `adb` executable of the Android platform tools
// (tests/helpers/fake-android-sdk.js puts a launcher for it at
// `<sdk>/platform-tools/adb`). It answers the calls AgentPier makes:
//
//   adb version
//   adb -L tcp:localhost:<port> server nodaemon   the server as a foreground child
//   adb start-server | kill-server
//   adb devices
//   adb -s emulator-<n> shell getprop sys.boot_completed
//   adb -s emulator-<n> emu kill
//   adb -s emulator-<n> shell [-T] <command>
//   adb -s emulator-<n> exec-out screencap -p | uiautomator dump /dev/tty
//   adb -s emulator-<n> exec-out CLASSPATH=… app_process / … dev.agentpier.overview.Overview …
//                                                  the overview helper, once it was pushed
//   adb -s emulator-<n> install -r <file> | push <file> <path>
//   adb -s emulator-<n> shell CLASSPATH=… app_process / com.genymobile.scrcpy.Server …
//                                                  runs fake-scrcpy-server.mjs until it ends
//
// The server also answers adb's own protocol on its port, as far as AgentPier uses
// it: `host:transport:<serial>` and then `localabstract:scrcpy_<id>`, each a request
// of four hex digits of length and the text, answered `OKAY` or `FAIL` with a
// reason; afterwards the connection is the stream to the fake scrcpy server that
// listens under that name (`FAIL closed` while none does).
//
// What a device answers to the calls of the device tools is fake-android-device.mjs.
//
// Phones (a device bridge's adb, AGENTPIER-515) are state files `<state>/phone-<serial>.json`
// `{ state: "device" | "unauthorized" | "offline", serialno, model, manufacturer,
// release, sdk, transport: "usb" | "wifi", locked? }`; the test writes and removes
// them. The server then also answers `host:version` (`OKAY`, then `0004` and the
// version in four hex digits: `behaviour.json` `serverVersion`, 41 by default) and
// `host:track-devices-l` (`OKAY`, then the device list as adb's long listing, again
// whenever a phone file changes). A phone's `-s <serial>` calls answer `getprop`
// from its file and everything else as fake-android-device.mjs's device
// `phone-<serialno>`, so one phone on USB and on Wi-Fi is one device.
//
// Like the real client, a command that needs the server starts a daemonized one when
// none listens on the port; that daemon ignores SIGTERM and ends only on
// `kill-server`. The fake never uses adb's default port 5037: without a private port
// (`-L`, `-P` or ANDROID_ADB_SERVER_PORT) it refuses, so a caller that forgot the
// port fails its test. Every call is appended to `<state>/adb-calls.jsonl` with its
// environment; the devices are the fake emulators' state files in `<state>`.
// `behaviour.json` may hold `shell: { stdout, code, delayMs }` for shell commands.
import fs from "node:fs";
import net from "node:net";
import path from "node:path";
import { spawn } from "node:child_process";
import { fakeDevice } from "./fake-android-device.mjs";
import { fakeScrcpyServer } from "./fake-scrcpy-server.mjs";

const state = process.env.FAKE_ANDROID_STATE;
const argv = process.argv.slice(2);
const stop = (message, code = 1) => {
  if (message) console.error(message);
  process.exit(code);
};
const readJson = (file, fallback) => {
  try {
    return JSON.parse(fs.readFileSync(file, "utf8"));
  } catch {
    return fallback;
  }
};
if (!state) stop("fake adb: FAKE_ANDROID_STATE is not set", 70);
fs.appendFileSync(
  path.join(state, "adb-calls.jsonl"),
  JSON.stringify({
    argv,
    env: Object.fromEntries(
      Object.entries(process.env).filter(([name]) =>
        /^(?:HOME|TMPDIR|PATH|ANDROID_.*|ADB_.*)$/.test(name),
      ),
    ),
    pid: process.pid,
    umask: process.umask(),
  }) + "\n",
);

const args = [...argv];
let serial = null,
  port = Number(process.env.ANDROID_ADB_SERVER_PORT) || null;
while (["-s", "-L", "-P", "-H"].includes(args[0])) {
  const [flag, value] = args.splice(0, 2);
  if (flag === "-s") serial = value;
  if (flag === "-P") port = Number(value);
  if (flag === "-L") port = Number(/^tcp:(?:[^:]+:)?(\d+)$/.exec(value || "")?.[1]);
}
const [command, ...rest] = args;

if (command === "version") {
  console.log(
    `Android Debug Bridge version 1.0.41\nVersion ${process.env.FAKE_ANDROID_ADB || "0.0.0"}-fake\n` +
      `Installed as ${process.argv[1]}\nRunning on Fake`,
  );
  process.exit(0);
}
if (!Number.isInteger(port) || port === 5037)
  stop("fake adb: refusing to use adb's default server port; a private port is needed");

const alive = (pid) => {
  try {
    process.kill(pid, 0);
    return true;
  } catch (error) {
    return error.code === "EPERM";
  }
};
// One line to a loopback port and the first line of the answer: null when nothing
// listens there, "" when the listener does not answer.
const ask = (target, word) =>
  new Promise((resolve) => {
    const socket = net.connect(target, "127.0.0.1");
    let text = "",
      connected = false;
    const done = (answer) => {
      socket.destroy();
      resolve(answer);
    };
    socket.setTimeout(1000, () => done(""));
    socket.on("connect", () => {
      connected = true;
      socket.write(`${word}\n`);
    });
    socket.on("data", (chunk) => {
      text += chunk;
      if (text.includes("\n")) done(text.split("\n")[0]);
    });
    socket.on("error", () => done(connected ? "" : null));
    socket.on("close", () => done(text.trim()));
  });

// The phones of the state folder: `[{ serial, state, serialno, model, ... }]`.
function phones() {
  return fs
    .readdirSync(state)
    .map((name) => /^phone-(.+)\.json$/.exec(name)?.[1])
    .filter(Boolean)
    .map((serial) => ({
      serial,
      ...readJson(path.join(state, `phone-${serial}.json`), {}),
    }))
    .filter((phone) => typeof phone.state === "string")
    .sort((a, b) => a.serial.localeCompare(b.serial));
}
const phoneOf = (serial) => phones().find((phone) => phone.serial === serial) ?? null;

// The long listing of `adb devices -l` / `host:track-devices-l`.
function listing() {
  return phones()
    .map(
      (phone, index) =>
        `${phone.serial.padEnd(22)} ${phone.state}` +
        (phone.transport === "usb" ? " usb:1-1" : "") +
        (phone.state === "device"
          ? ` product:${phone.model ?? "phone"} model:${String(phone.model ?? "Phone").replace(/\s/g, "_")} device:fake`
          : "") +
        ` transport_id:${index + 1}\n`,
    )
    .join("");
}

// Sends the list now and whenever it changes, until the socket closes.
function track(socket) {
  let last = null;
  const send = () => {
    const body = listing();
    if (body === last) return;
    last = body;
    socket.write(`${Buffer.byteLength(body).toString(16).padStart(4, "0")}${body}`);
  };
  send();
  const timer = setInterval(send, 50);
  socket.once("close", () => clearInterval(timer));
}

const serverModes = ["server", "nodaemon", "fork-server"];
if (serverModes.includes(command)) {
  const daemon = [command, ...rest].includes("fork-server");
  const file = path.join(state, `adb-server-${port}.json`);
  const refuse = (socket, reason) =>
    socket.end(`FAIL${reason.length.toString(16).padStart(4, "0")}${reason}`);
  // adb's own protocol: requests of four hex digits of length and the text.
  const smart = (socket, first) => {
    let buffer = first,
      transport = null,
      piped = false;
    const read = () => {
      while (!piped && buffer.length >= 4) {
        const length = parseInt(buffer.subarray(0, 4).toString("latin1"), 16);
        if (!Number.isInteger(length)) return socket.destroy();
        if (buffer.length < 4 + length) return;
        const request = buffer.subarray(4, 4 + length).toString();
        buffer = buffer.subarray(4 + length);
        if (!transport && request === "host:version") {
          const version = Number(
            readJson(path.join(state, "behaviour.json"), {}).serverVersion ?? 41,
          );
          return socket.end(`OKAY0004${version.toString(16).padStart(4, "0")}`);
        }
        if (!transport && request === "host:track-devices-l") {
          socket.write("OKAY");
          return track(socket);
        }
        if (!transport) {
          const serial = /^host:transport:([\w.:-]+)$/.exec(request)?.[1];
          const running = serial?.startsWith("emulator-")
            ? alive(readJson(path.join(state, `${serial}.json`), {}).pid ?? -1)
            : phoneOf(serial)?.state === "device";
          if (!running) return refuse(socket, `device '${serial ?? ""}' not found`);
          transport = serial;
          socket.write("OKAY");
          continue;
        }
        const name = /^localabstract:(scrcpy_[0-9a-f]{8})$/.exec(request)?.[1];
        const target = name
          ? readJson(path.join(state, `scrcpy-${transport}-${name}.json`), null)
          : null;
        if (!target) return refuse(socket, "closed");
        piped = true;
        socket.off("data", onData);
        const stream = net.connect(target.port, "127.0.0.1");
        stream.setNoDelay(true);
        stream.once("connect", () => {
          socket.write("OKAY");
          if (buffer.length) stream.write(buffer);
          socket.pipe(stream);
          stream.pipe(socket);
        });
        stream.once("error", () => refuse(socket, "closed"));
        socket.once("close", () => stream.destroy());
        stream.once("close", () => socket.destroy());
      }
    };
    const onData = (chunk) => {
      buffer = Buffer.concat([buffer, chunk]);
      read();
    };
    socket.on("data", onData);
    read();
  };
  const server = net.createServer((socket) => {
    socket.setNoDelay(true);
    socket.on("error", () => {});
    socket.once("data", (chunk) => {
      if (/^[0-9a-f]{4}host:/.test(chunk.subarray(0, 9).toString("latin1")))
        return smart(socket, chunk);
      const word = String(chunk).trim();
      if (word === "ping") socket.end(`fake-adb ${process.pid}\n`);
      else if (word === "kill") socket.end("OK\n", () => process.exit(0));
      else socket.destroy();
    });
  });
  server.once("error", (error) =>
    stop(
      `adb: error: could not install *smartsocket* listener: cannot bind to 127.0.0.1:${port}: ` +
        `${error.code === "EADDRINUSE" ? "Address already in use" : error.code}`,
    ),
  );
  server.listen(port, "127.0.0.1", () => {
    fs.writeFileSync(file, JSON.stringify({ pid: process.pid, port, daemon }));
    process.on("exit", () => {
      if (readJson(file, null)?.pid === process.pid) fs.rmSync(file, { force: true });
    });
    // The daemon a client started ignores SIGTERM, as the real one does on Linux.
    if (daemon) process.on("SIGTERM", () => {});
  });
} else await client();

async function ensureServer() {
  const answer = await ask(port, "ping");
  if (answer?.startsWith("fake-adb ")) return;
  if (answer !== null) stop("adb: protocol fault (couldn't read status): Success");
  console.error(`* daemon not running; starting now at tcp:${port}`);
  spawn(
    process.execPath,
    [process.argv[1], "-L", `tcp:${port}`, "fork-server", "server"],
    {
      detached: true,
      stdio: "ignore",
    },
  ).unref();
  for (let attempt = 0; attempt < 200; attempt++) {
    if ((await ask(port, "ping"))?.startsWith("fake-adb ")) {
      console.error("* daemon started successfully");
      return;
    }
    await new Promise((resolve) => setTimeout(resolve, 25));
  }
  stop(`adb: cannot connect to daemon at tcp:${port}: Connection refused`);
}

function emulators() {
  return fs
    .readdirSync(state)
    .map((name) => /^emulator-(\d+)\.json$/.exec(name))
    .filter(Boolean)
    .map(([name, consolePort]) => ({
      serial: `emulator-${consolePort}`,
      ...readJson(path.join(state, name), {}),
    }))
    .filter((entry) => entry.pid && alive(entry.pid))
    .map((entry) => ({
      ...entry,
      booted: entry.bootAt !== null && Date.now() >= entry.bootAt,
    }))
    .sort((a, b) => a.consolePort - b.consolePort);
}

async function client() {
  if (command === "kill-server") {
    const answer = await ask(port, "kill");
    if (answer === null)
      stop(`cannot connect to daemon at tcp:${port}: Connection refused`);
    if (answer !== "OK") stop("adb: protocol fault (couldn't read status): Success");
    // The port is free once the server is gone.
    for (let attempt = 0; attempt < 200 && (await ask(port, "ping")) !== null; attempt++)
      await new Promise((resolve) => setTimeout(resolve, 10));
    process.exit(0);
  }
  if (command === "start-server") {
    await ensureServer();
    process.exit(0);
  }
  if (
    ![
      "devices",
      "shell",
      "emu",
      "exec-out",
      "install",
      "push",
      "pair",
      "connect",
      "disconnect",
    ].includes(command)
  )
    stop(`adb: unknown command ${command ?? ""}`.trimEnd());
  await ensureServer();
  // Wireless debugging, as far as the words go: nothing is paired or connected.
  if (command === "pair") {
    console.log(`Successfully paired to ${rest[0]} [guid=adb-FAKE-guid]`);
    process.exit(0);
  }
  if (command === "connect") {
    console.log(`connected to ${rest[0]}`);
    process.exit(0);
  }
  if (command === "disconnect") {
    console.log(rest[0] ? `disconnected ${rest[0]}` : "disconnected everything");
    process.exit(0);
  }
  const running = emulators();
  if (command === "devices") {
    console.log("List of devices attached");
    for (const device of running)
      console.log(`${device.serial}\t${device.booted ? "device" : "offline"}`);
    for (const phone of phones()) console.log(`${phone.serial}\t${phone.state}`);
    console.log("");
    process.exit(0);
  }
  if (serial && !serial.startsWith("emulator-")) await onPhone(serial);
  if (!serial && running.length !== 1)
    stop(
      running.length
        ? "adb: more than one device/emulator"
        : "adb: no devices/emulators found",
    );
  const device = serial ? running.find((entry) => entry.serial === serial) : running[0];
  if (!device) stop(`adb: device '${serial}' not found`);
  if (command === "emu") {
    if (rest[0] !== "kill") stop(`adb: unknown emulator command ${rest.join(" ")}`);
    const answer = await ask(device.consolePort, "kill");
    if (answer === null)
      stop(
        `error: could not connect to TCP port ${device.consolePort}: Connection refused`,
      );
    console.log("OK: killing emulator, bye bye\nOK");
    process.exit(0);
  }
  if (rest.join(" ") === "getprop sys.boot_completed") {
    console.log(device.booted ? "1" : "");
    process.exit(0);
  }
  const shell = readJson(path.join(state, "behaviour.json"), {}).shell || {};
  if (shell.delayMs) await new Promise((resolve) => setTimeout(resolve, shell.delayMs));
  const phone = fakeDevice(state, device.serial);
  // `-T` asks for no terminal; the fake has none anyway.
  if (command === "shell" && rest[0] === "-T") rest.shift();
  // The helper on the device: it runs until its sockets close.
  const helper =
    command === "shell" && rest.length === 1
      ? /^CLASSPATH=(\S+) app_process \/ com\.genymobile\.scrcpy\.Server (\S+) (.+)$/.exec(
          rest[0],
        )
      : null;
  if (helper)
    await fakeScrcpyServer({
      state,
      serial: device.serial,
      phone,
      classpath: helper[1],
      version: helper[2],
      words: helper[3].split(" "),
    });
  // The device tools hand `shell` one string; a scripted answer comes first.
  const answer =
    command === "shell"
      ? shell.stdout === undefined && shell.code === undefined && rest.length === 1
        ? phone.shell(rest[0])
        : null
      : command === "exec-out"
        ? ((bytes) => bytes && { stdout: bytes, stderr: "", code: 0 })(
            phone.execOut(rest),
          )
        : command === "install"
          ? phone.install(rest.at(-1))
          : phone[command](rest[0], rest[1]);
  if (answer) {
    process.stderr.write(answer.stderr);
    process.stdout.write(answer.stdout, () => process.exit(answer.code));
  } else if (command !== "shell")
    stop(`adb: unknown command ${command} ${rest.join(" ")}`);
  else
    process.stdout.write(shell.stdout ?? `${rest.join(" ")}\n`, () =>
      process.exit(shell.code ?? 0),
    );
}

// A call on phone `serial`: `getprop` from its file, everything else as its device.
async function onPhone(serial) {
  const found = phoneOf(serial);
  if (!found) stop(`adb: device '${serial}' not found`);
  if (found.state === "unauthorized")
    stop(
      "adb: device unauthorized.\nThis adb server's $ADB_VENDOR_KEYS is not set\n" +
        "Try 'adb kill-server' if that seems wrong.\n" +
        "Otherwise check for a confirmation dialog on your device.",
    );
  if (found.state !== "device") stop(`adb: device offline`);
  if (command === "shell" && rest[0] === "-T") rest.shift();
  const props = {
    "ro.serialno": found.serialno,
    "ro.product.model": found.model,
    "ro.product.manufacturer": found.manufacturer,
    "ro.build.version.release": found.release,
    "ro.build.version.sdk": found.sdk,
  };
  if (command === "shell" && /^getprop(?: [\w.]+)?$/.test(rest.join(" "))) {
    const name = rest.join(" ").split(" ")[1];
    const text = name
      ? `${props[name] ?? ""}\n`
      : Object.entries(props)
          .map(([key, value]) => `[${key}]: [${value ?? ""}]\n`)
          .join("");
    process.stdout.write(text, () => process.exit(0));
    return new Promise(() => {});
  }
  const shell = readJson(path.join(state, "behaviour.json"), {}).shell || {};
  if (shell.delayMs) await new Promise((resolve) => setTimeout(resolve, shell.delayMs));
  const device = fakeDevice(state, `phone-${found.serialno}`);
  if (command === "shell" && rest.join(" ") === "dumpsys window") {
    // `locked`: true, false or a fixture's name ("swipe-locked", "occluded").
    const name =
      typeof found.locked === "string"
        ? `dumpsys-window-${found.locked}.txt`
        : found.locked
          ? "dumpsys-window-locked.txt"
          : "dumpsys-window-unlocked.txt";
    process.stdout.write(
      fs.readFileSync(new URL(`./android/${name}`, import.meta.url)),
      () => process.exit(0),
    );
    return new Promise(() => {});
  }
  const helper =
    command === "shell" && rest.length === 1
      ? /^CLASSPATH=(\S+) app_process \/ com\.genymobile\.scrcpy\.Server (\S+) (.+)$/.exec(
          rest[0],
        )
      : null;
  if (helper) {
    await fakeScrcpyServer({
      state,
      serial,
      phone: device,
      classpath: helper[1],
      version: helper[2],
      words: helper[3].split(" "),
    });
    process.exit(0);
  }
  const answer =
    command === "shell"
      ? shell.stdout === undefined && shell.code === undefined && rest.length === 1
        ? device.shell(rest[0])
        : null
      : command === "exec-out"
        ? ((bytes) => bytes && { stdout: bytes, stderr: "", code: 0 })(
            device.execOut(rest),
          )
        : command === "install"
          ? device.install(rest.at(-1))
          : command === "push"
            ? device.push(rest[0], rest[1])
            : null;
  if (answer) {
    process.stderr.write(answer.stderr);
    process.stdout.write(answer.stdout, () => process.exit(answer.code));
  } else if (command !== "shell")
    stop(`adb: unknown command ${command} ${rest.join(" ")}`);
  else
    process.stdout.write(shell.stdout ?? `${rest.join(" ")}\n`, () =>
      process.exit(shell.code ?? 0),
    );
  return new Promise(() => {});
}
