import net from "node:net";
import { closeConnection } from "../../../../lib/socket-errors.js";
import { bridgeError } from "../../protocol/frames.js";
import { parseXmlPlist, writeXmlPlist } from "./plist-xml.js";

/*
 * A small client of the Mac's usbmuxd (`/var/run/usbmuxd`, srw-rw-rw-, no root
 * needed), which reaches TCP ports on the loopback of a phone plugged in by USB.
 * WebDriverAgent on an iPhone listens on the phone's own loopback only
 * (iphone-runner.js), so the bridge reaches it this way and nobody on the phone's
 * network can.
 *
 * - The wire: a 16-byte little-endian header `[length incl. header, version 1
 *   (plist), type 8 (plist message), tag]`, then an XML property list. Requests
 *   carry `MessageType`, `ClientVersionString`, `ProgName`; `Connect` adds
 *   `DeviceID` and `PortNumber` with the port's bytes in network order. The answer
 *   to Connect is `{ MessageType: "Result", Number }`: 0 connected (from then on
 *   the socket carries the phone port's bytes both ways), 2 no such device, 3 the
 *   port refused.
 * - `listDevices()` reports `{ deviceId, udid, connection: "USB" | "Network" }`
 *   only: usbmuxd's SerialNumber is the hardware UDID devicectl names
 *   (devicectl.js); its USBSerialNumber and location never leave this module.
 * - `connect(udid, port)` rejects DEVICE_IPHONE_DISCONNECTED when usbmuxd does not
 *   list the phone, DEVICE_IPHONE_SCREEN_NEEDS_USB when it is listed only over the
 *   network (unless `network: true`: no phone reached that way was verified), and
 *   DEVICE_IPHONE_DRIVER_NOT_READY ("refused") when nothing listens on the port.
 * - `forward(udid, port)` listens on the Mac's 127.0.0.1, never another address,
 *   on a free port of `ports` (from the top of the range down, so the simulators'
 *   runners, which take ports from the bottom, rarely meet it), and pipes each
 *   connection to a fresh `connect`. `close()` ends the listener and every
 *   connection. A phone unplugged ends its connections (usbmuxd closes them).
 *
 * AGENTPIER_DEVICE_BRIDGE_USBMUXD names another socket (tests/fixtures/
 * fake-usbmuxd.mjs); tests never reach the Mac's usbmuxd.
 */
export const USBMUXD = "/var/run/usbmuxd";
const HEADER = 16;
const VERSION_PLIST = 1;
const TYPE_PLIST = 8;
// usbmuxd's answers are small; a device list of a few phones is a few KiB.
export const MAX_MESSAGE = 1 << 20;
const CLIENT = "agentpier-device-bridge";
const ANSWER_MS = 5000;
const RESULT = { ok: 0, badDevice: 2, refused: 3 };

/** The bytes of one usbmuxd message with plist `body` and `tag`. */
export function encodeMessage(body, tag) {
  const xml = Buffer.from(writeXmlPlist(body));
  const header = Buffer.alloc(HEADER);
  header.writeUInt32LE(HEADER + xml.length, 0);
  header.writeUInt32LE(VERSION_PLIST, 4);
  header.writeUInt32LE(TYPE_PLIST, 8);
  header.writeUInt32LE(tag, 12);
  return Buffer.concat([header, xml]);
}

/**
 * A reader of usbmuxd messages from chunks of any size: `push(chunk)` calls
 * `onMessage({ tag, xml })` for each whole message and throws on a header that
 * cannot be one. `rest()` is what came after the last whole message.
 */
export function messageReader(onMessage) {
  let buffer = Buffer.alloc(0);
  return {
    push(chunk) {
      buffer = buffer.length ? Buffer.concat([buffer, chunk]) : chunk;
      while (buffer.length >= HEADER) {
        const length = buffer.readUInt32LE(0);
        if (length < HEADER || length > MAX_MESSAGE)
          throw new Error("not a usbmuxd message");
        if (buffer.length < length) return;
        const tag = buffer.readUInt32LE(12);
        const xml = buffer.subarray(HEADER, length).toString("utf8");
        buffer = buffer.subarray(length);
        onMessage({ tag, xml });
      }
    },
    rest: () => buffer,
  };
}

/** A port's two bytes swapped, as usbmuxd's PortNumber wants it. */
export const networkOrder = (port) => ((port & 0xff) << 8) | ((port >> 8) & 0xff);

const failure = (detail) => bridgeError("DEVICE_IPHONE_FAILED", detail);

