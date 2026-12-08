// vaultEndpointRequest: an endpoint test's request through a vault fetch, with
// endpointRequest's result shape, body cap and tagged reasons.
import assert from "node:assert/strict";
import http from "node:http";
import test from "node:test";
import { endpointRequest } from "../../server/features/providers/endpoint-http.js";
import { vaultEndpointRequest } from "../../server/features/providers/vault-endpoint-request.js";

const ORIGIN = "https://gpu.example.test";
const coded = (code, extra = {}) => Object.assign(new Error(code), { code, ...extra });

// A vault fetch stand-in that records each call and answers with `respond(url, init)`.
function fakeVault(respond = () => Response.json({ ok: true })) {
  const calls = [];
  const fetchImpl = async (url, init) => {
    calls.push({ url, init });
    return respond(url, init);
  };
  const accessFor = (origin) =>
    origin === ORIGIN ? { fetchImpl, header: "x-api-key" } : null;
  return { calls, request: vaultEndpointRequest(accessFor) };
}

test("a request goes through the vault without the key headers", async () => {
  const { calls, request } = fakeVault(() =>
    Response.json({ data: [] }, { status: 201 }),
  );
  const result = await request({
    url: `${ORIGIN}/v1/chat/completions`,
    method: "POST",
    body: { model: "m" },
    headers: {
      Authorization: "Bearer typed",
      "X-Api-Key": "typed",
      "anthropic-version": "1",
    },
  });
  assert.deepEqual(result, { status: 201, json: { data: [] } });
  assert.equal(calls.length, 1);
  const { url, init } = calls[0];
  assert.equal(url, `${ORIGIN}/v1/chat/completions`);
  assert.equal(init.method, "POST");
  assert.equal(init.body, JSON.stringify({ model: "m" }));
  assert.deepEqual(init.headers, {
    Accept: "application/json",
    "Content-Type": "application/json",
    "anthropic-version": "1",
  });
});

test("a body that is no JSON answers json null", async () => {
  const { request } = fakeVault(() => new Response("not json", { status: 500 }));
  assert.deepEqual(await request({ url: `${ORIGIN}/v1/models` }), {
    status: 500,
    json: null,
  });
});

test("a request to an origin without a slot is refused before sending", async () => {
  const { calls, request } = fakeVault();
  for (const url of ["https://other.example.test/v1/models", "ftp://x/y", "not a url"])
    await assert.rejects(request({ url }), { reason: "notAllowed" });
  assert.equal(calls.length, 0);
});

test("answers over 1 MB are cut as endpointRequest cuts them", async (t) => {
  const big = "x".repeat(1024 * 1024 + 1);
  // A declared length and a streamed body without one.
  const declared = fakeVault(
    () => new Response(big, { headers: { "content-length": String(big.length) } }),
  );
  await assert.rejects(declared.request({ url: `${ORIGIN}/v1/models` }), {
    reason: "tooLarge",
  });
  let cancelled = false;
  const streamed = fakeVault(
    () =>
      new Response(
        new ReadableStream({
          pull(controller) {
            controller.enqueue(new TextEncoder().encode("x".repeat(64 * 1024)));
          },
          cancel() {
            cancelled = true;
          },
        }),
      ),
  );
  await assert.rejects(streamed.request({ url: `${ORIGIN}/v1/models` }), {
    reason: "tooLarge",
  });
  assert.equal(cancelled, true);
  // endpointRequest gives the same reason for the same body.
  const server = http.createServer((_req, res) => res.end(big));
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  t.after(() => new Promise((resolve) => server.close(resolve)));
  await assert.rejects(
    endpointRequest({ url: `http://127.0.0.1:${server.address().port}/` }),
    { reason: "tooLarge" },
  );
});

test("vault failures map to endpointRequest's reasons without detail", async () => {
  const cases = [
    [
      coded("SSH_VAULT_UNREACHABLE"),
      { reason: "network", code: "SSH_VAULT_UNREACHABLE" },
    ],
    [coded("VAULT_FORWARD_FAILED", { reason: "timeout" }), { reason: "timeout" }],
    [coded("VAULT_FORWARD_FAILED", { reason: "too-large" }), { reason: "tooLarge" }],
    [coded("VAULT_FORWARD_FAILED", { reason: "tls" }), { reason: "network" }],
    [
      coded("VAULT_FORWARD_FAILED", { reason: "unknown-token" }),
      { reason: "network", code: "MODEL_KEY_NOT_IN_VAULT" },
    ],
    [coded("VAULT_FETCH_ORIGIN"), { reason: "notAllowed" }],
    [new TypeError("fetch failed"), { reason: "network" }],
  ];
  for (const [thrown, expected] of cases) {
    const { request } = fakeVault(() => {
      throw thrown;
    });
    await assert.rejects(request({ url: `${ORIGIN}/v1/models` }), (error) => {
      assert.equal(error.reason, expected.reason);
      assert.equal(error.code, expected.code);
      assert.equal(error.message, expected.reason);
      return true;
    });
  }
});

test("the timeout and a cancellation are told apart", async () => {
  const hang = (_url, init) =>
    new Promise((_resolve, reject) =>
      init.signal.addEventListener("abort", () => reject(init.signal.reason)),
    );
  const { request } = fakeVault(hang);
  await assert.rejects(request({ url: `${ORIGIN}/v1/models`, timeoutMs: 20 }), {
    reason: "timeout",
  });
  const controller = new AbortController();
  const pending = request({ url: `${ORIGIN}/v1/models`, signal: controller.signal });
  controller.abort();
  await assert.rejects(pending, { reason: "aborted" });
  await assert.rejects(
    request({ url: `${ORIGIN}/v1/models`, signal: controller.signal }),
    {
      reason: "aborted",
    },
  );
});
