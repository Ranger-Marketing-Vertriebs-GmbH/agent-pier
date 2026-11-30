import fs from "node:fs";
import { StringDecoder } from "node:string_decoder";

/*
 * Reading what an `ios` channel of the bridge sends on its stream 0 (a Readable
 * from DeviceService#call `iosStream`), bounded. A refusal of the bridge errors
 * the stream and is thrown as it is (simulator-source.js iosFailure).
 */

/** The stream's bytes, at most `maxBytes`: `{ buffer, truncated }`. */
export async function collect(stream, maxBytes) {
  const chunks = [];
  let size = 0;
  for await (const chunk of stream) {
    if (size + chunk.length > maxBytes) {
      stream.destroy();
      return { buffer: Buffer.concat(chunks), truncated: true };
    }
    size += chunk.length;
    chunks.push(chunk);
  }
  return { buffer: Buffer.concat(chunks), truncated: false };
}

/**
 * Writes the stream into the new private file `file`, at most `maxBytes`: resolves
 * `{ bytes, truncated }`.
 */
export async function save(stream, file, maxBytes) {
  const output = fs.openSync(file, "wx", 0o600);
  let bytes = 0;
  try {
    for await (const chunk of stream) {
      if (bytes + chunk.length > maxBytes) {
        stream.destroy();
        return { bytes, truncated: true };
      }
      fs.writeSync(output, chunk);
      bytes += chunk.length;
    }
    return { bytes, truncated: false };
  } finally {
    fs.closeSync(output);
  }
}

/**
 * The last `keep` lines of the stream for which `wanted(line)` holds, reading at
 * most `maxBytes`: `{ lines, cut }`. `cut` when the stream has `maxBytes`: the
 * bridge kept the last bytes of something longer, so its first line is a part of
 * one and is dropped.
 */
export async function tailLines(stream, { maxBytes, keep, wanted = () => true }) {
  const decoder = new StringDecoder("utf8");
  let rest = "";
  let lines = [];
  let bytes = 0;
  let first = null;
  let seen = 0;
  const add = (line) => {
    if (seen++ === 0) {
      first = line;
      return;
    }
    if (!line || !wanted(line)) return;
    lines.push(line);
    if (lines.length > 2 * keep) lines = lines.slice(-keep);
  };
  for await (const chunk of stream) {
    bytes += chunk.length;
    const parts = (rest + decoder.write(chunk)).split("\n");
    rest = parts.pop();
    for (const line of parts) add(line);
  }
  const last = rest + decoder.end();
  if (last) add(last);
  const cut = bytes >= maxBytes;
  if (!cut && first && wanted(first)) lines.unshift(first);
  return { lines: lines.slice(-keep), cut };
}
