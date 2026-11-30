import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import YAML from "yaml";
import { globPattern } from "../../scripts/assistant-runtime-paths.mjs";

// The iOS Simulator contract's workflow (.github/workflows/ios-simulators.yml): it
// runs only on a macOS runner, opts in to the contract itself, is triggered by the
// bridge's iOS side, and runs at night and on release through full.yml without
// gating the full suite's result.
const root = path.resolve(import.meta.dirname, "../..");
const workflow = (name) =>
  YAML.parse(fs.readFileSync(path.join(root, ".github/workflows", name), "utf8"));

test("the iOS contract runs on macOS only, opted in, and never gates the full suite", () => {
  const ios = workflow("ios-simulators.yml");
  const { contract } = ios.jobs;
  assert.match(contract["runs-on"], /^macos-/);
  const step = contract.steps.find((entry) => entry.name === "iOS Simulator contract");
  assert.equal(step.env.AGENTPIER_IOS_CONTRACT, "1");
  assert.match(step.run, /tests\/integration\/ios-simulator-contract\.test\.js/);
  // Nothing else in the repository opts in.
  for (const name of fs.readdirSync(path.join(root, ".github/workflows")))
    if (name !== "ios-simulators.yml")
      assert.doesNotMatch(
        fs.readFileSync(path.join(root, ".github/workflows", name), "utf8"),
        /AGENTPIER_IOS_CONTRACT/,
        name,
      );
  const patterns = ios.on.pull_request.paths.map(globPattern);
  for (const file of [
    "server/features/devices/ios/ios-actions.js",
    "server/features/device-bridges/client/ios/wda-runner.js",
    "server/features/devices/simulator-source.js",
    "server/features/devices/ios-manifest.js",
    "tests/integration/ios-simulator-contract.test.js",
  ])
    assert.ok(
      patterns.some((pattern) => pattern.test(file)),
      file,
    );
  assert.equal(
    patterns.some((pattern) => pattern.test("web/features/devices/x.jsx")),
    false,
  );
  const full = workflow("full.yml");
  assert.equal(
    full.jobs["ios-simulators"].uses,
    "./.github/workflows/ios-simulators.yml",
  );
  assert.equal(full.jobs.result.needs.includes("ios-simulators"), false);
});
