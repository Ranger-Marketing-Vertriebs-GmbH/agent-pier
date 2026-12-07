import test from "node:test";
import assert from "node:assert/strict";
import * as de from "../../web/lib/i18n/de/repositories.js";
import * as en from "../../web/lib/i18n/en/repositories.js";

const reasons = [
  "update-needed",
  "no-forwarder",
  "proxy-or-ca",
  "outside-limits",
  "host-tls",
  "host-unreachable",
];

for (const [language, catalog] of [
  ["de", de],
  ["en", en],
]) {
  test(`${language}: every token file reason has its own text`, () => {
    const { file, inVault } = catalog.credentialListCopy.tokenStorage;
    assert.ok(inVault);
    const generic = file("unknown-reason");
    for (const reason of [...reasons, "unknown-reason"]) {
      const text = file(reason);
      assert.equal(typeof text, "string");
      assert.ok(text.length > 0);
      assert.doesNotMatch(text, /undefined/);
    }
    for (const reason of reasons) assert.notEqual(file(reason), generic, reason);
  });
}
