import test, { after } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { values } from "../../server/features/extensions/mcp-config.js";
import { centralFromNative } from "../../server/features/mcp-servers/cli-native.js";
import {
  HEADER_MARKER_PREFIX,
  McpHeaderRows,
  headerMarker,
  isHeaderMarker,
  markerRef,
} from "../../server/features/mcp-servers/mcp-header-markers.js";
import { McpServerStore } from "../../server/features/mcp-servers/mcp-server-store.js";

const dataDirs = [];
after(() => dataDirs.forEach((dir) => fs.rmSync(dir, { recursive: true, force: true })));

const ref = "0b7c1f4e-1111-4a2b-8c3d-000000000001";
const r1 = "0b7c1f4e-1111-4a2b-8c3d-000000000002";
const r2 = "0b7c1f4e-1111-4a2b-8c3d-000000000003";
const firstValue = "plain-words-for-alpha";
const secondValue = "plain-words-for-beta";

function setup() {
  const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), "mcp-markers-"));
  dataDirs.push(dataDir);
  const store = new McpServerStore({ dataDir, pathEnv: "/fake/bin" });
  const rows = new McpHeaderRows({ servers: store });
  const { id } = store.create({
    name: "docs",
    transport: "http",
    url: "https://mcp.example.test/mcp",
    headers: { "X-Alpha": firstValue, "X-Beta": secondValue },
  });
  const folder = path.join(dataDir, "mcp-servers");
  const dbFileBytes = () =>
    Buffer.concat(
      fs
        .readdirSync(folder)
        .filter((name) => name.startsWith("servers.sqlite"))
        .map((name) => fs.readFileSync(path.join(folder, name))),
    );
  return { store, rows, id, dbFileBytes };
}

test("markers round-trip and pass the restore check", () => {
  assert.equal(HEADER_MARKER_PREFIX.codePointAt(0), 0x1f);
  assert.equal(markerRef(headerMarker(ref)), ref);
  assert.equal(isHeaderMarker(headerMarker(ref)), true);
  assert.equal(isHeaderMarker("plain-words"), false);
  assert.equal(markerRef("plain-words"), null);
  assert.equal(markerRef(`${HEADER_MARKER_PREFIX}not-a-ref`), null);
  assert.equal(markerRef(`${headerMarker(ref)}x`), null);
  assert.equal(markerRef(42), null);
  assert.throws(() => headerMarker("not-a-ref"), TypeError);
  // The store's own validation (also the backup restore's) takes a marker.
  assert.doesNotThrow(() => values({ "X-Alpha": headerMarker(ref) }, true));
});

test("the store accepts a marker as a header value", () => {
  const { store, id } = setup();
  const updated = store.update(id, {
    revision: 1,
    headers: { "X-Alpha": headerMarker(ref) },
  });
  assert.deepEqual(updated.headerNames, ["X-Alpha", "X-Beta"]);
  assert.deepEqual(store.secrets(id).headers, { "X-Beta": secondValue });
  store.close();
});

