import { Writable } from "node:stream";

/*
 * The live picture of an iOS Simulator, shared by the bridge client and the server.
 *
 * WebDriverAgent's MJPEG broadcaster (client/ios/wda-runner.js) answers one HTTP GET
 * with `multipart/x-mixed-replace`, one JPEG per part:
 *
 *   --BoundaryString\r\n
 *   Content-type: image/jpeg\r\n
 *   Content-Length: <n>\r\n
 *   \r\n
 *   <n bytes>\r\n
 *   \r\n
 *
 * (as WDA 16.15.3 writes it; the header names `boundary=--BoundaryString`, but the
 * parts start with that word, not with `--` before it, so the first `--…` line seen
 * is taken as the boundary). `parseMjpeg` reads that body; a part without
 * Content-Length ends at the next boundary line.
 *
 * On the `ios` channel `video`, the bridge sends each frame as `[u32 BE length]
 * [jpeg]` on stream 0 (`latestFrameSender`); `readFrames` reads that on AgentPier.
 * The newest frame wins: the sender writes the next frame only once the one before
 * is on the wire, which takes the channel's credit, so a viewer that reads slowly
 * gets fewer frames, never older ones.
 */
export const MAX_FRAME_BYTES = 4 << 20;
// A part's header lines, and a line before the first boundary, longer than this mean
// the stream is not what it should be: they are dropped.
const MAX_LINE_BYTES = 8 << 10;
const CRLF = Buffer.from("\r\n");
const EMPTY = Buffer.alloc(0);

/**
 * A Writable that takes WDA's multipart body and calls `onFrame(jpeg)` for each
 * part of at most `maxBytes` (larger parts are skipped without being kept).
 */
export function parseMjpeg(onFrame, { maxBytes = MAX_FRAME_BYTES } = {}) {
  let buffer = Buffer.alloc(0);
  let boundary = null;
  // "boundary" (looking for the boundary line), "headers", "body".
  let phase = "boundary";
  let length = null;
  // Bytes of a part over `maxBytes` still to drop; or, for one without a length,
  // whether the part is dropped up to the next boundary.
  let skip = 0;
  let dropping = false;
  // The chunks of a part's body while it is not complete.
  let parts = null;
  let partBytes = 0;

  // The next line, without its CRLF, or null while it is incomplete.
  const line = () => {
    const end = buffer.indexOf(CRLF);
    if (end < 0) {
      // A line that never ends is not WDA's: keep only what could start a line.
      if (buffer.length > MAX_LINE_BYTES) buffer = buffer.subarray(-CRLF.length);
      return null;
    }
    const text = buffer.subarray(0, end).toString("latin1");
    buffer = buffer.subarray(end + CRLF.length);
    return text;
  };

  function feed() {
    for (;;) {
      if (skip > 0) {
        const dropped = Math.min(skip, buffer.length);
        skip -= dropped;
        buffer = buffer.subarray(dropped);
        if (skip > 0) return;
        continue;
      }
      if (phase === "boundary") {
        const text = line();
        if (text === null) return;
        if (boundary === null && text.startsWith("--") && text.length <= 200)
          boundary = text;
        if (text === boundary) {
          phase = "headers";
          length = null;
        }
        continue;
      }
      if (phase === "headers") {
        const text = line();
        if (text === null) return;
        if (text === "") {
          phase = "body";
          continue;
        }
        const match = /^content-length:\s*(\d{1,12})\s*$/i.exec(text);
        if (match) length = Number(match[1]);
        continue;
      }
      // The body.
      if (length !== null) {
        if (length > maxBytes) {
          skip = length;
          phase = "boundary";
          continue;
        }
        if (buffer.length < length) {
          // The rest of the part is collected and joined once (`take`).
          parts = [buffer];
          partBytes = buffer.length;
          buffer = EMPTY;
          return;
        }
        const frame = Buffer.from(buffer.subarray(0, length));
        buffer = buffer.subarray(length);
        phase = "boundary";
        onFrame(frame);
        continue;
      }
      // No length: the part ends at CRLF before the next boundary line.
      const marker = Buffer.from(`\r\n${boundary}\r\n`);
      const end = buffer.indexOf(marker);
      if (end < 0) {
        if (buffer.length > maxBytes + marker.length) {
          dropping = true;
          buffer = buffer.subarray(-marker.length);
        }
        return;
      }
      const frame = Buffer.from(buffer.subarray(0, end));
      buffer = buffer.subarray(end + CRLF.length);
      phase = "boundary";
      if (dropping) dropping = false;
      else onFrame(frame);
    }
  }

  function take(chunk) {
    if (skip > 0 && !buffer.length) {
      const dropped = Math.min(skip, chunk.length);
      skip -= dropped;
      chunk = chunk.subarray(dropped);
      if (!chunk.length) return;
    }
    if (parts) {
      parts.push(chunk);
      partBytes += chunk.length;
      if (partBytes < length) return;
      buffer = Buffer.concat(parts, partBytes);
      parts = null;
      partBytes = 0;
    } else buffer = buffer.length ? Buffer.concat([buffer, chunk]) : chunk;
    feed();
  }

  return new Writable({
    write(chunk, _encoding, callback) {
      try {
        take(chunk);
        callback();
      } catch (error) {
        callback(error);
      }
    },
  });
}

/**
 * Sends frames on `stream` (an `ios` channel's stream 0) as `[u32 BE length][jpeg]`,
 * one at a time: while a frame is being sent, a newer one replaces the one that
 * waits. `push(frame)` never blocks; `close()` drops what waits.
 */
export function latestFrameSender(stream) {
  let sending = false;
  let waiting = null;
  let closed = false;
  const send = (frame) => {
    sending = true;
    const header = Buffer.alloc(4);
    header.writeUInt32BE(frame.length);
    stream.write(Buffer.concat([header, frame]), (error) => {
      sending = false;
      if (error) closed = true;
      if (closed) {
        waiting = null;
        return;
      }
      if (waiting) {
        const next = waiting;
        waiting = null;
        send(next);
      }
    });
  };
  return {
    push(frame) {
      if (closed) return;
      if (sending) waiting = frame;
      else send(frame);
    },
    close() {
      closed = true;
      waiting = null;
    },
  };
}

/**
 * A Writable that takes what `latestFrameSender` sent and calls `onFrame(jpeg)` per
 * frame; a frame over `maxBytes` is an error (the bridge never sends one).
 */
export function readFrames(onFrame, { maxBytes = MAX_FRAME_BYTES } = {}) {
  let buffer = Buffer.alloc(0);
  return new Writable({
    write(chunk, _encoding, callback) {
      buffer = buffer.length ? Buffer.concat([buffer, chunk]) : chunk;
      try {
        while (buffer.length >= 4) {
          const length = buffer.readUInt32BE(0);
          if (length > maxBytes) throw new RangeError("frame too large");
          if (buffer.length < 4 + length) break;
          const frame = Buffer.from(buffer.subarray(4, 4 + length));
          buffer = buffer.subarray(4 + length);
          onFrame(frame);
        }
        callback();
      } catch (error) {
        callback(error);
      }
    },
  });
}
