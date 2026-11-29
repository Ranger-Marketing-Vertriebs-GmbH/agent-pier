// A stand-in for scrcpy's server 5.0.1 on a fake device: what the fake adb
// (fake-adb.mjs) runs for
//
//   adb -s <serial> shell CLASSPATH=<file> app_process / com.genymobile.scrcpy.Server <version> <key=value>...
//
// It speaks the wire format the real server spoke on the pinned emulator, written
// here on its own (not with the product's encoders and parsers, which the tests
// check against it). The fake adb server reaches it for `localabstract:scrcpy_<scid>`
// through the loopback port it writes to `<state>/scrcpy-<serial>-<socket>.json`.
//
// - The file must be on the device (`adb push`), and its content names its version
//   (`fake-scrcpy-server <version>`); the client must name the same, as with the
//   real server.
// - Sockets are accepted once: the video socket first (unless `video=false`), then
//   the control socket. The first gets the dummy byte and the device's name; the
//   video socket then gets the codec id, a session, a config and a key frame.
// - Control messages are recorded in `<state>/scrcpy-<serial>.jsonl` and act on the
//   fake device: a touch and a key are events, set-clipboard sets the device's
//   clipboard, with `paste` the focused field takes the clipboard `pasteMs` later
//   (as an app handles the PASTE key a moment after the server sent it), and a
//   sequence is acknowledged; get-clipboard answers while the clipboard holds a
//   text; reset-video sends session, config and key frame again. A touch for
//   another screen size than the session's is dropped without a word, as the real
//   server drops it. Every input that changes the screen is followed by a frame.
// - It ends when a socket closes.
//
// `behaviour.json` may hold `scrcpy: { startMs, silent, noAck, pasteBlocked,
// pasteMs, frames, bigFrame, sessions, garbage, width, height }`: listen only after
// `startMs`; never listen (`silent`); never acknowledge; a focused field that
// refuses pasted text; how long a paste takes (default 5 ms); `frames` further
// frames right after the first key frame, each `frameBytes` long; a packet that
// claims `bigFrame` bytes, or `sessions` session packets at once, in place of a
// reset's answer; `garbage` instead of the dummy byte; another screen.
import fs from "node:fs";
import net from "node:net";
import path from "node:path";

const hex = (text) => Buffer.from(text.replace(/\s+/g, ""), "hex");
// The parameter sets the pinned emulator's encoder sent for 720 x 1600 (Baseline).
export const fakeConfig = hex(
  "00000001 6742c02a 8d680b40 c9a42020 2020f088 46a00000 000168ce 01a835c8",
);
export const fakeDeviceName = "fake_sdk_gphone64";

