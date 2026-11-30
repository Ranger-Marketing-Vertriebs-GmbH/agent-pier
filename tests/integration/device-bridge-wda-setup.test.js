import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import yazl from "yazl";
import { bridgeHome } from "../../server/features/device-bridges/client/bridge-home.js";
import {
  simulatorArch,
  wdaSetup,
} from "../../server/features/device-bridges/client/ios/wda-setup.js";
import { fakeWdaRunner, releaseFetch, WDA_BUNDLE } from "../helpers/fake-xcode.js";

// WebDriverAgent's prebuilt simulator runner on a bridge Mac
// (client/ios/wda-setup.js): fetched from the pin's hosts, checked, unpacked into
// the bridge's cache once per pinned version. Nothing reaches the network.
const timeout = 30_000;

function bridge(t) {
  const dir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "wda-setup-")));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  return bridgeHome({ AGENTPIER_DEVICE_BRIDGE_HOME: dir });
}
const wdaFolder = (home) => path.join(home.cache, "wda");

function setup(home, fake, served = new Map([[fake.runner.url, fake.bytes]]), more = {}) {
  const host = releaseFetch(served);
  const states = [];
  const wda = wdaSetup({
    home,
    manifest: fake.manifest,
    arch: "arm64",
    fetch: host.fetch,
    onChange: () => states.push(wda.capability()),
    ...more,
  });
  return { wda, host, states };
}

test(
  "the runner is fetched through GitHub's redirect, checked and unpacked",
  { timeout },
  async (t) => {
    const home = bridge(t);
    const fake = await fakeWdaRunner();
    const { wda, host, states } = setup(home, fake);
    assert.deepEqual(wda.capability(), {
      version: fake.manifest.wda.version,
      state: "absent",
      problem: null,
    });
    const { app } = await wda.ensure();
    assert.equal(path.basename(app), "WebDriverAgentRunner-Runner.app");
    assert.ok(app.startsWith(wdaFolder(home)));
    const info = JSON.parse(fs.readFileSync(path.join(app, "Info.plist"), "utf8"));
    assert.equal(info.CFBundleIdentifier, WDA_BUNDLE);
    // The executable stays executable (the rest depends on the umask).
    assert.ok(fs.statSync(path.join(app, "WebDriverAgentRunner-Runner")).mode & 0o100);
    assert.deepEqual(
      host.requests.map((url) => new URL(url).hostname),
      ["github.com", "release-assets.githubusercontent.com"],
    );
    assert.deepEqual(
      states.map((state) => state.state),
      ["downloading", "ready"],
    );
    assert.equal(wda.state(), "ready");
    // Nothing of the download is left beside the runner.
    assert.deepEqual(fs.readdirSync(wdaFolder(home)), [
      `${fake.manifest.wda.version}-arm64`,
    ]);
  },
);

test(
  "a checksum mismatch gives WDA_DOWNLOAD_FAILED and leaves no folder",
  { timeout },
  async (t) => {
    const home = bridge(t);
    const fake = await fakeWdaRunner();
    const tampered = Buffer.from(fake.bytes);
    tampered[tampered.length - 30] ^= 0xff;
    const { wda } = setup(home, fake, new Map([[fake.runner.url, tampered]]));
    assert.deepEqual(await wda.ensure(), { problem: "WDA_DOWNLOAD_FAILED" });
    assert.deepEqual(wda.capability(), {
      version: fake.manifest.wda.version,
      state: "failed",
      problem: "WDA_DOWNLOAD_FAILED",
    });
    assert.deepEqual(fs.readdirSync(wdaFolder(home)), []);
  },
);

test("a redirect to a host outside the pin is refused", { timeout }, async (t) => {
  const home = bridge(t);
  const fake = await fakeWdaRunner();
  const asked = [];
  const wda = wdaSetup({
    home,
    manifest: fake.manifest,
    arch: "arm64",
    fetch: async (url) => {
      asked.push(url);
      return new Response(null, {
        status: 302,
        headers: { location: "https://evil.example/runner.zip" },
      });
    },
  });
  assert.deepEqual(await wda.ensure(), { problem: "WDA_DOWNLOAD_FAILED" });
  assert.deepEqual(asked, [fake.runner.url]);
});

test(
  "a failed download is not retried without retry; retry fetches again",
  { timeout },
  async (t) => {
    const home = bridge(t);
    const fake = await fakeWdaRunner();
    const served = new Map();
    const { wda, host } = setup(home, fake, served);
    assert.deepEqual(await wda.ensure(), { problem: "WDA_DOWNLOAD_FAILED" });
    served.set(fake.runner.url, fake.bytes);
    assert.deepEqual(await wda.ensure(), { problem: "WDA_DOWNLOAD_FAILED" });
    assert.equal(host.requests.length, 1);
    assert.ok((await wda.ensure({ retry: true })).app);
    assert.equal(wda.state(), "ready");
  },
);

