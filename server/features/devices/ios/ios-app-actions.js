import path from "node:path";
import { area, hostPath, privateCopy, whole } from "../device-app-actions.js";
import { bounded, invalid, logPriority, url } from "../device-input.js";
import { refusal } from "../device-registry.js";
import { copyOut, copyTreeIn, destination } from "../host-area.js";
import { appPackage } from "./app-package.js";
import { bundleId, containerPath, iosUrl, logPredicate } from "./ios-input.js";
import { collect, save, tailLines } from "./ios-stream.js";

/*
 * The actions of device-actions.js for apps, files, URLs and logs on an iOS
 * Simulator (ios-actions.js holds the screen's). `package` is an app's bundle id
 * (`com.example.app`). Answers keep the shapes of device-app-actions.js; where iOS
 * differs:
 *
 *   install     { device, path }                       an `.app` folder, a `.zip` with
 *                                                      one `.app` or an `.ipa`, built for
 *                                                      the simulator: { installed, bundleId, bytes }
 *   push        { device, package, path, devicePath }  into the app's data container
 *   pull        { device, package, devicePath, path }  out of it
 *   app_launch  { device, package }                    no activity on iOS
 *   app_stop    { device, package }
 *   apps        { device, all? }                       bundle ids
 *   open_url    { device, url }                        Safari, or the app of its scheme
 *   logs        { device, lines?, package?, tag?, priority?, crashes? }
 *                 the unified log of the last 15 minutes (`log show`), filtered by
 *                 the bridge's predicate grammar only (ios-input.js logPredicate);
 *                 on an iPhone, whose unified log the Mac cannot read, what the apps
 *                 AgentPier launched printed (`<bundle id>: <line>`), `tag` a text
 *                 to find in a line and `priority` without effect;
 *                 with `crashes`: the newest crash reports,
 *                 { reports: [{ at, name, bundleId, text, truncated }], truncated }
 *
 * A host path is the caller's area's, as on Android (host-area.js): the file or
 * folder is copied into a private folder first (copyTreeIn, no links), and only
 * that copy is sent to the bridge, once, as a blob. A container path is relative
 * to the app's data container (`Documents/a.txt`); the bridge resolves it there and
 * refuses `..` and links (DEVICE_CONTAINER_PATH_INVALID). Install and push on a
 * simulator need the owner's consent on the Mac (DEVICE_BRIDGE_SIMULATOR_APPS_OFF
 * otherwise); on an iPhone (source "iphone") adding the phone was that consent: its
 * apps run sandboxed on the phone, never on the Mac.
 */
const LOG_SPAN = "15m";
const LOG_BYTES = 16 * 2 ** 20;
// `log show` leaves out info and debug messages unless asked: from priority V or D
// both, from I info (the bridge's typed `level`, never a free argument).
const LOG_LEVEL = Object.freeze({ V: "debug", D: "debug", I: "info" });
const CRASHES = 5;
const CRASH_BYTES = 4 * 2 ** 20;
// `log show`'s own lines around the entries.
const logLine = (line) =>
  !/^(Timestamp\s|Filtering the log data|Skipping info)/.test(line);

// The stored record of device `id`, or null.
function recordOf(call, id) {
  try {
    return call.devices.store.get(id);
  } catch {
    return null;
  }
}
const isIphone = (call, id) => recordOf(call, id)?.source === "iphone";

// Install and push put code or files onto the simulator: refused before anything
// is copied or uploaded while the owner has not allowed it on that Mac. An iPhone's
// apps run on the phone, so the simulators' switch is not asked.
function appsAllowed(call, id) {
  const record = recordOf(call, id);
  if (!record || record.source === "iphone") return;
  if (call.devices.sources?.simulator?.appsAllowed?.(record) === false)
    throw refusal("DEVICE_BRIDGE_SIMULATOR_APPS_OFF");
}
// The forms an app comes in (app-package.js), checked before anything is copied.
const APP_FORMS = /\.(app|zip|ipa)$/i;

const needPackage = (input) => {
  if (input.package === undefined) throw invalid("package");
  return bundleId(input.package);
};

// The app `name` as the simulator lists it, or null.
async function appOf(call, id, name) {
  const { apps } = await call.ios(id, "apps", { all: true });
  return (Array.isArray(apps) ? apps : []).find((app) => app?.bundleId === name) ?? null;
}