export async function fakeScrcpyServer({
  state,
  serial,
  phone,
  classpath,
  version,
  words,
}) {
  const fail = (message) =>
    new Promise(() => process.stderr.write(`${message}\n`, () => process.exit(1)));
  const file = phone.local(classpath);
  if (!file || !fs.existsSync(file))
    await fail(
      "Error: Could not find or load main class com.genymobile.scrcpy.Server\n" +
        "Caused by: java.lang.ClassNotFoundException: com.genymobile.scrcpy.Server",
    );
  const own = /^fake-scrcpy-server (\S+)/.exec(fs.readFileSync(file, "utf8"))?.[1];
  if (own !== version)
    await fail(
      `[server] ERROR: The server version (${own}) does not match the client (${version})`,
    );
  const options = Object.fromEntries(
    words.map((word) => [
      word.slice(0, word.indexOf("=")),
      word.slice(word.indexOf("=") + 1),
    ]),
  );
  let behaviour = {};
  try {
    behaviour =
      JSON.parse(fs.readFileSync(path.join(state, "behaviour.json"), "utf8")).scrcpy ||
      {};
  } catch {
    // No behaviour.
  }
  const socket = `scrcpy_${parseInt(options.scid, 16).toString(16).padStart(8, "0")}`;
  const record = path.join(state, `scrcpy-${serial}-${socket}.json`);
  const log = path.join(state, `scrcpy-${serial}.jsonl`);
  const note = (entry) => fs.appendFileSync(log, JSON.stringify(entry) + "\n");
  const video = options.video !== "false";
  const screen = { width: behaviour.width ?? 720, height: behaviour.height ?? 1600 };
  note({ type: "start", options, pid: process.pid });
  process.stdout.write("[server] INFO: Device: [Fake] fake sdk_gphone64 (Android 16)\n");
  if (behaviour.silent) return new Promise(() => setInterval(() => {}, 1000));
  if (behaviour.startMs)
    await new Promise((resolve) => setTimeout(resolve, behaviour.startMs));

  const meta = () => {
    const name = Buffer.alloc(64);
    name.write(fakeDeviceName);
    return Buffer.concat([behaviour.garbage ? Buffer.from([7]) : Buffer.from([0]), name]);
  };
  let pts = 1000000n,
    frames = 0;
  const packet = (flags, data) => {
    const head = Buffer.alloc(12);
    head.writeBigUInt64BE(flags);
    head.writeUInt32BE(data.length, 8);
    return Buffer.concat([head, data]);
  };
  const session = () => {
    const head = Buffer.alloc(12);
    head.writeUInt32BE(0x80000000, 0);
    head.writeUInt32BE(screen.width, 4);
    head.writeUInt32BE(screen.height, 8);
    return head;
  };
  // A frame's payload: a start code, the NAL header of an IDR or a non-IDR slice,
  // and its number, padded to `frameBytes`.
  const frame = (key) => {
    const data = Buffer.alloc(Math.max(12, behaviour.frameBytes ?? 12), 0xaa);
    hex(key ? "0000000165" : "0000000161").copy(data);
    data.writeUInt32BE(++frames, 5);
    pts += 33333n;
    return packet(pts | (key ? 1n << 61n : 0n), data);
  };
  const fresh = () =>
    Buffer.concat([session(), packet(1n << 62n, fakeConfig), frame(true)]);

  let videoSocket = null,
    controlSocket = null;
  // A PASTE key that was sent is handled by its app, whatever becomes of the server.
  let pastes = 0,
    ending = false;
  const done = () => {
    ending = true;
    if (pastes) return;
    fs.rmSync(record, { force: true });
    note({ type: "end" });
    process.exit(0);
  };
  const changed = () => videoSocket?.write(frame(false));
  // The control socket, client to device.
  function control(socket) {
    let buffer = Buffer.alloc(0);
    socket.on("data", (chunk) => {
      buffer = Buffer.concat([buffer, chunk]);
      for (;;) {
        const type = buffer[0];
        if (type === undefined) return;
        if (type === 0) {
          if (buffer.length < 14) return;
          const [action, keycode] = [buffer[1], buffer.readInt32BE(2)];
          note({ type: "key", action, keycode });
          if (action === 0) {
            phone.change((device) => ({
              ...device,
              events: [...device.events, `control key ${keycode}`],
            }));
            changed();
          }
          buffer = buffer.subarray(14);
        } else if (type === 2) {
          if (buffer.length < 32) return;
          const touch = {
            action: buffer[1],
            pointer: Number(buffer.readBigInt64BE(2)),
            x: buffer.readInt32BE(10),
            y: buffer.readInt32BE(14),
            width: buffer.readUInt16BE(18),
            height: buffer.readUInt16BE(20),
            pressure: buffer.readUInt16BE(22),
          };
          const taken = touch.width === screen.width && touch.height === screen.height;
          note({ type: "touch", ...touch, dropped: !taken });
          if (taken) {
            const name = ["down", "up", "move"][touch.action] ?? touch.action;
            phone.change((device) => ({
              ...device,
              events: [...device.events, `control touch ${name} ${touch.x} ${touch.y}`],
            }));
            changed();
          }
          buffer = buffer.subarray(32);
        } else if (type === 8) {
          if (buffer.length < 2) return;
          note({ type: "getClipboard", copyKey: buffer[1] });
          const { clipboard } = phone.read();
          if (typeof clipboard === "string") {
            const text = Buffer.from(clipboard);
            const head = Buffer.alloc(5);
            head.writeUInt32BE(text.length, 1);
            socket.write(Buffer.concat([head, text]));
          }
          buffer = buffer.subarray(2);
        } else if (type === 9) {
          if (buffer.length < 14) return;
          const length = buffer.readUInt32BE(10);
          if (buffer.length < 14 + length) return;
          const sequence = buffer.readBigUInt64BE(1);
          const paste = buffer[9] === 1;
          const text = buffer.subarray(14, 14 + length).toString("utf8");
          note({ type: "setClipboard", sequence: String(sequence), paste, text });
          phone.change((device) => ({ ...device, clipboard: text }));
          if (paste) {
            pastes++;
            // The app takes what the clipboard holds when it handles the key.
            setTimeout(() => {
              if (!behaviour.pasteBlocked)
                phone.change((device) => ({
                  ...device,
                  typed: device.typed + (device.clipboard ?? ""),
                }));
              changed();
              pastes--;
              if (ending) done();
            }, behaviour.pasteMs ?? 5);
          }
          if (sequence !== 0n && !behaviour.noAck) {
            const ack = Buffer.alloc(9);
            ack[0] = 1;
            ack.writeBigUInt64BE(sequence, 1);
            socket.write(ack);
          }
          buffer = buffer.subarray(14 + length);
        } else if (type === 17) {
          note({ type: "resetVideo" });
          if (behaviour.sessions) {
            videoSocket?.write(
              Buffer.concat(Array.from({ length: behaviour.sessions }, session)),
            );
          } else if (behaviour.bigFrame) {
            const head = Buffer.alloc(12);
            head.writeUInt32BE(behaviour.bigFrame, 8);
            videoSocket?.write(head);
          } else videoSocket?.write(fresh());
          buffer = buffer.subarray(1);
        } else {
          note({ type: "unknown", value: type });
          return done();
        }
      }
    });
  }
  const server = net.createServer((socket) => {
    socket.setNoDelay(true);
    socket.on("error", () => {});
    socket.on("close", done);
    const first = !videoSocket && !controlSocket;
    if (first) socket.write(meta());
    if (video && !videoSocket) {
      videoSocket = socket;
      socket.write(Buffer.concat([Buffer.from("h264"), fresh()]));
      for (let n = 0; n < (behaviour.frames ?? 0); n++) socket.write(frame(false));
      // Nothing comes from the client on this socket.
      socket.resume();
      return;
    }
    controlSocket = socket;
    // Accepted once: nobody else connects.
    server.close();
    fs.rmSync(record, { force: true });
    control(socket);
  });
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  fs.writeFileSync(
    record,
    JSON.stringify({ port: server.address().port, pid: process.pid }),
  );
  process.on("exit", () => fs.rmSync(record, { force: true }));
  for (const signal of ["SIGTERM", "SIGHUP", "SIGINT"]) process.on(signal, done);
  return new Promise(() => {});
}
