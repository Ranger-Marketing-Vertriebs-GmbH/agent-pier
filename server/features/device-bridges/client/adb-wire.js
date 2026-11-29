import net from "node:net";
import { bridgeError } from "../protocol/frames.js";

/*
 * The adb server's own protocol ("smart sockets") on the device bridge's private
 * adb server: a request is four hex digits of length and the text, answered `OKAY`
 * or `FAIL` with four hex digits of length and a reason. AgentPier's host side has
 * the same in features/devices/adb-client.js; the bridge bundle keeps its own copy,
 * which needs nothing of the host's SDK code.
 */

/** One request: four hex digits of length, then the text. */
export const adbRequest = (text) =>
  Buffer.from(`${Buffer.byteLength(text).toString(16).padStart(4, "0")}${text}`);

const SERIAL = /^[\w.:-]{1,100}$/;
const SERVICE = /^[\w.:-]{1,200}$/;

/**
 * Sends `requests` one after another on a new connection to the adb server at
 * loopback `port`, each answered `OKAY`, and resolves the socket, paused, with
 * whatever followed the last `OKAY` put back. Rejects with DEVICE_ADB_FAILED (the
 * server's reason as `detail`, "closed" while nothing listens on a device socket)
 * or DEVICE_ADB_TIMEOUT.
 */
export function adbOpen(port, requests, { timeoutMs = 5000 } = {}) {
  return new Promise((resolve, reject) => {
    const left = [...requests];
    const socket = net.connect(port, "127.0.0.1");
    socket.setNoDelay(true);
    let received = Buffer.alloc(0);
    let done = false;
    const fail = (code, detail) => {
      if (done) return;
      done = true;
      socket.destroy();
      reject(bridgeError(code, detail));
    };
    const send = () => socket.write(adbRequest(left.shift()));
    const onData = (chunk) => {
      received = Buffer.concat([received, chunk]);
      while (!done && received.length >= 4) {
        const status = received.subarray(0, 4).toString("latin1");
        if (status !== "OKAY") {
          if (status === "FAIL" && received.length < 8) return;
          const reason = status === "FAIL" ? received.subarray(8, 264).toString() : "";
          return fail("DEVICE_ADB_FAILED", reason.replace(/[^ -~]/g, " ").trim());
        }
        received = received.subarray(4);
        if (left.length) send();
        else {
          done = true;
          socket.off("data", onData);
          socket.off("error", onError);
          socket.off("close", onError);
          socket.setTimeout(0);
          socket.pause();
          if (received.length) socket.unshift(received);
          resolve(socket);
        }
      }
    };
    const onError = () => fail("DEVICE_ADB_FAILED");
    socket.setTimeout(timeoutMs, () => fail("DEVICE_ADB_TIMEOUT"));
    socket.on("data", onData);
    socket.once("error", onError);
    socket.once("close", onError);
    socket.once("connect", send);
  });
}

/** A stream to `service` (`localabstract:<name>`) on the device `serial`. */
export function adbConnect(port, serial, service, options) {
  if (!SERIAL.test(serial) || !SERVICE.test(service))
    return Promise.reject(bridgeError("DEVICE_ADB_FAILED"));
  return adbOpen(port, [`host:transport:${serial}`, service], options);
}

/**
 * Reads length-prefixed messages (four hex digits and the body) from `socket` and
 * hands each body to `onMessage` as text.
 */
export function readMessages(socket, onMessage) {
  let buffer = Buffer.alloc(0);
  socket.on("data", (chunk) => {
    buffer = Buffer.concat([buffer, chunk]);
    while (buffer.length >= 4) {
      const length = parseInt(buffer.subarray(0, 4).toString("latin1"), 16);
      if (!Number.isInteger(length)) {
        socket.destroy();
        return;
      }
      if (buffer.length < 4 + length) return;
      const body = buffer.subarray(4, 4 + length).toString();
      buffer = buffer.subarray(4 + length);
      onMessage(body);
    }
  });
  socket.resume();
}

/**
 * The protocol version of the adb server at `port` (`host:version`, 41 for every
 * platform-tools release since 2018), or null when none answers.
 */
export async function serverVersion(port, { timeoutMs = 2000 } = {}) {
  let socket;
  try {
    socket = await adbOpen(port, ["host:version"], { timeoutMs });
  } catch {
    return null;
  }
  return new Promise((resolve) => {
    const timer = setTimeout(() => finish(null), timeoutMs);
    const finish = (value) => {
      clearTimeout(timer);
      socket.destroy();
      resolve(value);
    };
    readMessages(socket, (body) => {
      const value = parseInt(body, 16);
      finish(Number.isInteger(value) ? value : null);
    });
    socket.once("close", () => finish(null));
  });
}