test("commit is all or nothing", () => {
  const { store, rows, id, dbFileBytes } = setup();
  const refs = { "X-Alpha": r1, "X-Beta": r2 };
  assert.deepEqual(rows.plaintextOf(id), {
    "X-Alpha": firstValue,
    "X-Beta": secondValue,
  });
  assert.equal(
    rows.commit(id, refs, { "X-Alpha": firstValue, "X-Beta": "changed" }),
    false,
  );
  assert.equal(rows.commit(id, refs, { "X-Alpha": firstValue }), false);
  assert.equal(
    rows.commit(id, { "X-Alpha": r1 }, { "X-Alpha": firstValue, "X-Beta": secondValue }),
    false,
  );
  assert.equal(
    rows.commit(
      id,
      { "X-Alpha": r1, "X-Beta": "not-a-ref" },
      { "X-Alpha": firstValue, "X-Beta": secondValue },
    ),
    false,
  );
  assert.deepEqual(rows.refsOf(id), {});
  assert.equal(
    rows.commit(id, refs, { "X-Alpha": firstValue, "X-Beta": secondValue }),
    true,
  );
  // A marker is never taken as the plaintext a commit replaces.
  assert.equal(
    rows.commit(
      id,
      { "X-Alpha": ref, "X-Beta": r2 },
      {
        "X-Alpha": headerMarker(r1),
        "X-Beta": headerMarker(r2),
      },
    ),
    false,
  );
  assert.deepEqual(rows.refsOf(id), refs);
  assert.deepEqual(rows.refsOf(id), refs);
  assert.deepEqual(rows.plaintextOf(id), {});
  assert.deepEqual(store.secrets(id).headers, {});
  assert.deepEqual(store.get(id).headerNames, ["X-Alpha", "X-Beta"]);
  // Settled: no copy in pages or WAL.
  const bytes = dbFileBytes();
  assert.ok(!bytes.includes(firstValue));
  assert.ok(!bytes.includes(secondValue));
  assert.deepEqual(rows.markers().sort(), [r1, r2]);
  assert.deepEqual(
    rows.markerGroups().map((group) => group.sort()),
    [[r1, r2]],
  );
  store.close();
});

test("take-in writes one row back", () => {
  const { store, rows, id } = setup();
  rows.commit(
    id,
    { "X-Alpha": r1, "X-Beta": r2 },
    { "X-Alpha": firstValue, "X-Beta": secondValue },
  );
  assert.equal(rows.takeIn(ref, firstValue), false);
  assert.equal(rows.takeIn(r1, "two\nlines"), false);
  assert.equal(rows.takeIn(r1, headerMarker(ref)), false);
  assert.deepEqual(rows.refsOf(id), { "X-Alpha": r1, "X-Beta": r2 });
  assert.equal(rows.takeIn(r1, firstValue), true);
  assert.deepEqual(rows.refsOf(id), { "X-Beta": r2 });
  assert.deepEqual(rows.plaintextOf(id), { "X-Alpha": firstValue });
  assert.deepEqual(store.secrets(id).headers, { "X-Alpha": firstValue });
  assert.equal(rows.takeIn(r1, firstValue), false);
  store.close();
});

test("header servers are the http and sse servers with header rows", () => {
  const { store, rows, id } = setup();
  const sse = store.create({
    name: "events",
    transport: "sse",
    url: "https://sse.example.test/sse",
    headers: { "X-Gamma": "plain-words-for-gamma" },
  });
  store.create({ name: "bare", transport: "http", url: "https://b.example.test/mcp" });
  store.create({
    name: "login",
    transport: "http",
    url: "https://o.example.test/mcp",
    auth: "oauth",
  });
  store.create({
    name: "local",
    transport: "stdio",
    command: "/bin/sh",
    env: { TOKEN_NAME: "plain-words" },
  });
  rows.commit(id, { "X-Alpha": r1, "X-Beta": r2 }, rows.plaintextOf(id));
  const found = rows.headerServers().sort((a, b) => a.url.localeCompare(b.url));
  assert.deepEqual(found, [
    {
      serverId: id,
      url: "https://mcp.example.test/mcp",
      transport: "http",
      auth: "headers",
      refs: { "X-Alpha": r1, "X-Beta": r2 },
      plain: {},
    },
    {
      serverId: sse.id,
      url: "https://sse.example.test/sse",
      transport: "sse",
      auth: "headers",
      refs: {},
      plain: { "X-Gamma": "plain-words-for-gamma" },
    },
  ]);
  assert.deepEqual(rows.markerGroups(), [[r1, r2]]);
  store.close();
});

test("a CLI entry holding a marker is not adoptable", () => {
  const entry = {
    type: "http",
    url: "https://mcp.example.test/mcp",
    headers: { "X-Alpha": headerMarker(ref) },
  };
  assert.equal(centralFromNative("claude", entry).reason, "invalid");
  assert.equal(
    centralFromNative("claude", { ...entry, headers: { "X-Alpha": firstValue } }).ok,
    true,
  );
});
