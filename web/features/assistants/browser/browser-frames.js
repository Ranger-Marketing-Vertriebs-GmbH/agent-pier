/**
 * Decodes one live-view frame as OpenClaw sends it (browser-live-view.js): a
 * four-byte big-endian header length, a JSON header and the JPEG. Returns
 * `{ header, jpeg }` or null for a malformed frame.
 */
export function decodeFrame(buffer) {
  if (!(buffer instanceof ArrayBuffer) || buffer.byteLength < 4) return null;
  const length = new DataView(buffer).getUint32(0);
  if (length > buffer.byteLength - 4 || length > 65536) return null;
  let header;
  try {
    header = JSON.parse(new TextDecoder().decode(new Uint8Array(buffer, 4, length)));
  } catch {
    return null;
  }
  const jpeg = new Uint8Array(buffer, 4 + length);
  return jpeg.length ? { header, jpeg } : null;
}

/** The stream path of agent `id`'s browser. */
export const agentStreamPath = (id) =>
  `/api/assistants/${encodeURIComponent(id)}/browser-stream`;

/**
 * The stream's address for agent `id`; `preview` asks for one frame a second. `path`
 * names another stream of the same protocol instead, such as a session browser's
 * (/api/browsers/<id>/stream).
 */
export const streamAddress = (
  id,
  preview = false,
  origin = globalThis.location,
  path = agentStreamPath(id),
) =>
  `${origin.protocol === "https:" ? "wss:" : "ws:"}//${origin.host}${path}${preview ? "?preview=1" : ""}`;
