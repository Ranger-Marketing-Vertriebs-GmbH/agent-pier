import test from "node:test";
import assert from "node:assert/strict";
import {
  MAX_VAULT_HEADERS,
  headerBinding,
  headerFileReason,
  headerOrigin,
} from "../../server/features/mcp-servers/mcp-header-rules.js";

const url = "https://mcp.example.test/mcp";
const h1 = { "X-Alpha": "plain-words" };

test("an https or loopback http server with valid headers may move", () => {
  assert.equal(headerFileReason({ url, headers: { "X-Alpha": "plain-words" } }), null);
  assert.equal(headerFileReason({ url: "http://127.0.0.1:9/mcp", headers: h1 }), null);
  assert.equal(headerFileReason({ url: "http://localhost:9/mcp", headers: h1 }), null);
  const sixteen = Object.fromEntries(
    Array.from({ length: MAX_VAULT_HEADERS }, (_, i) => [`X-H${i}`, `value-${i}`]),
  );
  assert.equal(headerFileReason({ url, headers: sixteen }), null);
});

test("plain http to another host is insecure", () => {
  assert.equal(
    headerFileReason({ url: "http://192.0.2.1/mcp", headers: h1 }),
    "insecure-url",
  );
  assert.equal(headerFileReason({ url: "not a url", headers: h1 }), "insecure-url");
});

test("headers outside the vault's limits stay files", () => {
  const seventeen = Object.fromEntries(
    Array.from({ length: MAX_VAULT_HEADERS + 1 }, (_, i) => [`X-H${i}`, `value-${i}`]),
  );
  assert.equal(headerFileReason({ url, headers: seventeen }), "outside-limits");
  assert.equal(headerFileReason({ url, headers: {} }), "outside-limits");
  for (const bad of [
    { "X-A": "v", "x-a": "w" },
    { Host: "v" },
    { "Proxy-Authorization": "v" },
    { ["x".repeat(65)]: "v" },
    { "X-A": "é" },
    { "X-A": " lead" },
    { "X-A": "x".repeat(16385) },
    { "X-A": "" },
    { "X A": "v" },
  ])
    assert.equal(headerFileReason({ url, headers: bad }), "outside-limits");
});

test("the binding is the origin and the lower-cased name without a prefix", () => {
  assert.equal(headerOrigin("https://a.example.test/mcp?x=1"), "https://a.example.test");
  assert.equal(headerOrigin("http://192.0.2.1/mcp"), null);
  assert.equal(headerOrigin("nope"), null);
  assert.deepEqual(headerBinding("https://a.example.test", "X-Alpha"), {
    kind: "mcp-header",
    origin: "https://a.example.test",
    placement: { in: "header", name: "x-alpha", prefix: "" },
  });
});
