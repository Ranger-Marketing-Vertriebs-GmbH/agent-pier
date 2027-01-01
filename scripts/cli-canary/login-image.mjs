// A picture of broad stripes in plain colours, as a PNG. Written here byte by byte: the
// check adds no package for it. Small models misread even large digits, never these.
import { randomInt } from "node:crypto";
import { crc32, deflateSync } from "node:zlib";

const COLOURS = {
  red: [220, 0, 0],
  green: [0, 150, 0],
  blue: [0, 0, 230],
  yellow: [255, 225, 0],
  black: [0, 0, 0],
  white: [255, 255, 255],
};
const STRIPES = 4;
const WIDTH = 100;
const HEIGHT = 200;

function chunk(type, data) {
  const body = Buffer.concat([Buffer.from(type, "latin1"), data]);
  const bytes = Buffer.alloc(body.length + 8);
  bytes.writeUInt32BE(data.length, 0);
  body.copy(bytes, 4);
  bytes.writeUInt32BE(crc32(body), body.length + 4);
  return bytes;
}

/** Some of the colours in any order, each once: 360 ways. */
export function anyColours() {
  const left = Object.keys(COLOURS);
  return Array.from({ length: STRIPES }, () => left.splice(randomInt(left.length), 1)[0]);
}

/** The colours `text` names, in its order. */
export const coloursIn = (text) =>
  text
    .toLowerCase()
    .match(new RegExp(`\\b(?:${Object.keys(COLOURS).join("|")})\\b`, "g")) ?? [];

/** Upright stripes of `colours` from left to right. */
export function stripes(colours) {
  // The first byte of a row names its filter: none.
  const row = Buffer.from([
    0,
    ...colours.flatMap((name) => Array(WIDTH).fill(COLOURS[name]).flat()),
  ]);
  const header = Buffer.alloc(13);
  header.writeUInt32BE(colours.length * WIDTH, 0);
  header.writeUInt32BE(HEIGHT, 4);
  header[8] = 8; // bits per channel
  header[9] = 2; // red, green, blue
  return Buffer.concat([
    Buffer.from("\x89PNG\r\n\x1a\n", "latin1"),
    chunk("IHDR", header),
    chunk("IDAT", deflateSync(Buffer.concat(Array(HEIGHT).fill(row)))),
    chunk("IEND", Buffer.alloc(0)),
  ]);
}
