import test from "node:test";
import assert from "node:assert/strict";
import { iosManifest } from "../../server/features/devices/ios-manifest.js";

// The pinned WebDriverAgent runner of iOS Simulators (ios-manifest.js); nothing here
// reaches the network.

test("the manifest pins a version and a 64-hex sha256 from an allowed host", () => {
  const { wda } = iosManifest;
  assert.match(wda.version, /^\d+\.\d+\.\d+$/);
  assert.deepEqual(Object.keys(wda.runners).sort(), ["arm64", "x86_64"]);
  for (const [arch, runner] of Object.entries(wda.runners)) {
    const url = new URL(runner.url);
    assert.equal(url.protocol, "https:");
    assert.ok(wda.hosts.includes(url.hostname), url.hostname);
    // The prebuilt simulator runner of exactly the pinned release and architecture.
    assert.equal(
      url.pathname,
      `/appium/WebDriverAgent/releases/download/v${wda.version}/WebDriverAgentRunner-Build-Sim-${arch}.zip`,
    );
    assert.match(runner.sha256, /^[0-9a-f]{64}$/);
    for (const field of ["size", "files", "expandedBytes"])
      assert.ok(Number.isSafeInteger(runner[field]) && runner[field] > 0, field);
    assert.ok(runner.expandedBytes < 64 << 20);
  }
  assert.equal(wda.app, "WebDriverAgentRunner-Runner.app");
  assert.match(wda.bundleId, /^[A-Za-z0-9.-]+$/);
  assert.ok(Object.isFrozen(iosManifest) && Object.isFrozen(wda.runners.arm64));
});

test("the live view's MJPEG settings stay within what WDA accepts", () => {
  const { framerate, quality, scaling } = iosManifest.mjpeg;
  assert.ok(framerate >= 1 && framerate <= 60);
  assert.ok(quality >= 1 && quality <= 100);
  assert.ok(scaling >= 1 && scaling <= 100);
});

test("the iPhones' WebDriverAgent source is the same release's tag archive", () => {
  const { wda, wdaSource } = iosManifest;
  assert.equal(wdaSource.version, wda.version);
  const url = new URL(wdaSource.url);
  assert.equal(url.protocol, "https:");
  assert.ok(wdaSource.hosts.includes(url.hostname));
  assert.ok(wdaSource.hosts.some((host) => host === "codeload.github.com"));
  assert.equal(
    url.pathname,
    `/appium/WebDriverAgent/archive/refs/tags/v${wdaSource.version}.zip`,
  );
  assert.equal(wdaSource.top, `WebDriverAgent-${wdaSource.version}`);
  assert.match(wdaSource.sha256, /^[0-9a-f]{64}$/);
  for (const field of ["size", "files", "expandedBytes"])
    assert.ok(Number.isSafeInteger(wdaSource[field]) && wdaSource[field] > 0, field);
  assert.ok(wdaSource.expandedBytes < 64 << 20);
  assert.ok(Object.isFrozen(wdaSource) && Object.isFrozen(wdaSource.hosts));
});
