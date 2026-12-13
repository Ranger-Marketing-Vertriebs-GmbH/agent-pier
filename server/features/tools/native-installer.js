import { serverMessages } from "../../lib/i18n/de.js";
import fs from "node:fs/promises";
import path from "node:path";
import { problem } from "../../lib/storage.js";
import { cliDefinition, codingCliIds } from "../clis/catalog.js";

export const nativeInstallers = {
  ...Object.fromEntries(
    codingCliIds().map((id) => {
      const { url, shell, args, directory } = cliDefinition(id).nativeInstaller;
      return [id, { url, shell, args: [...args], directory }];
    }),
  ),
  // The official script resolves the latest GitHub release for the platform,
  // verifies its SHA-256 against the release's own SHA256SUMS.txt, and installs
  // the single `nono` binary. Left to itself it prefers `/usr/local/bin` and
  // falls back to `sudo`, which an unattended install must never reach, so the
  // destination is pinned to the same server home every other native install
  // uses. `NONO_VERSION` is deliberately unset: the supported version is
  // whatever the official installer calls latest.
  nono: {
    url: "https://nono.sh/install.sh",
    shell: "/bin/sh",
    args: [],
    directory: ".local/bin",
    env: (home) => ({ NONO_INSTALL_DIR: path.join(home, ".local", "bin") }),
  },
};
export function nativeDestination(home, tool) {
  return path.join(home, nativeInstallers[tool].directory);
}
const bootstrapRedirects = {
  codex: "https://releases.openai.com/codex/install.sh",
  claude: "https://downloads.claude.ai/claude-code-releases/bootstrap.sh",
  // OpenCode's v1 installer installs only OpenCode 1 and refuses 2.x; its `dev`
  // branch is OpenCode 2's, which AgentPier does not support, so only v1 is allowed.
  opencode: "https://raw.githubusercontent.com/anomalyco/opencode/refs/heads/v1/install",
};
export async function downloadNativeScript(tool, fetchImpl, signal) {
  const allowed = new Set([nativeInstallers[tool].url, bootstrapRedirects[tool]]);
  let url = nativeInstallers[tool].url;
  let response;
  for (let redirects = 0; redirects < 5; redirects++) {
    response = await fetchImpl(url, { signal, redirect: "manual" });
    if (![301, 302, 303, 307, 308].includes(response.status)) break;
    const next = new URL(response.headers.get("location"), url).href;
    await response.body?.cancel();
    if (!allowed.has(next)) {
      // The message cannot name the address; the log does, to tell a moved installer
      // from a refused branch.
      console.warn(
        `Native installer of ${tool}: refused redirect to ${next.slice(0, 300)}`,
      );
      throw problem(serverMessages.tools.nativeRedirectNotOfficial, 409);
    }
    url = next;
  }
  if (!response.ok)
    throw problem(serverMessages.tools.nativeDownloadFailed(response.status), 409);
  const reader = response.body.getReader();
  const chunks = [];
  let bytes = 0;
  try {
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      bytes += value.byteLength;
      if (bytes > 2 * 1024 * 1024)
        throw problem(serverMessages.tools.nativeDownloadTooLarge, 409);
      chunks.push(value);
    }
  } finally {
    await reader.cancel().catch(() => {});
  }
  const script = Buffer.concat(chunks);
  if (!script.length || !script.subarray(0, 100).toString().startsWith("#!"))
    throw problem(serverMessages.tools.nativeScriptInvalid, 409);
  return script;
}
export async function installNative({
  tool,
  home,
  work,
  env,
  signal,
  timeout,
  fetchImpl,
  run,
}) {
  const spec = nativeInstallers[tool];
  const combined = AbortSignal.any([signal, AbortSignal.timeout(timeout)]);
  const script = await downloadNativeScript(tool, fetchImpl, combined);
  const file = path.join(work, "native-install.sh");
  await fs.writeFile(file, script, { mode: 0o600, flag: "wx" });
  const destination = nativeDestination(home, tool);
  const nativeEnv = {
    ...env,
    HOME: home,
    PATH: `${destination}${path.delimiter}${env.PATH}`,
    ...(spec.env?.(home) || {}),
  };
  // Native updaters must see the same host HOME as later managed account launches.
  delete nativeEnv.DISABLE_AUTOUPDATER;
  delete nativeEnv.OPENCODE_DISABLE_AUTOUPDATE;
  await run(spec.shell, [file, ...spec.args], nativeEnv, work, combined, timeout);
  const binary = path.join(destination, tool);
  const real = await fs.realpath(binary);
  const root = await fs.realpath(home);
  if (!real.startsWith(root + path.sep))
    throw problem(serverMessages.tools.nativeBinaryOutsideHome, 409);
  const output = await run(binary, ["--version"], env, work, signal, 15000);
  if (!/\b\d+\.\d+(?:\.\d+)?\b/.test(output) || output.length > 512)
    throw problem(serverMessages.tools.nativeVersionCheckFailed, 409);
  return output.trim().split("\n")[0];
}
