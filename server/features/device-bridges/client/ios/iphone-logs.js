import { StringDecoder } from "node:string_decoder";

/*
 * The logs of an iPhone on a bridge's Mac: what the apps AgentPier launched print
 * (Decision 6b of the stage-3 plan). An iPhone's unified log is out of reach for
 * the bridge: `log collect --device-udid` needs root (probed on macOS 26.5 with
 * iOS 27.2.1), and devicectl streams no syslog. `devicectl device process launch
 * --console` connects a launched app's stdout and stderr instead, and with
 * OS_ACTIVITY_DT_MODE its os_log lines go there too (iphone-ops.js launches so).
 *
 * `appConsole({ maxBytes, maxApps })` keeps what each app (udid, bundle id) printed
 * since the bridge started, its last `maxBytes` bytes of whole lines; a launch
 * again goes on in the same buffer. At most `maxApps` apps are kept, the one fed
 * longest ago is dropped first. Nothing is written to disk.
 *
 * - `feed(udid, bundleId)` is the sink of one launch: `write(chunk)` and `end()`
 *   (a line without its end is kept once the app ends).
 * - `read(udid, bundleId?)` is the kept lines, each prefixed with `<bundleId>: `,
 *   of that app or of every app of that phone, the one launched last at the end.
 * - `forget(udid)` drops a phone's.
 */
export const CONSOLE_BYTES = 2 << 20;
export const CONSOLE_APPS = 16;

export function appConsole({ maxBytes = CONSOLE_BYTES, maxApps = CONSOLE_APPS } = {}) {
  // `${udid} ${bundleId}` -> { udid, bundleId, lines, bytes }, oldest first.
  const apps = new Map();
  const keyOf = (udid, bundleId) => `${udid} ${bundleId}`;
  const add = (app, line) => {
    // A line longer than all room is cut to its end.
    const bytes = Buffer.byteLength(line) + 1;
    const kept =
      bytes > maxBytes
        ? Buffer.from(line)
            .subarray(-(maxBytes - 1))
            .toString("utf8")
        : line;
    app.lines.push(kept);
    app.bytes += Buffer.byteLength(kept) + 1;
    while (app.bytes > maxBytes && app.lines.length > 1)
      app.bytes -= Buffer.byteLength(app.lines.shift()) + 1;
  };
  return {
    feed(udid, bundleId) {
      const key = keyOf(udid, bundleId);
      let app = apps.get(key);
      if (app) apps.delete(key);
      else app = { udid, bundleId, lines: [], bytes: 0 };
      apps.set(key, app);
      while (apps.size > maxApps) apps.delete(apps.keys().next().value);
      const decoder = new StringDecoder("utf8");
      let rest = "";
      return {
        write(chunk) {
          const parts = (rest + decoder.write(chunk)).split("\n");
          rest = parts.pop();
          // A line that never ends is cut once it is longer than all room.
          if (Buffer.byteLength(rest) > maxBytes) {
            add(app, rest);
            rest = "";
          }
          for (const line of parts) add(app, line.replace(/\r$/, ""));
        },
        end() {
          const last = rest + decoder.end();
          rest = "";
          if (last) add(app, last);
        },
      };
    },
    read(udid, bundleId) {
      let text = "";
      for (const app of apps.values()) {
        if (app.udid !== udid || (bundleId && app.bundleId !== bundleId)) continue;
        for (const line of app.lines) text += `${app.bundleId}: ${line}\n`;
      }
      return text;
    },
    forget(udid) {
      for (const [key, app] of apps) if (app.udid === udid) apps.delete(key);
    },
  };
}
