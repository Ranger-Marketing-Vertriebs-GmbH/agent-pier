import test from "node:test";
import assert from "node:assert/strict";
import { requestedRange } from "../../server/http/byte-ranges.js";

test("one byte range is read from the Range header", () => {
  assert.deepEqual(requestedRange("bytes=2-5", undefined, 10), { start: 2, end: 5 });
  assert.deepEqual(requestedRange("bytes=7-", undefined, 10), { start: 7, end: 9 });
  assert.deepEqual(requestedRange("bytes=-3", undefined, 10), { start: 7, end: 9 });
  assert.deepEqual(requestedRange("bytes=-30", undefined, 10), { start: 0, end: 9 });
  assert.deepEqual(requestedRange("bytes=4-99", undefined, 10), { start: 4, end: 9 });
  assert.equal(requestedRange("bytes=10-", undefined, 10), "unsatisfiable");
  assert.equal(requestedRange("bytes=-0", undefined, 10), "unsatisfiable");
  for (const header of [
    undefined,
    "",
    "bytes=0-1,4-5",
    "items=0-1",
    "bytes=5-2",
    "bytes=-",
  ])
    assert.equal(requestedRange(header, undefined, 10), null, String(header));
  assert.equal(requestedRange("bytes=0-1", '"etag"', 10), null);
});

test("no range of an empty file is satisfiable", () => {
  for (const header of ["bytes=-5", "bytes=-1", "bytes=0-", "bytes=0-0"])
    assert.equal(requestedRange(header, undefined, 0), "unsatisfiable", header);
});
