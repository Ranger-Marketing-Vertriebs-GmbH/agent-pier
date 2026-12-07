import assert from "node:assert/strict";
import { X509Certificate } from "node:crypto";
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import tls from "node:tls";
import { loadBrokerCa } from "../../server/features/github-broker/broker-ca.js";

function tempDir(t) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "broker-ca-"));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  return path.join(dir, "broker");
}

// Decodes the DER INTEGER after the version field: the sign bit of its first byte.
function serialIsPositive(certificate) {
  const at = certificate.raw.indexOf(Buffer.from("a003020102" + "02", "hex"));
  assert.ok(at > 0);
  const size = certificate.raw[at + 6];
  assert.ok(size >= 1 && size <= 17);
  return (certificate.raw[at + 7] & 0x80) === 0;
}

async function withServer(ca, run) {
  const server = tls.createServer({
    SNICallback: (name, cb) => {
      try {
        cb(null, ca.contextFor(name));
      } catch (error) {
        cb(error);
      }
    },
  });
  server.on("tlsClientError", () => {});
  server.on("secureConnection", (socket) => socket.end());
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  try {
    return await run(server.address().port);
  } finally {
    await new Promise((resolve) => server.close(resolve));
  }
}

function connect(port, options) {
  return new Promise((resolve, reject) => {
    const socket = tls.connect({ host: "127.0.0.1", port, ...options }, () => {
      const result = {
        authorized: socket.authorized,
        peer: socket.getPeerCertificate(),
        alpn: socket.alpnProtocol,
      };
      socket.destroy();
      resolve(result);
    });
    socket.on("error", reject);
  });
}

test("the CA is made once and reused", (t) => {
  const dir = tempDir(t);
  const first = loadBrokerCa({ dir });
  assert.equal(loadBrokerCa({ dir }).caPem, first.caPem);
  assert.equal(first.caFile, path.join(dir, "ca.pem"));
  assert.equal(fs.readFileSync(first.caFile, "utf8"), first.caPem);
  const ca = new X509Certificate(first.caPem);
  assert.equal(ca.ca, true);
  assert.equal(ca.verify(ca.publicKey), true);
  // basicConstraints critical CA:TRUE pathlen:0; keyUsage critical keyCertSign.
  assert.ok(
    ca.raw.includes(
      Buffer.from("0603551d130101ff04083006 0101ff020100".replace(/ /g, ""), "hex"),
    ),
  );
  assert.ok(
    ca.raw.includes(
      Buffer.from("0603551d0f0101ff04040302 0204".replace(/ /g, ""), "hex"),
    ),
  );
  assert.equal(serialIsPositive(ca), true);
  assert.equal(ca.keyUsage, undefined);
  const years = (new Date(ca.validTo) - new Date(ca.validFrom)) / (365.25 * 864e5);
  assert.ok(years > 9.9 && years < 10.1);
  assert.equal(fs.statSync(path.join(dir, "ca-key.pem")).mode & 0o777, 0o600);
  assert.equal(fs.statSync(path.join(dir, "ca.pem")).mode & 0o777, 0o644);
  assert.equal(fs.statSync(dir).mode & 0o777, 0o700);
});

test("a half-written CA is replaced as a pair", (t) => {
  const dir = tempDir(t);
  const first = loadBrokerCa({ dir });
  fs.rmSync(path.join(dir, "ca.pem"));
  const second = loadBrokerCa({ dir });
  assert.notEqual(second.caPem, first.caPem);
  assert.equal(fs.existsSync(path.join(dir, "ca.pem")), true);
});

