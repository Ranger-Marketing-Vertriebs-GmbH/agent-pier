import fs from "node:fs";
import path from "node:path";
import { plainName } from "../adb-channels.js";

/*
 * Crash reports (`.ips`: a JSON header line with the app's `bundleID`, then the
 * report) as a device bridge reads them: `readCrashFile` reads one, the first
 * 4 MiB, never through a link. An iPhone's are copied from the phone first
 * (iphone-ops.js).
 *
 * The crash reports of a bridge Mac's simulator: the Mac's
 * `~/Library/Logs/DiagnosticReports/*.ips` (AGENTPIER_DEVICE_BRIDGE_DIAGNOSTICS in
 * tests) of the last 7 days whose crashed process ran from this simulator's folder
 * (`procPath` below `…/CoreSimulator/Devices/<udid>/`), so never another program's
 * or another simulator's. Read for the `ios` channel's `crashes`
 * (simulator-ops.js).
 */
const CRASH_DAYS = 7;
const CRASH_CANDIDATES = 200;
const CRASH_FILE_BYTES = 4 << 20;
const CRASH_HEAD_BYTES = 64 << 10;

function readUpTo(fd, max) {
  const buffer = Buffer.alloc(max);
  let read = 0;
  while (read < max) {
    const n = fs.readSync(fd, buffer, read, max - read, read);
    if (!n) break;
    read += n;
  }
  return buffer.subarray(0, read);
}

/**
 * The report in `file` (opened with O_NOFOLLOW), or null when it cannot be read,
 * when `accept(head)` (its first 64 KiB) says no, or with `bundleId` when its
 * header names another app: `{ text, truncated }`, cut at 4 MiB.
 */
export function readCrashFile(file, { bundleId = null, accept = () => true } = {}) {
  let fd;
  try {
    fd = fs.openSync(file, fs.constants.O_RDONLY | fs.constants.O_NOFOLLOW);
  } catch {
    return null;
  }
  try {
    if (!fs.fstatSync(fd).isFile()) return null;
    const head = readUpTo(fd, CRASH_HEAD_BYTES).toString("utf8");
    if (!accept(head)) return null;
    if (bundleId) {
      let header = null;
      try {
        header = JSON.parse(head.slice(0, head.indexOf("\n")));
      } catch {}
      if (header?.bundleID !== bundleId) return null;
    }
    const bytes = readUpTo(fd, CRASH_FILE_BYTES + 1);
    return {
      text: bytes.subarray(0, CRASH_FILE_BYTES).toString("utf8"),
      truncated: bytes.length > CRASH_FILE_BYTES,
    };
  } catch {
    return null;
  } finally {
    fs.closeSync(fd);
  }
}

/**
 * The crash reports of simulator `udid`: `.ips` files (no links) of the last 7 days
 * in `diagnostics` that contain `/Devices/<udid>/`, with `bundleId` only those whose
 * first line's `bundleID` is it; newest first, at most `count`. Each is
 * `{ name, modifiedAt, bytes, truncated, text }` (text cut at 4 MiB).
 */
export function crashReports({ diagnostics, udid, bundleId, count, now = Date.now() }) {
  let names;
  try {
    names = fs.readdirSync(diagnostics);
  } catch {
    return [];
  }
  const since = now - CRASH_DAYS * 24 * 60 * 60_000;
  const candidates = [];
  for (const name of names) {
    if (!name.endsWith(".ips") || !plainName(name)) continue;
    try {
      const stat = fs.lstatSync(path.join(diagnostics, name));
      if (stat.isFile() && stat.mtimeMs >= since)
        candidates.push({ name, at: stat.mtimeMs, size: stat.size });
    } catch {}
  }
  candidates.sort((a, b) => b.at - a.at);
  // The crashed process ran from this simulator's folder.
  const ranHere = (head) => {
    const raw = /"procPath"\s*:\s*"((?:[^"\\]|\\.)*)"/.exec(head)?.[1];
    let procPath = null;
    try {
      procPath = raw === undefined ? null : JSON.parse(`"${raw}"`);
    } catch {}
    return (
      typeof procPath === "string" &&
      new RegExp(`^/.+/Library/Developer/CoreSimulator/Devices/${udid}/`).test(procPath)
    );
  };
  const found = [];
  for (const entry of candidates.slice(0, CRASH_CANDIDATES)) {
    if (found.length >= count) break;
    // The simulator's folder and the header are near the start of a report; only a
    // report that names them is read further.
    const report = readCrashFile(path.join(diagnostics, entry.name), {
      bundleId,
      accept: ranHere,
    });
    if (!report) continue;
    found.push({
      name: entry.name,
      modifiedAt: new Date(entry.at).toISOString(),
      bytes: entry.size,
      truncated: entry.size > CRASH_FILE_BYTES,
      text: report.text,
    });
  }
  return found;
}

