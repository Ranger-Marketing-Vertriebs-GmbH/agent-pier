import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import test from "node:test";
import {
  MAX_FORWARD_REFS,
  MAX_UNCHECKED_MCP_HEADER_LENGTH,
  MCP_HEADER_KIND,
  VAULT_TOKEN_HEADER,
} from "../../server/features/ssh/vault-token-wire.js";
import { forwarderLimits } from "../../vault/forwarder.mjs";
import { resolveForward } from "../../vault/forwarder-records.mjs";
import {
  forwarderRequest,
  startDestination,
  startForwarder,
} from "../helpers/vault-forwarder-fixture.js";

const firstValue = "plain-words-for-alpha";
const secondValue = "plain-words-for-beta";
const thirdValue = "plain-words-for-gamma";
const header = (name) => ({ in: "header", name, prefix: "" });
const vaultError = (res) => res.headers["agentpier-vault-error"];
const delay = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

async function until(check, message, timeout = 5000) {
  const deadline = Date.now() + timeout;
  while (!check()) {
    if (Date.now() > deadline) throw new Error(`Timed out waiting for ${message}`);
    await delay(10);
  }
}

function putRecord(f, { kind = MCP_HEADER_KIND, origin, name, value, placement }) {
  const ref = randomUUID();
  f.tokens.put({
    ref,
    kind,
    origin,
    placement: placement ?? header(name),
    secret: value,
  });
  return ref;
}

const send = (f, value, extra = {}) =>
  forwarderRequest(f.socket, {
    path: "/mcp",
    headers: { [VAULT_TOKEN_HEADER]: f.control(value), ...extra },
  });

test("mcp-header has the bounds of a long-lived MCP stream", () => {
  assert.equal(forwarderLimits.maxConnections, 864);
  assert.deepEqual(
    { ...forwarderLimits.kinds[MCP_HEADER_KIND] },
    {
      maxRequests: 128,
      headersMs: 600_000,
      idleMs: 900_000,
      requestMs: 21_600_000,
      maxBodyBytes: 67_108_864,
    },
  );
  assert.equal(MAX_FORWARD_REFS, 16);
  assert.equal(MAX_UNCHECKED_MCP_HEADER_LENGTH, 16);
});

test("a forward with three mcp-header refs sets every header", async (t) => {
  const f = await startForwarder(t);
  const d = await startDestination(t);
  const origin = d.origin;
  const a = putRecord(f, { origin, name: "x-alpha", value: firstValue });
  const b = putRecord(f, { origin, name: "x-beta", value: secondValue });
  const c = putRecord(f, { origin, name: "authorization", value: thirdValue });
  const answer = await forwarderRequest(f.socket, {
    path: "/mcp?x=1",
    headers: {
      [VAULT_TOKEN_HEADER]: f.control(`${a},${b},${c}`),
      "X-Alpha": "client-said",
    },
  });
  assert.equal(answer.status, 200);
  const [seen] = d.requests;
  assert.equal(seen.headers["x-alpha"], firstValue);
  assert.equal(seen.headers["x-beta"], secondValue);
  assert.equal(seen.headers.authorization, thirdValue);
  assert.equal(seen.url, "/mcp?x=1");
  const names = seen.rawHeaders.filter((_, i) => i % 2 === 0).map((n) => n.toLowerCase());
  assert.equal(names.filter((n) => n === "x-alpha").length, 1);
  assert.equal(names.includes(VAULT_TOKEN_HEADER.toLowerCase()), false);
});

test("a single mcp-header ref and sixteen refs pass", async (t) => {
  const f = await startForwarder(t);
  const d = await startDestination(t);
  const one = putRecord(f, { origin: d.origin, name: "x-alpha", value: firstValue });
  assert.equal((await send(f, one)).status, 200);
  assert.equal(d.requests[0].headers["x-alpha"], firstValue);
  const refs = Array.from({ length: 16 }, (_, i) =>
    putRecord(f, { origin: d.origin, name: `x-part-${i}`, value: `${firstValue}-${i}` }),
  );
  assert.equal((await send(f, refs.join(","))).status, 200);
  for (let i = 0; i < 16; i += 1)
    assert.equal(d.requests[1].headers[`x-part-${i}`], `${firstValue}-${i}`);
});

test("multi-ref refusals", async (t) => {
  const f = await startForwarder(t);
  const d = await startDestination(t);
  const other = await startDestination(t);
  const origin = d.origin;
  const a = putRecord(f, { origin, name: "x-alpha", value: firstValue });
  const b = putRecord(f, { origin, name: "x-beta", value: secondValue });
  const put16 = (_, i) => putRecord(f, { origin, name: `x-n-${i}`, value: firstValue });
  const unknownRef = randomUUID();
  const braveRef = putRecord(f, {
    kind: "brave",
    origin,
    name: "x-b",
    value: firstValue,
  });
  const braveRef2 = putRecord(f, {
    kind: "brave",
    origin,
    name: "x-c",
    value: firstValue,
  });
  const otherOriginRef = putRecord(f, {
    origin: other.origin,
    name: "x-gamma",
    value: thirdValue,
  });
  const sameNameRef = putRecord(f, { origin, name: "x-alpha", value: thirdValue });
  for (const [value, status, code] of [
    [Array.from({ length: 17 }, put16).join(","), 400, "bad-request"],
    [`${a},,${b}`, 400, "bad-request"],
    [`${a},`, 400, "bad-request"],
    [`${a}, ${b}`, 400, "bad-request"],
    [`${a},${a}`, 400, "bad-request"],
    [`${a},not-a-ref`, 400, "bad-request"],
    [`${a},${unknownRef}`, 404, "unknown-token"],
    [`${a},${braveRef}`, 400, "bad-request"],
    [`${a},${otherOriginRef}`, 400, "bad-request"],
    [`${a},${sameNameRef}`, 400, "bad-request"],
    [`${braveRef},${braveRef2}`, 400, "bad-request"],
  ]) {
    const r = await send(f, value);
    assert.equal(r.status, status, value);
    assert.equal(vaultError(r), code, value);
  }
  assert.equal(d.requests.length, 0);
  assert.equal(other.requests.length, 0);
  // The log names the first ref only.
  const lines = f.logLines.join("\n");
  assert.ok(lines.includes(`(token ${a})`));
  assert.equal(lines.includes(b), false);
  assert.equal(lines.includes(unknownRef), false);
});

