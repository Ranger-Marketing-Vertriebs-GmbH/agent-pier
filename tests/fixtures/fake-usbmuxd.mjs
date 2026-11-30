// A stand-in for the Mac's usbmuxd (client/ios/usbmux.js speaks to it) on a socket
// of a test's own, over the fake Xcode's state (tests/helpers/fake-xcode.js), so a
// phone the test plugs in or out there is seen here too. Nothing here reaches the
// Mac's real usbmuxd or a phone.
//
//   node fake-usbmuxd.mjs --socket <path> --state <dir>
//   or startFakeUsbmuxd({ socketPath, state }) -> { close() }
//
// - ListDevices lists the phones of <state>/iphones.json with a transport: "wired"
//   as ConnectionType USB, "localNetwork" as Network. DeviceID is the phone's place
//   in that file, plus one. SerialNumber is the udid; USBSerialNumber and
//   LocationID are there as on a real Mac, so a client that passes them on fails
//   its test.
// - Connect { DeviceID, PortNumber } decodes the port from network byte order and
//   pipes the socket to 127.0.0.1:<port> of <state>/ports.json
//   `{ <udid>: { "<device port>": <port on this machine> } }` (the fake WDA of an
//   iPhone writes its ports there): Number 0, then the bytes; 3 when the port is
//   not there or refuses; 2 for an unknown device.
// - A phone unplugged in the state (no transport) closes its open connections
//   within 100 ms, as usbmuxd does.
// - <state>/usbmux-log.jsonl gets { MessageType, DeviceID, PortNumber } per request.
import fs from "node:fs";
import net from "node:net";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { parseXmlPlist } from "../../server/features/device-bridges/client/ios/plist-xml.js";

const CONNECTIONS = { wired: "USB", localNetwork: "Network" };

const plist = (body) =>
  `<?xml version="1.0" encoding="UTF-8"?>\n<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">\n<plist version="1.0">\n${body}\n</plist>\n`;
const frame = (xml, tag) => {
  const body = Buffer.from(xml);
  const header = Buffer.alloc(16);
  header.writeUInt32LE(16 + body.length, 0);
  header.writeUInt32LE(1, 4);
  header.writeUInt32LE(8, 8);
  header.writeUInt32LE(tag, 12);
  return Buffer.concat([header, body]);
};
const result = (number) =>
  plist(
    `<dict><key>MessageType</key><string>Result</string><key>Number</key><integer>${number}</integer></dict>`,
  );

export function startFakeUsbmuxd({ socketPath, state }) {
  const read = (name, fallback) => {
    try {
      return JSON.parse(fs.readFileSync(path.join(state, name), "utf8"));
    } catch {
      return fallback;
    }
  };
  const devices = () =>
    read("iphones.json", [])
      .map((phone, at) => ({ ...phone, deviceId: at + 1 }))
      .filter((phone) => CONNECTIONS[phone.transport]);
  // Open piped connections by udid.
  const open = new Map();
  const log = (entry) => {
    try {
      fs.appendFileSync(
        path.join(state, "usbmux-log.jsonl"),
        `${JSON.stringify(entry)}\n`,
      );
    } catch {}
  };
  const listXml = () =>
    plist(
      `<dict><key>DeviceList</key><array>${devices()
        .map(
          (phone) =>
            `<dict><key>DeviceID</key><integer>${phone.deviceId}</integer><key>MessageType</key><string>Attached</string><key>Properties</key><dict><key>ConnectionSpeed</key><integer>480000000</integer><key>ConnectionType</key><string>${CONNECTIONS[phone.transport]}</string><key>DeviceID</key><integer>${phone.deviceId}</integer><key>LocationID</key><integer>1048576</integer><key>ProductID</key><integer>4776</integer><key>SerialNumber</key><string>${phone.udid}</string><key>USBSerialNumber</key><string>0000000000000000000000000000000000000001</string></dict></dict>`,
        )
        .join("")}</array></dict>`,
    );

  const server = net.createServer((socket) => {
    socket.on("error", () => {});
    let buffer = Buffer.alloc(0);
    const onData = (chunk) => {
      buffer = Buffer.concat([buffer, chunk]);
      if (buffer.length < 16 || buffer.length < buffer.readUInt32LE(0)) return;
      const length = buffer.readUInt32LE(0);
      const tag = buffer.readUInt32LE(12);
      const request = parseXmlPlist(buffer.subarray(16, length).toString("utf8"));
      const rest = buffer.subarray(length);
      socket.off("data", onData);
      log({
        MessageType: request.MessageType,
        DeviceID: request.DeviceID,
        PortNumber: request.PortNumber,
        ClientVersionString: request.ClientVersionString,
      });
      if (request.MessageType === "ListDevices") {
        socket.end(frame(listXml(), tag));
        return;
      }
      if (request.MessageType !== "Connect") {
        socket.end(frame(result(1), tag));
        return;
      }
      const phone = devices().find((entry) => entry.deviceId === request.DeviceID);
      if (!phone) return socket.end(frame(result(2), tag));
      const devicePort = ((request.PortNumber & 0xff) << 8) | (request.PortNumber >> 8);
      const target = read("ports.json", {})[phone.udid]?.[String(devicePort)];
      if (!Number.isInteger(target)) return socket.end(frame(result(3), tag));
      const remote = net.connect(target, "127.0.0.1");
      remote.on("error", () => socket.end(frame(result(3), tag)));
      remote.once("connect", () => {
        remote.removeAllListeners("error");
        remote.on("error", () => socket.destroy());
        socket.write(frame(result(0), tag));
        if (rest.length) remote.write(rest);
        socket.pipe(remote);
        remote.pipe(socket);
        const pair = [socket, remote];
        const list = open.get(phone.udid) ?? new Set();
        list.add(pair);
        open.set(phone.udid, list);
        const end = () => {
          socket.destroy();
          remote.destroy();
          list.delete(pair);
        };
        socket.once("close", end);
        remote.once("close", end);
      });
    };
    socket.on("data", onData);
  });
  try {
    fs.rmSync(socketPath, { force: true });
  } catch {}
  server.listen(socketPath);
  const watch = setInterval(() => {
    const listed = new Set(devices().map((phone) => phone.udid));
    for (const [udid, pairs] of open)
      if (!listed.has(udid))
        for (const pair of pairs) for (const socket of pair) socket.destroy();
  }, 100);
  watch.unref();
  return {
    socketPath,
    ready: new Promise((resolve) => server.once("listening", resolve)),
    close() {
      clearInterval(watch);
      for (const pairs of open.values())
        for (const pair of pairs) for (const socket of pair) socket.destroy();
      return new Promise((resolve) => server.close(() => resolve()));
    },
  };
}

if (process.argv[1] && fileURLToPath(import.meta.url) === path.resolve(process.argv[1])) {
  const args = process.argv.slice(2);
  const option = (name) => args[args.indexOf(`--${name}`) + 1];
  startFakeUsbmuxd({ socketPath: option("socket"), state: option("state") });
}
