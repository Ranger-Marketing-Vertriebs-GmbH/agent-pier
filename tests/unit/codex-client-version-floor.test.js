import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import {
  assertCodexClientVersionFloor,
  codexClientVersionFloor,
  compareVersions,
} from "../helpers/codex-client-version-floor.js";
import { runtimeBundlePatches } from "../../server/features/assistants/runtimes/openclaw/runtime-bundle-patches.js";
import { runtimeManifest } from "../../server/features/assistants/runtimes/openclaw/runtime-manifest.js";

const constant = (version) => `const OPENAI_CODEX_CLIENT_VERSION = "${version}";\n`;

// A package whose dist holds `files` ({ relative path: text }).
function packageDir(t, files) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "codex-client-version-"));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  for (const [name, text] of Object.entries(files)) {
    fs.mkdirSync(path.dirname(path.join(dir, name)), { recursive: true });
    fs.writeFileSync(path.join(dir, name), text);
  }
  return dir;
}

test("versions compare numerically", () => {
  assert.equal(compareVersions("0.169.0", "0.169.0"), 0);
  assert.equal(compareVersions("0.164.0", "0.169.0"), -1);
  assert.equal(compareVersions("0.170.0", "0.169.0"), 1);
  assert.equal(compareVersions("1.0.0", "0.999.9"), 1);
  assert.equal(compareVersions("0.169.10", "0.169.9"), 1);
});

test("a package at or above the floor passes", (t) => {
  const dir = packageDir(t, {
    "dist/base-url-X.mjs": constant(codexClientVersionFloor),
    "dist/extensions/openai/.setup/policy.mjs": constant("0.170.1"),
  });
  assert.equal(assertCodexClientVersionFloor(dir).length, 2);
});

test("an older constant or a literal client_version query fails", (t) => {
  const old = packageDir(t, {
    "dist/base-url-X.mjs": constant("0.169.0"),
    "dist/extensions/openai/.setup/policy.mjs": constant("0.164.0"),
  });
  assert.throws(
    () => assertCodexClientVersionFloor(old),
    /policy\.mjs \(0\.164\.0\).*codex-catalog-client-version/,
  );
  const literal = packageDir(t, {
    "dist/base-url-X.mjs": constant("0.169.0"),
    "dist/models.js": "fetch(`${base}/models?client_version=0.160.0`);\n",
  });
  assert.throws(() => assertCodexClientVersionFloor(literal), /models\.js \(0\.160\.0\)/);
});

test("a package without the constant fails instead of passing silently", (t) => {
  const dir = packageDir(t, { "dist/other.mjs": "export const x = 1;\n" });
  assert.throws(
    () => assertCodexClientVersionFloor(dir),
    /No OPENAI_CODEX_CLIENT_VERSION/,
  );
});

// OpenClaw 2026.11.13 (minified): the models endpoint asks with the OpenAI
// attribution version, which is OpenClaw's calendar version or 99.0.0.
const endpoint =
  "const t=e({provider:`openai`,baseUrl:`https://chatgpt.com/backend-api/codex`})" +
  ".attributionHeaders?.version??`99.0.0`;" +
  "return`${OPENAI_CODEX_RESPONSES_BASE_URL}/models?client_version=${encodeURIComponent(t)}`\n";
const policy =
  "case`openai`:case`xai`:{const e=/^(\\d{4})\\.\\d+\\.\\d+/u.exec(r);" +
  "const t=e&&Number(e[1])>=2026?e[0]:`99.0.0`;return{...a,version:t}}\n";

test("an attribution version from the OpenClaw calendar version passes", (t) => {
  const dir = packageDir(t, {
    "dist/base-url-Bj7R0VNs.mjs": endpoint,
    "dist/provider-attribution-JD1bPk3I.mjs": `const attributionHeaders=1;${policy}`,
  });
  assert.deepEqual(
    assertCodexClientVersionFloor(dir).map((item) => item.version),
    ["99.0.0", "2026.0.0", "99.0.0"],
  );
  // Without the attribution's own version rule the source of the version is unknown.
  const alone = packageDir(t, { "dist/base-url-Bj7R0VNs.mjs": endpoint });
  assert.throws(() => assertCodexClientVersionFloor(alone), /No OpenAI attribution/);
});

test("the pinned version reaches the floor without a Codex client patch", () => {
  // OpenClaw 2026.11.13 asks with its own calendar version (dist/base-url-*.mjs and
  // the openai plugin's setup bundle), so none of its patches touches it.
  const patches = runtimeBundlePatches[runtimeManifest.version] || [];
  assert.ok(!patches.some((patch) => patch.before.includes("CODEX_CLIENT_VERSION")));
  assert.ok(!patches.some((patch) => patch.id.startsWith("codex-catalog")));
});