test(
  "a second ensure does not fetch again, and a restarted bridge finds the runner",
  { timeout },
  async (t) => {
    const home = bridge(t);
    const fake = await fakeWdaRunner();
    const first = setup(home, fake);
    // Two at once share one download.
    const [one, two] = await Promise.all([first.wda.ensure(), first.wda.ensure()]);
    assert.equal(one.app, two.app);
    await first.wda.ensure();
    assert.equal(first.host.requests.length, 2);
    const again = setup(home, fake);
    assert.equal(again.wda.state(), "ready");
    assert.equal((await again.wda.ensure()).app, one.app);
    assert.deepEqual(again.host.requests, []);
  },
);

test("a runner whose files were removed is fetched again", { timeout }, async (t) => {
  const home = bridge(t);
  const fake = await fakeWdaRunner();
  const { app } = await setup(home, fake).wda.ensure();
  fs.rmSync(path.join(app, "Info.plist"));
  const again = setup(home, fake);
  assert.equal(again.wda.state(), "absent");
  assert.ok((await again.wda.ensure()).app);
  assert.equal(again.host.requests.length, 2);
});

test(
  "a new pin fetches once and removes the older runner after success",
  { timeout },
  async (t) => {
    const home = bridge(t);
    const old = await fakeWdaRunner({ version: "16.15.2" });
    await setup(home, old).wda.ensure();
    const fresh = await fakeWdaRunner({ version: "16.15.3" });
    const { wda } = setup(home, fresh);
    assert.equal(wda.state(), "absent");
    await wda.ensure();
    assert.deepEqual(fs.readdirSync(wdaFolder(home)), ["16.15.3-arm64"]);
  },
);

test(
  "an archive with a link or a second top folder is refused",
  { timeout },
  async (t) => {
    const app = "WebDriverAgentRunner-Runner.app";
    for (const extra of [
      [{ name: "Other.app/Info.plist", content: "{}", mode: 0o644 }],
      "link",
    ]) {
      const home = bridge(t);
      let fake;
      if (extra === "link") {
        // A link inside the app, which the unpacker never makes.
        fake = await fakeWdaRunner();
        const archive = new yazl.ZipFile();
        archive.addBuffer(Buffer.from("{}"), `${app}/Info.plist`, { mode: 0o100644 });
        archive.addBuffer(Buffer.from("/etc/passwd"), `${app}/link`, { mode: 0o120777 });
        const chunks = [];
        archive.outputStream.on("data", (chunk) => chunks.push(chunk));
        const done = new Promise((resolve) => archive.outputStream.on("end", resolve));
        archive.end();
        await done;
        const bytes = Buffer.concat(chunks);
        const { createHash } = await import("node:crypto");
        Object.assign(fake.runner, {
          sha256: createHash("sha256").update(bytes).digest("hex"),
          size: bytes.length,
        });
        fake.bytes = bytes;
      } else fake = await fakeWdaRunner({ extra });
      const { wda } = setup(home, fake);
      assert.deepEqual(await wda.ensure(), { problem: "WDA_DOWNLOAD_FAILED" });
      assert.deepEqual(fs.readdirSync(wdaFolder(home)), []);
    }
  },
);

test(
  "an architecture without a pinned runner fails without a download",
  { timeout },
  async (t) => {
    const home = bridge(t);
    const fake = await fakeWdaRunner({ arch: "arm64" });
    const { wda, host } = setup(home, fake, undefined, { arch: "x86_64" });
    assert.deepEqual(await wda.ensure(), { problem: "WDA_DOWNLOAD_FAILED" });
    assert.deepEqual(host.requests, []);
  },
);

test(
  "a runner that cannot start is reported WDA_FAILED until one starts",
  { timeout },
  async (t) => {
    const home = bridge(t);
    const fake = await fakeWdaRunner();
    const { wda } = setup(home, fake);
    await wda.ensure();
    wda.runnerFailed();
    assert.deepEqual(wda.capability(), {
      version: fake.manifest.wda.version,
      state: "failed",
      problem: "WDA_FAILED",
    });
    // The runner is still there to try again.
    assert.ok((await wda.ensure()).app);
    wda.runnerStarted();
    assert.equal(wda.capability().state, "ready");
    assert.equal(wda.capability().problem, null);
  },
);

test("the simulator architecture is arm64 on Apple silicon, also under Rosetta", async () => {
  const answer =
    (stdout, code = 0) =>
    async () => ({ code, stdout, stderr: "" });
  assert.equal(await simulatorArch({ run: answer("1\n") }), "arm64");
  assert.equal(await simulatorArch({ run: answer("0\n") }), "x86_64");
  // An Intel Mac has no such key.
  assert.equal(await simulatorArch({ run: answer("", 1) }), "x86_64");
});

test("the bridge's stop ends a download that hangs", { timeout }, async (t) => {
  const home = bridge(t);
  const fake = await fakeWdaRunner();
  const stop = new AbortController();
  const wda = wdaSetup({
    home,
    manifest: fake.manifest,
    arch: "arm64",
    signal: stop.signal,
    // An answer that never comes, until the signal ends it.
    fetch: (url, { signal }) =>
      new Promise((resolve, reject) =>
        signal.addEventListener("abort", () => reject(signal.reason)),
      ),
  });
  const ensured = wda.ensure();
  setTimeout(() => stop.abort(), 50);
  assert.deepEqual(await ensured, { problem: "WDA_DOWNLOAD_FAILED" });
  assert.deepEqual(fs.readdirSync(wdaFolder(home)), []);
});