// One crash report of the bridge's NDJSON (client/ios/crash-reports.js).
function crashReport(line, room) {
  let report;
  try {
    report = JSON.parse(line);
  } catch {
    return null;
  }
  if (!report || typeof report.text !== "string") return null;
  let bundle = null;
  try {
    bundle =
      JSON.parse(report.text.slice(0, report.text.indexOf("\n")))?.bundleID ?? null;
  } catch {}
  const text = bounded(report.text, room);
  return {
    at: typeof report.modifiedAt === "string" ? report.modifiedAt : null,
    name: typeof report.name === "string" ? report.name.slice(0, 200) : null,
    bundleId: typeof bundle === "string" ? bundle.slice(0, 200) : null,
    text: text.text,
    truncated: text.truncated || report.truncated === true,
  };
}

async function crashes(call, id, name) {
  const what = isIphone(call, id) ? "this iPhone" : "this simulator";
  const stream = await call.iosStream(id, "crashes", {
    ...(name && { bundleId: name }),
    count: CRASHES,
    maxBytes: CRASH_BYTES,
  });
  const { buffer, truncated } = await collect(stream, CRASH_BYTES);
  const room = Math.floor(call.limits.outputBytes / CRASHES);
  const reports = buffer
    .toString("utf8")
    .split("\n")
    .filter(Boolean)
    .map((line) => crashReport(line, room))
    .filter(Boolean);
  const cut = truncated || reports.some((report) => report.truncated);
  return {
    reports,
    truncated: cut,
    ...(!reports.length && {
      note: `No crash report of ${name ?? what} in the last 7 days.`,
    }),
    ...(cut && { note: `Each report is cut at ${room} bytes.` }),
  };
}

// The console lines of the apps AgentPier launched on an iPhone (the bridge's
// client/ios/iphone-logs.js): `tag` is a text to find in a line after its bundle id.
async function iphoneLogs(call, id, { name, lines, tag }) {
  const { outputBytes } = call.limits;
  const stream = await call.iosStream(id, "logs", {
    ...(name && { bundleId: name }),
    maxBytes: LOG_BYTES,
  });
  const read = await tailLines(stream, {
    maxBytes: LOG_BYTES,
    keep: lines,
    wanted: (line) => !tag || line.slice(line.indexOf(": ") + 2).includes(tag),
  });
  const cut = bounded(read.lines.join("\n"), outputBytes, { tail: true });
  const kept = cut.truncated ? cut.text.split("\n").slice(1) : read.lines;
  return {
    lines: kept,
    truncated: cut.truncated,
    ...(cut.truncated && { note: `Showing the last ${kept.length} lines.` }),
    ...(!read.lines.length && {
      note: `No lines. On an iPhone only apps AgentPier launched (device_app_launch) have logs: what ${name ?? "they"} printed since.`,
    }),
  };
}

