// iOS Simulators on a device bridge Mac (stage 2): the pinned WebDriverAgent (WDA,
// Appium, BSD-3) that reads a simulator's screen and acts on it. The bridge client
// bundles this file (as it does android-manifest.js), so a new pin reaches bridges
// by self-update.
//
// The bridge does not build WDA. It downloads Appium's prebuilt simulator runner of
// the release, `WebDriverAgentRunner-Build-Sim-<arch>.zip`: one
// `WebDriverAgentRunner-Runner.app` that `simctl install` puts on a simulator and
// `simctl launch` starts (client/ios/wda-runner.js). Size, SHA-256, entry count
// and expanded size below were read on 2026-11-30 from the v16.15.3 release assets;
// the SHA-256 agrees with the digest GitHub lists for each asset
// (`gh release view v16.15.3 -R appium/WebDriverAgent --json assets`). Neither
// archive holds a link, which the bridge's unpacker refuses. A new pin means
// changing the version, both URLs and these values, and checking the runner on the
// current Xcode (tests/integration/ios-simulator-contract.test.js).
//
// Downloads go to github.com, which redirects to its release asset host; every
// address on the way must be on `hosts`. Verified on Xcode 26.6 (17F113) with the
// iOS 26.5 runtime; the runner itself was built with Xcode 16.4 for iOS 18.4 and up.
const release = "https://github.com/appium/WebDriverAgent/releases/download/v16.15.3/";

export const iosManifest = Object.freeze({
  wda: Object.freeze({
    version: "16.15.3",
    hosts: Object.freeze([
      "github.com",
      "release-assets.githubusercontent.com",
      "objects.githubusercontent.com",
    ]),
    // The app inside each archive (its single top folder) and its bundle id.
    app: "WebDriverAgentRunner-Runner.app",
    bundleId: "com.facebook.WebDriverAgentRunner.xctrunner",
    runners: Object.freeze({
      arm64: Object.freeze({
        url: `${release}WebDriverAgentRunner-Build-Sim-arm64.zip`,
        sha256: "02f22b68338bd9c63b30626bb0c639f9e7d6fb260d3b9e30e72c3eb2dd710e1e",
        size: 5664101,
        files: 62,
        expandedBytes: 18496164,
      }),
      x86_64: Object.freeze({
        url: `${release}WebDriverAgentRunner-Build-Sim-x86_64.zip`,
        sha256: "3afe526c18fdd3100228af60d8149edfcbb41feb1fd8f8a7e81738aabe54a50c",
        size: 5664794,
        files: 62,
        expandedBytes: 18320972,
      }),
    }),
  }),
  // Real iPhones (stage 3): the source of the same release, which a bridge Mac
  // builds once per (version, Xcode build, Apple team) and signs with the owner's
  // team (client/ios/wda-device-build.js); a prebuilt runner cannot be signed for
  // a phone without that build. GitHub's tag archive, read on 2026-11-30: size,
  // SHA-256, entries (folders included) and expanded bytes; it has one top folder
  // and no link. github.com redirects it to codeload.github.com. A new pin changes
  // these values with the simulator runners above.
  wdaSource: Object.freeze({
    version: "16.15.3",
    url: "https://github.com/appium/WebDriverAgent/archive/refs/tags/v16.15.3.zip",
    sha256: "df5683539fe4f051756408fb2468c8e960ede5e55eb01dd4be1e86961e48afab",
    size: 936461,
    files: 649,
    expandedBytes: 2797093,
    top: "WebDriverAgent-16.15.3",
    hosts: Object.freeze(["github.com", "codeload.github.com"]),
  }),
  // What WDA's MJPEG server is set to for the live view (`/appium/settings`):
  // frames per second, JPEG quality and the percentage of the screen's size.
  mjpeg: Object.freeze({ framerate: 30, quality: 50, scaling: 50 }),
});