/**
 * `reports` as the `crashes` channel sends them: one JSON line each, newest first,
 * at most `maxBytes` in all; the first that does not fit is cut (`truncated`) and
 * nothing after it is sent.
 */
export function crashText(reports, maxBytes) {
  let text = "";
  for (const report of reports) {
    const line = `${JSON.stringify(report)}\n`;
    if (Buffer.byteLength(text) + Buffer.byteLength(line) <= maxBytes) {
      text += line;
      continue;
    }
    const room = maxBytes - Buffer.byteLength(text) - 200;
    if (room > 0) {
      const cut = { ...report, text: report.text.slice(0, room), truncated: true };
      const shortLine = `${JSON.stringify(cut)}\n`;
      if (Buffer.byteLength(text) + Buffer.byteLength(shortLine) <= maxBytes)
        text += shortLine;
    }
    break;
  }
  return text;
}

// An iPhone's reports, as `devicectl device info files --domain-type
// systemCrashLogs` lists them (iphone-ops.js copies them from the phone).
const IPHONE_CRASH_DAYS = 7;
const CRASH_TYPE = "309";
// A segment of a crash report's path on the phone that may go to devicectl.
const CRASH_SEGMENT = /^[A-Za-z0-9_][\w.+ -]{0,200}$/;

/**
 * The crash reports of a `device info files --domain-type systemCrashLogs` listing
 * worth copying: `.ips` files (no folders, no links) of the last `days` whose
 * bug_type is an app crash (309) or not given, with a plain relative path, not a
 * paired watch's (`ProxiedDevice-*`); newest first, `[{ path, name, at, size }]`.
 */
export function crashCandidates(
  files,
  { now = Date.now(), days = IPHONE_CRASH_DAYS } = {},
) {
  const since = now - days * 24 * 60 * 60_000;
  const found = [];
  for (const file of Array.isArray(files) ? files : []) {
    const relative = file?.relativePath;
    if (typeof relative !== "string" || !relative.endsWith(".ips")) continue;
    const parts = relative.split("/");
    if (
      parts.length > 3 ||
      !parts.every((part) => CRASH_SEGMENT.test(part)) ||
      parts.some((part) => part.startsWith("ProxiedDevice-"))
    )
      continue;
    if (file.resources?.isDirectory !== false || file.resources?.isSymbolicLink !== false)
      continue;
    const bugType = file.metadata?.extendedAttributes?.bug_type;
    if (bugType !== undefined && bugType !== CRASH_TYPE) continue;
    const at = Date.parse(file.metadata?.lastModDate);
    if (!Number.isFinite(at) || at < since) continue;
    const size = file.metadata?.size;
    found.push({
      path: relative,
      name: parts.at(-1),
      at,
      size: Number.isSafeInteger(size) && size >= 0 ? size : 0,
    });
  }
  return found.sort((a, b) => b.at - a.at);
}

/** Whether a report's head (its header line) says it is an app crash (309). */
export const appCrash = (head) => {
  try {
    return JSON.parse(head.slice(0, head.indexOf("\n")))?.bug_type === CRASH_TYPE;
  } catch {
    return false;
  }
};