test("a leaf verifies against the CA for its host only, in a real handshake", async (t) => {
  const ca = loadBrokerCa({ dir: tempDir(t) });
  await withServer(ca, async (port) => {
    const ok = await connect(port, {
      ca: ca.caPem,
      servername: "github.com",
      ALPNProtocols: ["http/1.1"],
    });
    assert.equal(ok.authorized, true);
    assert.equal(ok.peer.subjectaltname, "DNS:github.com");
    const leaf = new X509Certificate(ok.peer.raw);
    assert.ok(leaf.checkIssued(new X509Certificate(ca.caPem)));
    assert.equal(leaf.ca, false);
    assert.deepEqual(leaf.keyUsage, ["1.3.6.1.5.5.7.3.1"]);
    assert.ok(
      leaf.raw.includes(
        Buffer.from("0603551d0f0101ff0404030207 80".replace(/ /g, ""), "hex"),
      ),
    );
    assert.ok(leaf.raw.includes(Buffer.from("0603551d23", "hex")), "authority key id");
    assert.ok(leaf.raw.includes(Buffer.from("0603551d0e", "hex")), "subject key id");
    assert.equal(serialIsPositive(leaf), true);
    assert.equal(leaf.verify(new X509Certificate(ca.caPem).publicKey), true);

    // The leaf made for github.com must not pass for another host.
    await assert.rejects(
      connect(port, {
        ca: ca.caPem,
        servername: "github.com",
        checkServerIdentity: (_h, c) => tls.checkServerIdentity("api.github.com", c),
      }),
      /Host: api\.github\.com/,
    );
    // A client that does not know the CA rejects the chain.
    await assert.rejects(
      connect(port, { servername: "github.com" }),
      /self-signed|unable to/i,
    );
    // Another host gets its own leaf, still signed by the same CA.
    const api = await connect(port, { ca: ca.caPem, servername: "api.github.com" });
    assert.equal(api.authorized, true);
    assert.equal(api.peer.subjectaltname, "DNS:api.github.com");
  });
});

test("a leaf is cached per host and renewed one day before it ends", (t) => {
  let clock = Date.parse("2026-12-07T10:00:00Z");
  const ca = loadBrokerCa({ dir: tempDir(t), now: () => clock });
  const first = ca.contextFor("github.com");
  assert.equal(ca.contextFor("GitHub.com"), first);
  assert.notEqual(ca.contextFor("api.github.com"), first);
  clock += 5.9 * 864e5;
  assert.equal(ca.contextFor("github.com"), first);
  clock += 0.2 * 864e5;
  assert.notEqual(ca.contextFor("github.com"), first);
});

test("hostnames that cannot be a DNS name are refused", (t) => {
  const ca = loadBrokerCa({ dir: tempDir(t) });
  for (const bad of ["", "*.github.com", "a b", "git\u0000hub.com", "x".repeat(300), 5])
    assert.throws(() => ca.contextFor(bad), /hostname/i);
});

test("key bytes never reach an error or a log line", async (t) => {
  const dir = tempDir(t);
  loadBrokerCa({ dir });
  const marker = "MARKER-KEY-BYTES-9f3a";
  fs.writeFileSync(
    path.join(dir, "ca-key.pem"),
    `-----BEGIN PRIVATE KEY-----\n${marker}\n`,
  );
  const lines = [];
  for (const method of ["log", "info", "warn", "error", "debug"])
    t.mock.method(console, method, (...args) => lines.push(args.join(" ")));
  const repaired = loadBrokerCa({ dir });
  await assertHandshake(repaired);
  assert.equal(lines.join("\n").includes(marker), false);
  assert.equal(
    fs.readFileSync(path.join(dir, "ca-key.pem"), "utf8").includes(marker),
    false,
  );
});

test("a pair that cannot be stored fails with the generic message", (t) => {
  const start = Date.parse("2026-12-07T10:00:00Z");
  let calls = 0;
  // Every read happens 4000 days after the pair was made, so each pair reads back expired.
  const now = () => start + calls++ * 4000 * 864e5;
  assert.throws(() => loadBrokerCa({ dir: tempDir(t), now }), {
    message: "The broker certificate authority could not be stored.",
  });
});