test("short mcp-header values are not checked for reflection", async (t) => {
  const f = await startForwarder(t);
  const d = await startDestination(t, (_req, res) => {
    res.setHeader("content-type", "application/json");
    res.end("{}");
  });
  const format = putRecord(f, {
    origin: d.origin,
    name: "x-format",
    value: "application/json",
  });
  const alpha = putRecord(f, { origin: d.origin, name: "x-alpha", value: firstValue });
  const answer = await send(f, `${format},${alpha}`);
  assert.equal(answer.status, 200);
  assert.equal(answer.headers["content-type"], "application/json");
});

test("a reflected mcp-header value of 17 characters or more is withheld", async (t) => {
  const f = await startForwarder(t);
  const echoed = "seventeen-letters";
  assert.equal(echoed.length, 17);
  const d = await startDestination(t, (req, res) => {
    res.setHeader("x-echo", req.headers[req.url === "/beta" ? "x-beta" : "x-long"]);
    res.end("{}");
  });
  const a = putRecord(f, { origin: d.origin, name: "x-alpha", value: firstValue });
  const b = putRecord(f, { origin: d.origin, name: "x-beta", value: secondValue });
  const long = putRecord(f, { origin: d.origin, name: "x-long", value: echoed });
  for (const [target, value] of [
    ["/beta", `${a},${b}`],
    ["/long", long],
  ]) {
    const answer = await forwarderRequest(f.socket, {
      path: target,
      headers: { [VAULT_TOKEN_HEADER]: f.control(value) },
    });
    assert.equal(answer.status, 502);
    assert.equal(vaultError(answer), "reflected");
  }
});

test("mcp-header has its own budget of 128", async (t) => {
  const f = await startForwarder(t, {
    limits: {
      ...forwarderLimits,
      maxRequests: 1,
      kinds: { ...forwarderLimits.kinds, [MCP_HEADER_KIND]: { maxRequests: 1 } },
    },
  });
  const held = [];
  const d = await startDestination(t, (req, res) => {
    if (req.url === "/hold") held.push(res);
    else res.end("ok");
  });
  const plane = putRecord(f, {
    kind: "plane",
    origin: d.origin,
    name: "x-plane",
    value: firstValue,
  });
  const a = putRecord(f, { origin: d.origin, name: "x-alpha", value: firstValue });
  const b = putRecord(f, { origin: d.origin, name: "x-beta", value: secondValue });
  const at = (value, target) =>
    forwarderRequest(f.socket, {
      path: target,
      headers: { [VAULT_TOKEN_HEADER]: f.control(value) },
    });
  const open = [at(plane, "/hold")];
  await until(() => held.length === 1, "a held plane request");
  assert.equal(vaultError(await at(plane, "/x")), "busy");
  assert.equal((await at(`${a},${b}`, "/x")).status, 200);
  open.push(at(`${a},${b}`, "/hold"));
  await until(() => held.length === 2, "a held mcp-header request");
  const busy = await at(a, "/x");
  assert.equal(busy.status, 503);
  assert.equal(vaultError(busy), "busy");
  for (const res of held) res.end("done");
  for (const pending of open) assert.equal((await pending).status, 200);
});

test("resolveForward reads one or several refs into one record", () => {
  const origin = "https://mcp.example.test";
  const records = new Map();
  const add = (kind, name, secret, placement = header(name)) => {
    const ref = randomUUID();
    records.set(ref, { ref, kind, origin, placement, secret });
    return ref;
  };
  const tokens = { get: (ref) => records.get(ref) ?? null };
  const a = add(MCP_HEADER_KIND, "x-alpha", firstValue);
  const b = add(MCP_HEADER_KIND, "x-beta", secondValue);
  const path = add("agent-telegram", "", firstValue, { in: "path", prefix: "bot" });
  assert.deepEqual(resolveForward(tokens, `${a},${b}`), {
    record: {
      kind: MCP_HEADER_KIND,
      origin,
      parts: [
        { placement: header("x-alpha"), secret: firstValue },
        { placement: header("x-beta"), secret: secondValue },
      ],
    },
  });
  assert.deepEqual(resolveForward(tokens, path), {
    record: {
      kind: "agent-telegram",
      origin,
      parts: [{ placement: { in: "path", prefix: "bot" }, secret: firstValue }],
    },
  });
  assert.deepEqual(resolveForward(tokens, randomUUID()), { code: "unknown-token" });
  assert.deepEqual(resolveForward(tokens, "not-a-ref"), { code: "unknown-token" });
  assert.deepEqual(resolveForward(tokens, `${a},${path}`), { code: "bad-request" });
});
