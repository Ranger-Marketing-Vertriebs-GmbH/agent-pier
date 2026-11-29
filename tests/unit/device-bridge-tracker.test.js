import test from "node:test";
import assert from "node:assert/strict";
import { PassThrough } from "node:stream";
import { PhoneTracker } from "../../server/features/device-bridges/client/adb-tracker.js";

// The tracker (client/adb-tracker.js) with a listing socket and adb answers of the
// test's own: identities that fail to read, blank serial numbers, a serial number
// two phones share, and how the transport is told.
const listing = (rows) => {
  const body = rows.map((row) => `${row}\n`).join("");
  return `${Buffer.byteLength(body).toString(16).padStart(4, "0")}${body}`;
};
const props = (serialno) =>
  `[ro.serialno]: [${serialno}]\n[ro.product.model]: [Pixel 7]\n`;
const until = async (check, ms = 10_000) => {
  for (const end = Date.now() + ms; !check();) {
    if (Date.now() > end) throw new Error("timed out");
    await new Promise((resolve) => setTimeout(resolve, 10));
  }
};

function tracker(answer, options = {}) {
  const socket = new PassThrough();
  const asked = [];
  const lists = [];
  const t = new PhoneTracker({
    open: async () => socket,
    exec: async (serial, args) => {
      asked.push(serial);
      return answer(serial, asked.filter((entry) => entry === serial).length, args);
    },
    onChange: (list) => lists.push(list),
    throttleMs: 0,
    identityRetryMs: 5,
    ...options,
  });
  t.start();
  return { t, socket, asked, lists, latest: () => lists.at(-1) ?? [] };
}

test("an identity read that fails is tried again, and after five failures the phone is listed as unidentified", async (t) => {
  const flaky = tracker((serial, count) =>
    count < 3 ? { code: 1, stdout: "" } : { code: 0, stdout: props("PIXEL7") },
  );
  t.after(() => flaky.t.stop());
  await new Promise((resolve) => setImmediate(resolve));
  flaky.socket.write(
    listing(["PIXEL7USB              device usb:1-1 product:x model:Pixel_7"]),
  );
  await until(() => flaky.latest()[0]?.identity === "PIXEL7");
  assert.equal(flaky.asked.length, 3);
  assert.equal(flaky.latest()[0].state, "device");

  const broken = tracker(() => ({ code: 1, stdout: "" }));
  t.after(() => broken.t.stop());
  await new Promise((resolve) => setImmediate(resolve));
  broken.socket.write(listing(["BROKEN01               device usb:1-2"]));
  await until(() => broken.latest()[0]?.state === "unidentified");
  assert.equal(broken.asked.length, 5);
  assert.equal(broken.latest()[0].identity, "serial:BROKEN01");
});

test("a phone with a blank serial number is unidentified at once", async (t) => {
  const blank = tracker(() => ({ code: 0, stdout: props("") }));
  t.after(() => blank.t.stop());
  await new Promise((resolve) => setImmediate(resolve));
  blank.socket.write(listing(["0123456789ABCDEF       device usb:1-1"]));
  await until(() => blank.latest()[0]?.state === "unidentified");
  assert.equal(blank.asked.length, 1);
});

test("two phones of the same transport with one serial number are flagged, not merged", async (t) => {
  const same = tracker(() => ({ code: 0, stdout: props("0123456789ABCDEF") }));
  t.after(() => same.t.stop());
  await new Promise((resolve) => setImmediate(resolve));
  same.socket.write(
    listing([
      "CHEAP0001              device usb:1-1",
      "CHEAP0002              device usb:1-2",
    ]),
  );
  await until(() => same.latest()[0]?.state === "ambiguous");
  assert.equal(same.latest().length, 1);
  assert.equal(same.latest()[0].serials.length, 2);
});

test("the transport is USB only with a usb: field, whatever the serial looks like", async (t) => {
  const kinds = tracker((serial) => ({
    code: 0,
    stdout: props(`ID-${serial.replace(/\W/g, "")}`),
  }));
  t.after(() => kinds.t.stop());
  await new Promise((resolve) => setImmediate(resolve));
  kinds.socket.write(
    listing([
      "RZ8N1234               device usb:1-1",
      "adb-RZ8N-abc._adb-tls-connect._tcp device",
      "R58NOUSB               device product:x",
    ]),
  );
  await until(() => kinds.latest().length === 3);
  const transport = Object.fromEntries(
    kinds.latest().map((phone) => [phone.serials[0].serial, phone.serials[0].transport]),
  );
  assert.deepEqual(transport, {
    RZ8N1234: "usb",
    "adb-RZ8N-abc._adb-tls-connect._tcp": "wifi",
    R58NOUSB: "wifi",
  });
});