test("an instance follows a pair that another instance wrote", async (t) => {
  const dir = tempDir(t);
  const other = tempDir(t);
  const first = loadBrokerCa({ dir });
  const before = first.caPem;
  first.contextFor("github.com");
  loadBrokerCa({ dir: other });
  fs.copyFileSync(path.join(other, "ca-key.pem"), path.join(dir, "ca-key.pem"));
  const second = loadBrokerCa({ dir });
  assert.notEqual(second.caPem, before);
  assert.equal(first.caPem, before);
  const context = first.contextFor("github.com");
  assert.equal(first.caPem, second.caPem);
  assert.equal(first.contextFor("github.com"), context);
  await assertHandshake(first);
});

test("OpenSSL accepts the chain when it is installed", async (t) => {
  if (spawnSync("openssl", ["version"]).status !== 0) return t.skip("no openssl");
  const dir = tempDir(t);
  const ca = loadBrokerCa({ dir });
  const peer = await withServer(ca, (port) =>
    connect(port, { ca: ca.caPem, servername: "github.com" }),
  );
  const leafFile = path.join(dir, "leaf.pem");
  const body = peer.peer.raw
    .toString("base64")
    .match(/.{1,64}/g)
    .join("\n");
  fs.writeFileSync(
    leafFile,
    `-----BEGIN CERTIFICATE-----\n${body}\n-----END CERTIFICATE-----\n`,
  );
  const verify = (host) =>
    spawnSync("openssl", [
      "verify",
      "-CAfile",
      ca.caFile,
      "-verify_hostname",
      host,
      leafFile,
    ]);
  assert.equal(verify("github.com").status, 0);
  assert.notEqual(verify("api.github.com").status, 0);
});

test("every serial is positive, whatever the random bytes are", (t) => {
  const base = tempDir(t);
  for (let index = 0; index < 600; index++) {
    const ca = loadBrokerCa({ dir: path.join(base, String(index)) });
    assert.equal(serialIsPositive(new X509Certificate(ca.caPem)), true);
  }
});

async function assertHandshake(ca) {
  await withServer(ca, async (port) => {
    const result = await connect(port, { ca: ca.caPem, servername: "github.com" });
    assert.equal(result.authorized, true);
  });
}

test("a certificate that does not belong to the key is replaced", async (t) => {
  const dir = tempDir(t);
  const other = tempDir(t);
  const first = loadBrokerCa({ dir });
  loadBrokerCa({ dir: other });
  fs.copyFileSync(path.join(other, "ca-key.pem"), path.join(dir, "ca-key.pem"));
  const repaired = loadBrokerCa({ dir });
  assert.notEqual(repaired.caPem, first.caPem);
  await assertHandshake(repaired);
  assert.equal(loadBrokerCa({ dir }).caPem, repaired.caPem);
  assert.deepEqual(
    fs.readdirSync(path.dirname(dir)).filter((entry) => entry.startsWith(".broker-ca-")),
    [],
  );
});

test("a corrupt ca.pem is replaced", async (t) => {
  const dir = tempDir(t);
  const first = loadBrokerCa({ dir });
  fs.writeFileSync(path.join(dir, "ca.pem"), "not a certificate");
  const repaired = loadBrokerCa({ dir });
  assert.notEqual(repaired.caPem, first.caPem);
  await assertHandshake(repaired);
});

test("an expired CA is replaced", (t) => {
  const dir = tempDir(t);
  const start = Date.parse("2026-12-07T10:00:00Z");
  const first = loadBrokerCa({ dir, now: () => start });
  assert.equal(loadBrokerCa({ dir, now: () => start + 3000 * 864e5 }).caPem, first.caPem);
  const later = loadBrokerCa({ dir, now: () => start + 3700 * 864e5 });
  assert.notEqual(later.caPem, first.caPem);
});

test("a key with a wider mode is repaired on load", (t) => {
  const dir = tempDir(t);
  loadBrokerCa({ dir });
  fs.chmodSync(path.join(dir, "ca-key.pem"), 0o644);
  loadBrokerCa({ dir });
  assert.equal(fs.statSync(path.join(dir, "ca-key.pem")).mode & 0o777, 0o600);
});
