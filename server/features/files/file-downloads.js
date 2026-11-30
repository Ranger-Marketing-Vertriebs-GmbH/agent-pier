import path from "node:path";
import { Readable } from "node:stream";
import { pipeline } from "node:stream/promises";
import { FileNative, nativeReadBytes } from "./file-native.js";
import { resolveFile, entryRevision } from "./file-paths.js";
import { ownedHandle, closeHandles, inodeIdentity } from "./file-stage.js";
import { fileProblem, fileSystemProblem } from "./file-errors.js";
import { mediaType, MEDIA_HEAD_BYTES } from "./file-media.js";
import { requestedRange } from "../../http/byte-ranges.js";

async function fillHead(handle, buffer) {
  let used = 0;
  while (used < buffer.length) {
    const { bytesRead } = await handle.read(buffer, used, buffer.length - used, used);
    if (!bytesRead) break;
    used += bytesRead;
  }
  return used;
}

export async function downloadFile(
  scope,
  selectedPath,
  response,
  { signal, inline = false, range, ifRange, stallMs } = {},
) {
  let native, root, handle, timer;
  try {
    signal?.throwIfAborted();
    const selected = await resolveFile(scope, selectedPath);
    if (!selected.stat.isFile()) throw fileProblem("FILE_UNSUPPORTED_TYPE", 415);
    const base = scope.kind === "project" ? scope.root : "/";
    native = new FileNative();
    root = ownedHandle(native, await native.run("openRoot", { path: base }));
    handle = ownedHandle(
      native,
      await native.run("openFile", {
        directory: root.handle,
        path: path.relative(base, selected.absolute),
      }),
    );
    const stat = await handle.stat();
    if (
      stat.type !== "file" ||
      inodeIdentity(stat) !== inodeIdentity(selected.stat) ||
      entryRevision(stat) !== entryRevision(selected.stat)
    )
      throw fileProblem("FILE_PATH_CHANGED", 409);
    if (stat.size > BigInt(Number.MAX_SAFE_INTEGER))
      throw fileProblem("FILE_LIMIT_EXCEEDED", 413);
    // Only a real PDF, audio or video file is ever shown inline, by its first bytes
    // (file-media.js); any other file stays an attachment.
    let type = null;
    if (inline) {
      const head = Buffer.alloc(
        stat.size < BigInt(MEDIA_HEAD_BYTES) ? Number(stat.size) : MEDIA_HEAD_BYTES,
      );
      const bytes = head.subarray(0, await fillHead(handle, head));
      type =
        bytes.toString("latin1", 0, 5) === "%PDF-"
          ? "application/pdf"
          : (mediaType(selected.path, bytes)?.type ?? null);
    }
    attachmentHeaders(response, selected.path, stat.size, { inline: type });
    // One byte range (RFC 9110), so a player seeks without loading the whole file.
    const size = Number(stat.size);
    const wanted = requestedRange(range, ifRange, size);
    response.setHeader("Accept-Ranges", "bytes");
    if (wanted === "unsatisfiable") {
      response.statusCode = 416;
      response.setHeader("Content-Range", `bytes */${size}`);
      response.setHeader("Content-Length", "0");
      response.end();
      return;
    }
    if (wanted) {
      response.statusCode = 206;
      response.setHeader("Content-Range", `bytes ${wanted.start}-${wanted.end}/${size}`);
      response.setHeader("Content-Length", String(wanted.end - wanted.start + 1));
    }
    // With `stallMs`, a client that takes no bytes for that long (a paused player, a
    // reader that stopped) is cut off; a player asks again for a range on resume.
    let bytes = ownedDownloadBytes(handle, stat, signal, wanted || undefined);
    let streamSignal = signal;
    if (stallMs) {
      const stalled = new AbortController();
      const touch = () => {
        clearTimeout(timer);
        timer = setTimeout(
          () => stalled.abort(fileProblem("FILE_STREAM_STALLED", 408)),
          stallMs,
        );
      };
      bytes = pulled(bytes, touch);
      streamSignal = signal ? AbortSignal.any([signal, stalled.signal]) : stalled.signal;
    }
    try {
      await pipeline(Readable.from(bytes), response, { signal: streamSignal });
    } catch (error) {
      throw streamSignal?.aborted && !signal?.aborted ? streamSignal.reason : error;
    }
  } catch (error) {
    throw fileSystemProblem(error);
  } finally {
    clearTimeout(timer);
    try {
      await closeHandles(handle, root);
    } finally {
      await native?.close();
    }
  }
}

// Calls `touch` whenever the consumer asks for the next chunk, and once at the start.
async function* pulled(source, touch) {
  touch();
  for await (const chunk of source) {
    yield chunk;
    touch();
  }
}

export function attachmentHeaders(response, selectedName, size, { inline = false } = {}) {
  const name = path.basename(selectedName).replace(/[\p{Cc}]/gu, "_");
  const fallback = name.replace(/[^\x20-\x7e]/g, "_").replace(/["\\]/g, "_");
  const encoded = encodeURIComponent(name).replace(
    /['()*]/g,
    (value) => `%${value.charCodeAt(0).toString(16).toUpperCase()}`,
  );
  // `inline` is the type a PDF, audio or video file is shown with (true: a PDF).
  if (inline === true) inline = "application/pdf";
  response.setHeader("Content-Type", inline || "application/octet-stream");
  response.setHeader(
    "Content-Disposition",
    `${inline ? "inline" : "attachment"}; filename="${fallback}"; filename*=UTF-8''${encoded}`,
  );
  response.setHeader("Cache-Control", "no-store");
  response.setHeader("X-Content-Type-Options", "nosniff");
  if (inline) {
    // Like every other inline file route: no scripts, no framing by other origins.
    response.setHeader("Content-Security-Policy", "default-src 'none'; sandbox");
    response.setHeader("Cross-Origin-Resource-Policy", "same-origin");
  }
  response.setHeader("Content-Length", String(size));
}
/** The file's bytes, or those from `start` to `end` (inclusive), checked unchanged. */
export async function* ownedDownloadBytes(
  handle,
  stat,
  signal,
  { start = 0, end = Number(stat.size) - 1 } = {},
) {
  const buffer = Buffer.alloc(nativeReadBytes);
  for (let position = start; position <= end;) {
    signal?.throwIfAborted();
    const { bytesRead } = await handle.read(
      buffer,
      0,
      Math.min(buffer.length, end + 1 - position),
      position,
    );
    if (!bytesRead) throw fileProblem("FILE_PATH_CHANGED", 409);
    position += bytesRead;
    yield Buffer.from(buffer.subarray(0, bytesRead));
  }
  if (entryRevision(await handle.stat()) !== entryRevision(stat))
    throw fileProblem("FILE_PATH_CHANGED", 409);
}
