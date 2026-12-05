import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs/promises";
import path from "node:path";
import { setupFixture } from "../helpers/setup-fixture.js";
import { installerMain } from "../../scripts/release-install.mjs";

// Records the order of the lingering step and the service installation.
function recorder(f, status = "enabled") {
  const order = [];
  return {
    order,
    injected: {
      linger: async () => {
        order.push("linger");
        return { status, command: "sudo loginctl enable-linger u" };
      },
      serviceRunner: async (input) => {
        order.push("service");
        await f.dependencies.serviceRunner(input);
      },
    },
  };
}

// Records lingering, the service inspection and the service installation in order.
function ordered(f, manager) {
  const r = recorder(f);
  return {
    ...r,
    injected: {
      ...r.injected,
      userManager: async () => manager,
      inspectService: async (input) => {
        r.order.push("inspect");
        return f.dependencies.inspectService(input);
      },
    },
  };
}

for (const resume of [true, false])
  test(`Linux ${resume ? "setup" : "installation"} enables lingering before the service`, async (t) => {
    const f = await setupFixture(t);
    const r = recorder(f);
    const result = await f.install({ resume }, { ...r.injected, platform: "linux" });
    assert.deepEqual(r.order, ["linger", "service"]);
    assert.deepEqual(result.linger, {
      status: "enabled",
      command: "sudo loginctl enable-linger u",
    });
  });

test("a running user manager is inspected before lingering is enabled", async (t) => {
  const f = await setupFixture(t);
  const r = ordered(f, true);
  await f.install({}, { ...r.injected, platform: "linux" });
  assert.deepEqual(r.order.slice(0, 2), ["inspect", "linger"]);
});

test("without a user manager lingering comes before the service inspection", async (t) => {
  const f = await setupFixture(t);
  const r = ordered(f, false);
  await f.install({}, { ...r.injected, platform: "linux" });
  assert.deepEqual(r.order.slice(0, 2), ["linger", "inspect"]);
});

test("a service conflict leaves lingering untouched", async (t) => {
  const f = await setupFixture(t);
  f.state.service = "conflict";
  const r = ordered(f, true);
  await assert.rejects(
    f.install({}, { ...r.injected, platform: "linux" }),
    /Setup conflict/,
  );
  assert.deepEqual(r.order, ["inspect"]);
});

for (const resume of [true, false]) {
  const name = resume ? "setup" : "installation";
  test(`a taken port fails the ${name} before lingering`, async (t) => {
    const f = await setupFixture(t);
    const r = ordered(f, false);
    await assert.rejects(
      f.install(
        { resume },
        {
          ...r.injected,
          platform: "linux",
          ports: {
            inUse: async (port) => port === 4380,
            identify: async () => ({ agentpier: true, own: false }),
            interactive: false,
          },
        },
      ),
      /Port 4380 is in use by another user's AgentPier\..*--port 4381/,
    );
    assert.deepEqual(r.order, []);
  });

  test(`a missing dependency fails the ${name} before lingering`, async (t) => {
    const f = await setupFixture(t);
    const r = ordered(f, false);
    const run = async (command, args) =>
      command === "tmux"
        ? Promise.reject(Error("missing"))
        : f.dependencies.run(command, args);
    await assert.rejects(
      f.install(
        { resume, installDependencies: false },
        { ...r.injected, run, platform: "linux" },
      ),
      /Missing tmux/,
    );
    assert.deepEqual(r.order, []);
  });
}

test("a refused lingering still completes the installation", async (t) => {
  const f = await setupFixture(t);
  const r = recorder(f, "refused");
  const result = await f.install({}, { ...r.injected, platform: "linux" });
  assert.equal(result.serviceInstalled, true);
  assert.equal(result.linger.status, "refused");
});

for (const [name, overrides, injected] of [
  ["without the service", { service: false }, { platform: "linux" }],
  ["on macOS", {}, { platform: "darwin" }],
])
  test(`lingering is never touched ${name}`, async (t) => {
    const f = await setupFixture(t);
    const r = recorder(f);
    const result = await f.install(overrides, { ...r.injected, ...injected });
    assert.ok(!r.order.includes("linger"));
    assert.equal("linger" in result, false);
  });

const linuxResult = {
  installRoot: "/existing",
  dataDir: "/data",
  serviceInstalled: true,
  linger: { status: "refused", command: "sudo loginctl enable-linger u" },
};

for (const platform of ["linux", "darwin"])
  test(`installerMain on ${platform} keeps stdout to the JSON result`, async () => {
    const printed = [];
    const errors = [];
    const code = await installerMain(["--install-root", "/existing"], {
      install: async () => linuxResult,
      offer: async () => {},
      print: (text) => printed.push(text),
      printError: (text) => errors.push(text),
      platform,
      env: {},
    });
    assert.equal(code, 0);
    assert.deepEqual(printed, [JSON.stringify(linuxResult, null, 2)]);
    if (platform === "darwin") assert.deepEqual(errors, []);
    else {
      assert.equal(errors[0], "AgentPier is running at http://127.0.0.1:4380.");
      assert.match(errors[1], /sudo loginctl enable-linger u$/);
      assert.match(errors[2], /Tailscale/);
    }
  });

for (const resume of [true, false])
  test(`the ${resume ? "setup" : "installation"} keeps a chosen port for service, health and config`, async (t) => {
    const f = await setupFixture(t);
    const seen = { service: [], health: [], inspect: [] };
    const result = await f.install(
      { resume, port: 4381 },
      {
        platform: "darwin",
        serviceRunner: async (input) => {
          seen.service.push(input.config.port);
          await f.dependencies.serviceRunner(input);
        },
        health: async ({ port }) => seen.health.push(port) > 0,
        inspectService: async (input) => {
          seen.inspect.push(input.port);
          return f.dependencies.inspectService(input);
        },
      },
    );
    assert.equal(result.port, 4381);
    assert.deepEqual(seen.service, [4381]);
    assert.ok(seen.health.length && seen.health.every((port) => port === 4381));
    if (resume) {
      assert.ok(seen.inspect.every((port) => port === 4381));
      assert.equal(result.url, "http://127.0.0.1:4381");
    }
    const config = JSON.parse(
      await fs.readFile(path.join(f.dataDir, "config.json"), "utf8"),
    );
    assert.equal(config.port, 4381);
  });
