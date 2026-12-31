import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { READ_BYTES, missingTexts } from "../../scripts/cli-canary/scan-texts.mjs";
import { CLIS } from "../../scripts/cli-canary/targets.mjs";
import { terminalTexts } from "../canary/terminal-texts.js";

const root = fileURLToPath(new URL("../..", import.meta.url));
// A parser writes "?" as "\?" inside a regular expression.
const unescaped = (source) => source.replace(/\\([^A-Za-z0-9\n])/g, "$1");

test("every CLI has texts and no other key", () => {
  assert.deepEqual(Object.keys(terminalTexts), CLIS);
});

for (const cli of CLIS)
  test(`${cli}: the listed texts are still in their parsers`, () => {
    const entries = terminalTexts[cli];
    assert.ok(entries.length >= 5);
    assert.equal(new Set(entries.map(({ text }) => text)).size, entries.length);
    for (const { text, parser } of entries) {
      assert.ok(text.length >= 6, text);
      assert.match(parser, /^server\//);
      const source = unescaped(fs.readFileSync(path.join(root, parser), "utf8"));
      assert.ok(source.includes(text), `${parser} no longer holds "${text}"`);
    }
  });

function files(t, ...contents) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "agentpier-canary-texts-"));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  return contents.map((content, index) => {
    const file = path.join(dir, `bin-${index}`);
    fs.writeFileSync(file, content);
    return file;
  });
}
const noise = (size) => Buffer.alloc(size, 0x2e);

test("finds UTF-8 and UTF-16LE texts in any file and reports an absent one", (t) => {
  const found = files(
    t,
    Buffer.concat([noise(9), Buffer.from("Ask anything… now", "utf8")]),
    Buffer.concat([noise(3), Buffer.from("Permission required", "utf16le")]),
  );
  assert.deepEqual(
    missingTexts(found, ["Ask anything…", "Not there", "Permission required"]),
    ["Not there"],
  );
});

test("finds a text across a read boundary", (t) => {
  for (const encoding of ["utf8", "utf16le"]) {
    const needle = Buffer.from("Hooks need review", encoding);
    const found = files(
      t,
      Buffer.concat([noise(READ_BYTES - 5), needle, noise(100)]),
      Buffer.concat([noise(2 * READ_BYTES - needle.length + 1), needle]),
    );
    for (const file of found)
      assert.deepEqual(missingTexts([file], ["Hooks need review"]), [], encoding);
  }
});

test("a text split over two files is missing, and no file finds nothing", (t) => {
  const found = files(t, "Allow ", "once");
  assert.deepEqual(missingTexts(found, ["Allow once"]), ["Allow once"]);
  assert.deepEqual(missingTexts([], ["Allow once"]), ["Allow once"]);
  assert.throws(() => missingTexts([`${found[0]}-gone`], ["Allow once"]), /ENOENT/);
});
