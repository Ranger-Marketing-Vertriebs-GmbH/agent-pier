import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { applicationFixture, enabledAssistants } from "../helpers/application.js";
import { fakeManagedChromium } from "../helpers/managed-chromium.js";

// The managed browser is detected first, wherever the host runs.
const withManagedBrowser = (prepare) => async (dataDir) => {
  await prepare?.(dataDir);
  const root = path.join(dataDir, "clis");
  fs.mkdirSync(root, { recursive: true, mode: 0o700 });
  fakeManagedChromium(root);
};

test("detect works with the agents feature off", async (t) => {
  const f = await applicationFixture(t, { prepareDataDir: withManagedBrowser() });
  const services = f.application;
  assert.equal(services.assistants, null);
  assert.equal(typeof services.browserHost.detect, "function");
  const found = await services.browserHost.detect();
  assert.equal(
    found.executablePath,
    fs.realpathSync(path.join(f.dataDir, "clis", "chromium", "chrome", "chrome")),
  );
  assert.equal(found.managed, true);
  assert.equal(services.browserHost.problem(), null);
});

test("the agent graph uses the same host instance", async (t) => {
  const f = await applicationFixture(t, {
    prepareDataDir: withManagedBrowser(enabledAssistants.prepareDataDir),
  });
  const services = f.application;
  assert.ok(services.assistantWebTools, "agents are on");
  assert.equal(services.assistantWebTools.detect, services.browserHost.detection.detect);
  assert.equal(
    services.assistantWebTools.prepareLaunch,
    services.browserHost.detection.prepare,
  );
  // The agents' browser state reads the managed app through the shared detection.
  assert.equal(services.assistantWebTools.detect().managed, true);
});
