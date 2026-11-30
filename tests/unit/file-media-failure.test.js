import test from "node:test";
import assert from "node:assert/strict";
import { mediaFailure } from "../../web/features/files/file-media-failure.js";

const answering =
  (status, calls = []) =>
  async (url, options) => {
    calls.push({ url, range: options?.headers?.Range });
    return { ok: status >= 200 && status < 300, status, body: { cancel() {} } };
  };

test("a decode error is a format the browser cannot play", async () => {
  const calls = [];
  assert.equal(
    await mediaFailure({ code: 3 }, "/media", answering(206, calls)),
    "unsupported",
  );
  assert.deepEqual(calls, []);
});

test("an aborted or network failure is a load error, without a probe", async () => {
  const calls = [];
  for (const code of [1, 2, undefined])
    assert.equal(await mediaFailure({ code }, "/media", answering(206, calls)), "load");
  assert.equal(await mediaFailure(null, "/media", answering(206, calls)), "load");
  assert.deepEqual(calls, []);
});

test("an unsupported source is a format only when its bytes can be read", async () => {
  const calls = [];
  assert.equal(
    await mediaFailure({ code: 4 }, "/media", answering(206, calls)),
    "unsupported",
  );
  assert.deepEqual(calls, [{ url: "/media", range: "bytes=0-0" }]);
  for (const status of [403, 409, 500])
    assert.equal(await mediaFailure({ code: 4 }, "/media", answering(status)), "load");
  const offline = async () => {
    throw new TypeError("Failed to fetch");
  };
  assert.equal(await mediaFailure({ code: 4 }, "/media", offline), "load");
});
