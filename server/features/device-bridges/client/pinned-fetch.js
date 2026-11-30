import { createHash } from "node:crypto";
import fs from "node:fs";

/*
 * Downloads of pinned archives on a device bridge computer: Google's platform-tools
 * (adb-tools.js) and WebDriverAgent's simulator runner (ios/wda-setup.js). Every
 * address, a redirect's target included, must be https on one of the pin's hosts;
 * the body is written to a new file, at most the pinned size, and then must have
 * the pinned size and SHA-256. Anything else rejects with `{ code }`, the caller's
 * failure code, and the caller removes the file.
 */
const DOWNLOAD_TIMEOUT_MS = 10 * 60_000;
const MAX_REDIRECTS = 5;

export const sha256File = async (file) => {
  const hash = createHash("sha256");
  for await (const chunk of fs.createReadStream(file)) hash.update(chunk);
  return hash.digest("hex");
};

/**
 * Fetches `archive` (`{ url, size, sha256 }`) to `file` through `fetchImpl`, only
 * from `hosts`; `stop` (an AbortSignal) ends it early.
 */
export async function downloadPinned(
  fetchImpl,
  archive,
  hosts,
  file,
  { stop, code, timeoutMs = DOWNLOAD_TIMEOUT_MS },
) {
  const failed = (reason) => Object.assign(new Error(reason), { code });
  let target = archive.url;
  let response;
  const timeout = AbortSignal.timeout(timeoutMs);
  const signal = stop ? AbortSignal.any([timeout, stop]) : timeout;
  for (let hop = 0; ; hop++) {
    const url = new URL(target);
    if (url.protocol !== "https:" || !hosts.includes(url.hostname)) throw failed("host");
    response = await fetchImpl(url.href, { redirect: "manual", signal });
    if (![301, 302, 303, 307, 308].includes(response.status)) break;
    await response.body?.cancel();
    const location = response.headers.get("location");
    if (hop >= MAX_REDIRECTS || !location) throw failed("redirect");
    target = new URL(location, url).href;
  }
  if (response.status !== 200 || !response.body) throw failed("status");
  const out = fs.openSync(file, "wx", 0o600);
  let size = 0;
  try {
    for await (const chunk of response.body) {
      size += chunk.length;
      if (size > archive.size) break;
      fs.writeSync(out, chunk);
    }
  } finally {
    fs.closeSync(out);
  }
  if (size !== archive.size || (await sha256File(file)) !== archive.sha256)
    throw failed("checksum");
}
