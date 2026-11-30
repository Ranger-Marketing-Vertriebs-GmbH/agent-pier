/**
 * One picture of CDP's `Page.screencastFrame` as the live view reads OpenClaw's
 * (browser-live-view.js): a four-byte big-endian header length, the JSON header
 * `{ cssWidth, cssHeight, pageScaleFactor, offsetTop, timestamp }` and the JPEG. Null
 * for an event without a picture. Shared by the Hermes agents' and the coding
 * sessions' screencasts.
 */
export function screencastFrame({ data, metadata = {} } = {}) {
  if (typeof data !== "string") return null;
  const header = Buffer.from(
    JSON.stringify({
      cssWidth: metadata.deviceWidth,
      cssHeight: metadata.deviceHeight,
      pageScaleFactor: metadata.pageScaleFactor,
      offsetTop: metadata.offsetTop,
      timestamp: metadata.timestamp,
    }),
  );
  const length = Buffer.alloc(4);
  length.writeUInt32BE(header.length, 0);
  return Buffer.concat([length, header, Buffer.from(data, "base64")]);
}

/** The screencast options of a ticket request `body`, bounded as OpenClaw's. */
export const screencastOptions = (body) => ({
  format: "jpeg",
  quality: Math.min(100, Math.max(1, Number(body?.quality) || 60)),
  maxWidth: Math.min(4096, Math.max(64, Number(body?.maxWidth) || 1280)),
  maxHeight: Math.min(4096, Math.max(64, Number(body?.maxHeight) || 1280)),
});
