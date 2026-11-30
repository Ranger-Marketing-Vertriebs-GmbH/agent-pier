import fs from "node:fs";
import path from "node:path";
import { plainName } from "../adb-channels.js";

/*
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
    let text;
    try {
      const fd = fs.openSync(
        path.join(diagnostics, entry.name),
        fs.constants.O_RDONLY | fs.constants.O_NOFOLLOW,
      );
      try {
        // The simulator's folder and the header are near the start of a report;
        // only a report that names them is read further.
        const head = readUpTo(fd, CRASH_HEAD_BYTES).toString("utf8");
        if (!ranHere(head)) continue;
        if (bundleId) {
          let header = null;
          try {
            header = JSON.parse(head.slice(0, head.indexOf("\n")));
          } catch {}
          if (header?.bundleID !== bundleId) continue;
        }
        text = readUpTo(fd, CRASH_FILE_BYTES).toString("utf8");
      } finally {
        fs.closeSync(fd);
      }
    } catch {
      continue;
    }
    found.push({
      name: entry.name,
      modifiedAt: new Date(entry.at).toISOString(),
      bytes: entry.size,
      truncated: entry.size > CRASH_FILE_BYTES,
      text,
    });
  }
  return found;
}