export function usbmux({
  env = process.env,
  socketPath = env.AGENTPIER_DEVICE_BRIDGE_USBMUXD || USBMUXD,
  answerMs = ANSWER_MS,
} = {}) {
  let tag = 0;
  // Sends `body` on a new socket and resolves `{ socket, answer }` with the
  // first answer; what came after it is put back into the socket.
  const ask = (body) =>
    new Promise((resolve, reject) => {
      const socket = net.connect(socketPath);
      let settled = false;
      const timer = setTimeout(() => fail(failure("usbmuxd did not answer")), answerMs);
      const fail = (error) => {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        socket.destroy();
        reject(error);
      };
      const reader = messageReader(({ xml }) => {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        socket.off("data", onData);
        socket.pause();
        const rest = reader.rest();
        if (rest.length) socket.unshift(rest);
        let answer;
        try {
          answer = parseXmlPlist(xml);
        } catch {
          socket.destroy();
          reject(failure("usbmuxd answered something else"));
          return;
        }
        resolve({ socket, answer });
      });
      const onData = (chunk) => {
        try {
          reader.push(chunk);
        } catch {
          fail(failure("usbmuxd answered something else"));
        }
      };
      socket.on("data", onData);
      socket.on("error", () => fail(failure("usbmuxd is not reachable")));
      socket.once("close", () => fail(failure("usbmuxd closed the connection")));
      socket.once("connect", () =>
        socket.write(
          encodeMessage(
            { ClientVersionString: CLIENT, ProgName: CLIENT, ...body },
            ++tag,
          ),
        ),
      );
    });

  async function listDevices() {
    const { socket, answer } = await ask({ MessageType: "ListDevices" });
    socket.destroy();
    const list = Array.isArray(answer?.DeviceList) ? answer.DeviceList : [];
    return list
      .map((entry) => ({
        deviceId: entry?.DeviceID ?? entry?.Properties?.DeviceID,
        udid: entry?.Properties?.SerialNumber,
        connection: entry?.Properties?.ConnectionType,
      }))
      .filter(
        (entry) =>
          Number.isSafeInteger(entry.deviceId) &&
          typeof entry.udid === "string" &&
          ["USB", "Network"].includes(entry.connection),
      );
  }

  /** A socket to `devicePort` on phone `udid`'s loopback, paused until read. */
  async function connect(udid, devicePort, { network = false } = {}) {
    const listed = (await listDevices()).filter((entry) => entry.udid === udid);
    const device =
      listed.find((entry) => entry.connection === "USB") ??
      (network ? listed[0] : undefined);
    if (!device)
      throw bridgeError(
        listed.length ? "DEVICE_IPHONE_SCREEN_NEEDS_USB" : "DEVICE_IPHONE_DISCONNECTED",
      );
    const { socket, answer } = await ask({
      MessageType: "Connect",
      DeviceID: device.deviceId,
      PortNumber: networkOrder(devicePort),
    });
    if (answer?.Number === RESULT.ok) return socket;
    socket.destroy();
    if (answer?.Number === RESULT.refused)
      throw bridgeError("DEVICE_IPHONE_DRIVER_NOT_READY", "refused");
    if (answer?.Number === RESULT.badDevice)
      throw bridgeError("DEVICE_IPHONE_DISCONNECTED");
    throw failure(`usbmuxd answered ${answer?.Number}`);
  }

  return {
    listDevices,
    connect,
    /** Whether something listens on `devicePort` of phone `udid` now. */
    async listening(udid, devicePort) {
      try {
        (await connect(udid, devicePort)).destroy();
        return true;
      } catch (error) {
        if (error?.code === "DEVICE_IPHONE_DRIVER_NOT_READY") return false;
        throw error;
      }
    },
    /**
     * Listens on 127.0.0.1 at a free port of `ports` and pipes every connection to
     * `devicePort` of phone `udid`: resolves `{ port, close() }`.
     */
    async forward(udid, devicePort, { ports, network = false }) {
      const sockets = new Set();
      const server = net.createServer((client) => {
        sockets.add(client);
        client.on("error", () => {});
        // One that ends before its usbmux connect is not kept.
        client.once("close", () => sockets.delete(client));
        client.pause();
        connect(udid, devicePort, { network }).then(
          (remote) => {
            if (client.destroyed) return remote.destroy();
            sockets.add(remote);
            remote.on("error", () => {});
            const end = () => {
              client.destroy();
              remote.destroy();
              sockets.delete(client);
              sockets.delete(remote);
            };
            client.once("close", end);
            remote.once("close", end);
            client.pipe(remote);
            remote.pipe(client);
            remote.resume();
            client.resume();
          },
          () => {
            sockets.delete(client);
            closeConnection(client);
          },
        );
      });
      server.on("error", () => {});
      const port = await listenInRange(server, ports);
      return {
        port,
        /** The open connections, either side counted (for tests). */
        connections: () => sockets.size,
        close() {
          server.close();
          for (const socket of sockets) socket.destroy();
          sockets.clear();
        },
      };
    },
  };
}

// Listens on 127.0.0.1 at the highest free port of `[first, last]`.
async function listenInRange(server, [first, last]) {
  for (let port = last; port >= first; port--) {
    const ok = await new Promise((resolve) => {
      const failed = () => resolve(false);
      server.once("error", failed);
      server.listen(port, "127.0.0.1", () => {
        server.off("error", failed);
        resolve(true);
      });
    });
    if (ok) return port;
  }
  throw bridgeError("DEVICE_PORTS_BUSY");
}
