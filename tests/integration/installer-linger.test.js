import test from "node:test";
import assert from "node:assert/strict";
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
