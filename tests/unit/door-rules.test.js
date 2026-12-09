// What the broker's doors share: the raw-path check, the admission of a holder's
// requests and the log code of a vault failure.
import assert from "node:assert/strict";
import { EventEmitter } from "node:events";
import test from "node:test";
import {
  createAdmission,
  logCode,
  plainRest,
} from "../../server/features/github-broker/door-rules.js";

test("plainRest refuses what a server could read as another path", () => {
  for (const rest of [
    "/a/../b",
    "/a/%2e%2e/b",
    "/a//b",
    "/a;x/b",
    "/a%3bx",
    "/a%2fb",
    "/a%5Cb",
    "/a\\b",
    "/a#b",
    "/./a",
  ])
    assert.equal(plainRest(rest), false, rest);
  for (const rest of ["/v1/messages", "/a.b/c", "/a?x=..;%2f", ""])
    assert.equal(plainRest(rest), true, rest);
});

test("admit counts per holder first, then the door, and frees a place on close", () => {
  const { admit } = createAdmission({ maxPerHolder: 2, maxRequests: 3 });
  const a1 = new EventEmitter();
  const a2 = new EventEmitter();
  assert.equal(admit("a", a1), null);
  assert.equal(admit("a", a2), null);
  // The holder's bound comes first, even with room at the door.
  assert.equal(admit("a", new EventEmitter()), "holder-busy");
  const b1 = new EventEmitter();
  assert.equal(admit("b", b1), null);
  // The door is full: another holder is told so, the full holder still its own bound.
  assert.equal(admit("c", new EventEmitter()), "door-busy");
  assert.equal(admit("a", new EventEmitter()), "holder-busy");
  a1.emit("close");
  assert.equal(admit("c", new EventEmitter()), null);
  assert.equal(admit("b", new EventEmitter()), "door-busy");
  // A second close of the same answer frees nothing more.
  a1.emit("close");
  assert.equal(admit("b", new EventEmitter()), "door-busy");
  b1.emit("close");
  assert.equal(admit("b", new EventEmitter()), null);
  a2.emit("close");
  assert.equal(admit("a", new EventEmitter()), null);
});

test("admit takes no place for an answer that already closed", () => {
  const { admit } = createAdmission({ maxPerHolder: 1, maxRequests: 1 });
  const gone = Object.assign(new EventEmitter(), { destroyed: true });
  assert.equal(admit("a", gone), "gone");
  assert.equal(admit("a", Object.assign(new EventEmitter(), { closed: true })), "gone");
  // A late close of it frees nothing it did not take.
  gone.emit("close");
  const open = new EventEmitter();
  assert.equal(admit("a", open), null);
  assert.equal(admit("b", new EventEmitter()), "door-busy");
  open.emit("close");
  assert.equal(admit("b", new EventEmitter()), null);
});

test("logCode names only the vault's short codes", () => {
  assert.equal(logCode("too-large"), "too-large");
  assert.equal(logCode("x".repeat(40)), "other");
});
