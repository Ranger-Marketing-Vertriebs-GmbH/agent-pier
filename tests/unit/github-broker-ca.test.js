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
  assert.match(ca.keyUsage?.join(",") ?? "", /1\.3\.6\.1\.5\.5\.7\.3\.1|^$/);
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
  assert.ok(ca.serialNumber && !/^[89a-f]/i.test(ca.serialNumber));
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
    assert.equal(leaf.serialNumber.length, 32);
    assert.ok(Number.parseInt(leaf.serialNumber[0], 16) < 8, "serial is positive");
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

test("no key material leaks into errors", (t) => {
  const dir = tempDir(t);
  loadBrokerCa({ dir });
  fs.writeFileSync(path.join(dir, "ca-key.pem"), "garbage", { mode: 0o600 });
  assert.throws(
    () => loadBrokerCa({ dir }).contextFor("github.com"),
    (error) => !/garbage|PRIVATE KEY/.test(String(error.message)),
  );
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