export const iosAppActions = {
  async install(input, call) {
    const { id } = call.device(input.device);
    const requested = hostPath(input.path);
    if (!APP_FORMS.test(path.basename(requested)))
      throw refusal("DEVICE_APP_INVALID", 409, {
        detail: "not an .app folder, a .zip or an .ipa",
      });
    appsAllowed(call, id);
    return call.actions.staged(async (folder) => {
      const source = path.join(folder, "source");
      const copied = await copyTreeIn({
        area: await area(call),
        requested,
        target: source,
        maxBytes: call.limits.pushBytes,
        protectedRoots: call.protectedRoots,
      });
      const app = await appPackage(
        { source, kind: copied.kind, name: copied.name },
        folder,
        { maxBytes: call.limits.pushBytes },
      );
      const answer = await call.ios(id, "install", { file: app.zip });
      return { installed: copied.path, bundleId: answer.bundleId, bytes: copied.bytes };
    });
  },

  async push(input, call) {
    const { id } = call.device(input.device);
    const name = needPackage(input);
    const requested = hostPath(input.path);
    const remote = containerPath(input.devicePath);
    appsAllowed(call, id);
    return call.actions.staged(async (folder) => {
      const { file } = await privateCopy(call, folder, requested);
      const answer = await call.ios(id, "push", { bundleId: name, path: remote, file });
      return { pushed: remote, bytes: answer.bytes };
    });
  },

  async pull(input, call) {
    const { id } = call.device(input.device);
    if (!call.areaWritable()) throw refusal("DEVICE_PULL_SANDBOXED", 403);
    const name = needPackage(input);
    const remote = containerPath(input.devicePath);
    const requested = hostPath(input.path);
    const into = await area(call);
    const limit = call.limits.pullBytes;
    destination(into, requested, { protectedRoots: call.protectedRoots });
    return call.actions.staged(async (folder) => {
      const staged = path.join(folder, "payload");
      const stream = await call.iosStream(id, "pull", {
        bundleId: name,
        path: remote,
        maxBytes: limit,
      });
      const saved = await save(stream, staged, limit);
      if (saved.truncated) throw refusal("DEVICE_FILE_TOO_LARGE", 400, { limit });
      const written = await copyOut({
        area: into,
        requested,
        source: staged,
        maxBytes: limit,
        protectedRoots: call.protectedRoots,
        signal: call.signal,
      });
      return { pulled: written.path, bytes: written.bytes };
    });
  },

  async app_launch(input, call) {
    const { id } = call.device(input.device);
    const name = bundleId(input.package);
    // An iOS app has no activities.
    if (input.activity !== undefined) throw invalid("activity");
    call.actions.loading(id);
    await call.ios(id, "launch", { bundleId: name });
    return { launched: name };
  },

  async app_stop(input, call) {
    const { id } = call.device(input.device);
    const name = bundleId(input.package);
    await call.ios(id, "terminate", { bundleId: name });
    return { stopped: name };
  },

  async apps(input, call) {
    const { id } = call.device(input.device);
    if (input.all !== undefined && typeof input.all !== "boolean") throw invalid("all");
    const answer = await call.ios(id, "apps", { all: input.all === true });
    const names = (Array.isArray(answer?.apps) ? answer.apps : [])
      .map((app) => app?.bundleId)
      .filter((value) => typeof value === "string")
      .sort();
    const packages = names.slice(0, call.limits.apps);
    const cut = packages.length < names.length;
    return {
      packages,
      total: names.length,
      truncated: cut,
      ...(cut && { note: `Showing the first ${packages.length} packages.` }),
    };
  },

  async open_url(input, call) {
    const { id } = call.device(input.device);
    const target = iosUrl(url(input.url));
    call.actions.loading(id);
    await call.ios(id, "openurl", { url: target });
    return { opened: target };
  },

  async logs(input, call) {
    const { id } = call.device(input.device);
    const { logLines, logLinesMax, outputBytes } = call.limits;
    if (input.crashes !== undefined && typeof input.crashes !== "boolean")
      throw invalid("crashes");
    const lines = whole(input.lines, "lines", 1, logLinesMax, logLines);
    const name = input.package === undefined ? null : bundleId(input.package);
    if (input.crashes === true) return crashes(call, id, name);
    if (isIphone(call, id)) {
      // Found as text in the console lines here, so any short text without
      // control characters, not logcat's word grammar.
      if (
        input.tag !== undefined &&
        (typeof input.tag !== "string" ||
          !input.tag ||
          input.tag.length > 64 ||
          /\p{Cc}/u.test(input.tag))
      )
        throw invalid("tag");
      if (input.priority !== undefined) logPriority(input.priority);
      return iphoneLogs(call, id, { name, lines, tag: input.tag });
    }
    let process;
    let subsystem;
    if (name) {
      const app = await appOf(call, id, name);
      if (!app) return { lines: [], truncated: false, note: `${name} is not installed.` };
      // A bridge of before the executable was listed: the app's own subsystem.
      if (typeof app.executable === "string" && app.executable) process = app.executable;
      else subsystem = name;
    }
    const predicate = logPredicate({
      tag: input.tag,
      priority: input.priority,
      process,
      subsystem,
    });
    const stream = await call.iosStream(id, "logs", {
      ...(predicate && { predicate }),
      last: LOG_SPAN,
      level: Object.hasOwn(LOG_LEVEL, input.priority ?? "")
        ? LOG_LEVEL[input.priority]
        : "default",
      maxBytes: LOG_BYTES,
    });
    const read = await tailLines(stream, {
      maxBytes: LOG_BYTES,
      keep: lines,
      wanted: logLine,
    });
    const cut = bounded(read.lines.join("\n"), outputBytes, { tail: true });
    const kept = cut.truncated ? cut.text.split("\n").slice(1) : read.lines;
    // The bridge keeps the newest bytes, so a long log loses only older lines.
    return {
      lines: kept,
      truncated: cut.truncated,
      ...(cut.truncated && { note: `Showing the last ${kept.length} lines.` }),
    };
  },
};
