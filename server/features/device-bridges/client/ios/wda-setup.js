import fs from "node:fs";
import path from "node:path";
import { iosManifest } from "../../../devices/ios-manifest.js";
import { downloadPinned } from "../pinned-fetch.js";
import { extractZip } from "../zip-extract.js";
import { runTool } from "./simctl.js";

/*
 * WebDriverAgent's runner on a bridge Mac: Appium's prebuilt simulator runner of
 * the pinned release (devices/ios-manifest.js), never built here.
 *
 * - It lives in `<cache>/wda/<version>-<arch>/WebDriverAgentRunner-Runner.app`,
 *   with `ready.json { version, sha256 }` beside it once it is complete. A bridge
 *   that starts again finds it there; another pinned version is fetched once, and
 *   older folders are removed after it is in place.
 * - Fetched only on demand (`ensure`: the first UI operation, the live view or
 *   `ios.prepare`), so a Mac paired for phones never downloads it. The archive comes
 *   from the pin's hosts (pinned-fetch.js), its size and SHA-256 are checked before
 *   it is unpacked, and it is unpacked by zip-extract.js below its one top folder
 *   with no links (the pinned archives hold none), into a temp folder that is
 *   renamed into place.
 * - `capability()` is the hello's `wda: { version, state, problem }`:
 *   absent -> downloading -> ready | failed. A failed download is
 *   WDA_DOWNLOAD_FAILED and is fetched again only with `ensure({ retry: true })` or
 *   at the bridge's next start. A runner that does not start on a simulator
 *   (`runnerFailed()`, wda-runner.js) shows as failed with WDA_FAILED until one
 *   starts (`runnerStarted()`); it is tried again at the next use. `signal` (the
 *   bridge's stop) ends a download.
 */
const READY = "ready.json";

/**
 * The architecture of this Mac's simulators: arm64 on Apple silicon, also when the
 * bridge's Node runs under Rosetta, else x86_64.
 */
export async function simulatorArch({ run = runTool } = {}) {
  const answer = await run("/usr/sbin/sysctl", ["-n", "hw.optional.arm64"], {
    timeoutMs: 5000,
  });
  return answer.code === 0 && answer.stdout.trim() === "1" ? "arm64" : "x86_64";
}

export function wdaSetup({
  home,
  manifest = iosManifest,
  arch,
  fetch: fetchImpl = globalThis.fetch,
  onChange = () => {},
  log = () => {},
  signal,
}) {
  const { version } = manifest.wda;
  const runner = manifest.wda.runners[arch] ?? null;
  const root = path.join(home.cache, "wda");
  const folder = path.join(root, `${version}-${arch}`);
  const app = path.join(folder, manifest.wda.app);
  const complete = () => {
    try {
      const ready = JSON.parse(fs.readFileSync(path.join(folder, READY), "utf8"));
      return (
        runner !== null &&
        ready?.version === version &&
        ready?.sha256 === runner.sha256 &&
        fs.lstatSync(path.join(app, "Info.plist")).isFile()
      );
    } catch {
      return false;
    }
  };
  let state = complete() ? "ready" : "absent";
  let runnerProblem = false;
  let running = null;
  const set = (next) => {
    if (next === state) return;
    state = next;
    onChange();
  };

  // Removes what is in the cache's WDA folder besides the current runner.
  const tidy = () => {
    let names = [];
    try {
      names = fs.readdirSync(root);
    } catch {}
    for (const name of names)
      if (name !== path.basename(folder))
        fs.rmSync(path.join(root, name), { recursive: true, force: true });
  };

  async function fetchRunner() {
    if (!runner) throw Object.assign(new Error("arch"), { code: "WDA_DOWNLOAD_FAILED" });
    log(`Downloading WebDriverAgent ${version} for this Mac's simulators.`);
    fs.mkdirSync(root, { recursive: true, mode: 0o700 });
    const work = fs.mkdtempSync(path.join(root, ".download-"));
    try {
      const archive = path.join(work, "runner.zip");
      await downloadPinned(fetchImpl, runner, manifest.wda.hosts, archive, {
        code: "WDA_DOWNLOAD_FAILED",
        stop: signal,
      });
      const unpacked = path.join(work, "unpacked");
      await extractZip(archive, unpacked, {
        top: manifest.wda.app,
        maxFiles: runner.files + 16,
        maxBytes: runner.expandedBytes,
      });
      fs.writeFileSync(
        path.join(unpacked, READY),
        `${JSON.stringify({ version, sha256: runner.sha256 })}\n`,
        { mode: 0o600 },
      );
      fs.rmSync(folder, { recursive: true, force: true });
      fs.renameSync(unpacked, folder);
    } finally {
      fs.rmSync(work, { recursive: true, force: true });
    }
    tidy();
  }

  return {
    version,
    state: () => state,
    capability: () => ({
      version,
      state: runnerProblem && state === "ready" ? "failed" : state,
      problem:
        state === "failed"
          ? "WDA_DOWNLOAD_FAILED"
          : runnerProblem && state === "ready"
            ? "WDA_FAILED"
            : null,
    }),
    /** The runner's app folder, fetched first when needed: `{ app }` or `{ problem }`. */
    ensure({ retry = false } = {}) {
      if (state === "ready" && complete()) return Promise.resolve({ app });
      if (running) return running;
      if (state === "failed" && !retry)
        return Promise.resolve({ problem: "WDA_DOWNLOAD_FAILED" });
      set("downloading");
      running = fetchRunner()
        .then(() => {
          set("ready");
          return { app };
        })
        .catch((error) => {
          log(
            `Could not fetch WebDriverAgent (${error?.code || error?.name || "error"}).`,
          );
          set("failed");
          return { problem: "WDA_DOWNLOAD_FAILED" };
        })
        .finally(() => (running = null));
      return running;
    },
    runnerFailed() {
      if (runnerProblem) return;
      runnerProblem = true;
      onChange();
    },
    runnerStarted() {
      if (!runnerProblem) return;
      runnerProblem = false;
      onChange();
    },
  };
}
