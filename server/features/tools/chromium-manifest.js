// The managed agent browser: a pinned Chrome for Testing build (AGENTPIER-121).
// Chrome for Testing publishes its downloads at
// https://googlechromelabs.github.io/chrome-for-testing/known-good-versions-with-downloads.json
// but no checksums, so the SHA-256 and size of each archive are pinned here; they
// were computed from the downloads below on 2027-01-02. Updating the browser means
// raising `version` and replacing every platform's url, sha256 and size
// (docs/assistant-gateway.md "Managed agent browser").
export const chromiumManifest = {
  version: "159.0.8154.112",
  platforms: {
    "mac-arm64": {
      url: "https://storage.googleapis.com/chrome-for-testing-public/159.0.8154.112/mac-arm64/chrome-mac-arm64.zip",
      sha256: "5e17989f49537c43cc79c976d395f59fdae24d3e5c819922fd7ead662d9ad743",
      size: 201509367,
      executable:
        "chrome-mac-arm64/Google Chrome for Testing.app/Contents/MacOS/Google Chrome for Testing",
      app: "chrome-mac-arm64/Google Chrome for Testing.app",
    },
    "mac-x64": {
      url: "https://storage.googleapis.com/chrome-for-testing-public/159.0.8154.112/mac-x64/chrome-mac-x64.zip",
      sha256: "01d22a50096e9d46979845ec0b71ae54c2bc13334a474575ef7c7bd3f6c3a2dd",
      size: 213195981,
      executable:
        "chrome-mac-x64/Google Chrome for Testing.app/Contents/MacOS/Google Chrome for Testing",
      app: "chrome-mac-x64/Google Chrome for Testing.app",
    },
    linux64: {
      url: "https://storage.googleapis.com/chrome-for-testing-public/159.0.8154.112/linux64/chrome-linux64.zip",
      sha256: "6b10f4a9d82f26bff4c2ad4884f3ff955245de7cd8c9ec0745eee485fdd2f4eb",
      size: 209036698,
      executable: "chrome-linux64/chrome",
    },
    "linux-arm64": {
      url: "https://storage.googleapis.com/chrome-for-testing-public/159.0.8154.112/linux-arm64/chrome-linux-arm64.zip",
      sha256: "e843c235a8544e90d5db31d8113d49b3cffc40e57e3701280791a455c2994b5d",
      size: 207265436,
      executable: "chrome-linux-arm64/chrome",
    },
  },
};

/** The manifest platform key for this host, or null when none is published. */
export function chromiumPlatform(platform = process.platform, arch = process.arch) {
  const key = {
    "darwin-arm64": "mac-arm64",
    "darwin-x64": "mac-x64",
    "linux-x64": "linux64",
    "linux-arm64": "linux-arm64",
  }[`${platform}-${arch}`];
  return key || null;
}
