import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import {
  assertNoRestartResume,
  restartResumeSites,
} from "../helpers/restart-resume-guard.js";
import {
  applyBundlePatches,
  runtimeBundlePatches,
} from "../../server/features/assistants/runtimes/openclaw/runtime-bundle-patches.js";
import { runtimeManifest } from "../../server/features/assistants/runtimes/openclaw/runtime-manifest.js";

const pinned = runtimeManifest.version;
const resume = "dist/session-restart-resume-BxpIDUOk.mjs";
// The shape of 2026.11.13's startup resume (src/gateway/session-restart-resume.ts,
// minified): its entry point, the orphan withdrawal that spares the queued messages
// a marker reserved, the marker adoption and the early return that keeps a marker
// it did not adopt.
const shipped = [
  "async function resumeMarkedSessions(e){await resumeRestartStore(e,{})}",
  "async function prepareRestartStore(e,t){let a=[];",
  "a=await listOrphanedSessionPendingInputTargets(t,i.flatMap(({entry:e})=>e.resumeAfterRestart?.queuedInputIds??[]));}",
  "async function resumeRestartStore(e,t){",
  "const l=t.resumeAfterRestart??(s||c&&o?.some(e=>t.startedAt!==void 0&&t.startedAt>=e.startedAt&&t.startedAt<e.endedAt)||t.mainRestartRecovery&&t.abortedLastRun===true&&t.status===`interrupted`&&t.updatedAt<=performance.timeOrigin&&t.updatedAt>=performance.timeOrigin-LEGACY_RESTART_RESUME_WINDOW_MS?{queuedInputIds:[],...c?{sourceRunId:t.lifecycleRunId}:{}}:void 0);",
  "if(!l&&!t.mainRestartRecovery&&!c)return{result:void 0};",
  "}",
  "",
].join("\n");

// A package whose dist holds `files` ({ relative path: text }).
function packageDir(t, files) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "restart-resume-"));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  for (const [name, text] of Object.entries(files)) {
    fs.mkdirSync(path.dirname(path.join(dir, name)), { recursive: true });
    fs.writeFileSync(path.join(dir, name), text);
  }
  return dir;
}

// The other file the pinned version's patches touch, unpatched.
const others = {
  "dist/openclaw-state-lease-storage-DibOjvAL.mjs":
    "const o=n+(a?OPENCLAW_SQLITE_BUSY_TIMEOUT_MS:LEASE_CONTENTION_RETRY_TIMEOUT_MS);\n",
};

test("the shipped startup resume adopts markers and fails the guard", (t) => {
  const dir = packageDir(t, { [resume]: shipped });
  assert.deepEqual(restartResumeSites(dir), [
    { file: resume, adopts: 1, reserves: 1, keeps: 1 },
  ]);
  assert.throws(() => assertNoRestartResume(dir), /BxpIDUOk\.mjs.*no-restart-resume/);
});

test("the pinned version's patches leave no marker adoption or reservation", (t) => {
  const patches = runtimeBundlePatches[pinned];
  assert.deepEqual(
    patches.filter((patch) => patch.file === resume).map((patch) => patch.id),
    ["no-restart-resume", "no-restart-resume-clear", "no-restart-resume-inputs"],
  );
  const dir = packageDir(t, { ...others, [resume]: shipped });
  applyBundlePatches(dir, pinned);
  assert.deepEqual(assertNoRestartResume(dir), [
    { file: resume, adopts: 0, reserves: 0, keeps: 0 },
  ]);
});

test("leaving out any one patch still fails the guard", (t) => {
  for (const id of [
    "no-restart-resume",
    "no-restart-resume-clear",
    "no-restart-resume-inputs",
  ]) {
    const dir = packageDir(t, { ...others, [resume]: shipped });
    const rest = { [pinned]: runtimeBundlePatches[pinned].filter((p) => p.id !== id) };
    applyBundlePatches(dir, pinned, rest);
    assert.throws(() => assertNoRestartResume(dir), /no-restart-resume/, id);
  }
});

test("a package without the startup resume fails instead of passing silently", (t) => {
  const dir = packageDir(t, { "dist/other.mjs": "export const x = 1;\n" });
  assert.throws(() => assertNoRestartResume(dir), /No resumeMarkedSessions/);
});
