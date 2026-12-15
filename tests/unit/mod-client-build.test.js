import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import {
  buildModClient,
  clientFile,
  exampleClientFile,
  webExampleClientFile,
} from "../../scripts/build-mod-client.mjs";

test("the committed mod client library is built from mod-rpc.js and client-part.js", () => {
  assert.equal(
    fs.readFileSync(clientFile, "utf8"),
    buildModClient(),
    "run node scripts/build-mod-client.mjs and commit the result",
  );
});

test("the reminder example carries the same client library, byte for byte", () => {
  const copy = new URL(
    "../../docs/mods/examples/reminders/agentpier-mod.mjs",
    import.meta.url,
  );
  assert.equal(exampleClientFile.href, copy.href);
  assert.ok(
    fs.readFileSync(copy).equals(fs.readFileSync(clientFile)),
    "run node scripts/build-mod-client.mjs and commit the result",
  );
});

test("the quick-notes example carries the same client library, byte for byte", () => {
  const copy = new URL(
    "../../docs/mods/examples/quick-notes/agentpier-mod.mjs",
    import.meta.url,
  );
  assert.equal(webExampleClientFile.href, copy.href);
  assert.ok(
    fs.readFileSync(copy).equals(fs.readFileSync(clientFile)),
    "run node scripts/build-mod-client.mjs and commit the result",
  );
});

test("the client gives sessions.start 180 s and other host calls 90 s", async () => {
  const { execFileSync } = await import("node:child_process");
  const os = await import("node:os");
  const path = await import("node:path");
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "agentpier-mod-client-"));
  try {
    const out = path.join(dir, "delays.json");
    const script = `
const delays = {};
let current = null;
const setTimeout = globalThis.setTimeout;
globalThis.setTimeout = (fn, ms, ...rest) => {
  if (current) delays[current] = ms;
  return setTimeout(fn, ms, ...rest);
};
const { connect } = await import(${JSON.stringify(clientFile.href)});
const host = connect({});
for (const [name, run] of [
  ["start", () => host.sessions.start({ projectId: "p", text: "t" })],
  ["send", () => host.sessions.send("s", "t")],
  ["get", () => host.storage.get("k")],
]) {
  current = name;
  run().catch(() => {});
}
current = null;
(await import("node:fs")).writeFileSync(${JSON.stringify(out)}, JSON.stringify(delays));
process.exit(0);
`;
    execFileSync(process.execPath, ["--input-type=module", "-e", script], {
      stdio: ["pipe", "ignore", "ignore"],
    });
    assert.deepEqual(JSON.parse(fs.readFileSync(out, "utf8")), {
      start: 180_000,
      send: 90_000,
      get: 90_000,
    });
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});
