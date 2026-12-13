import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import {
  SESSION_TOOLS_CA_VARIABLE,
  cleanEnvironment,
  dropSessionToolsCa,
  withoutSessionToolsCa,
} from "../../server/lib/clean-environment.js";
import { ownNetworkSettings } from "../../server/features/ssh/token-backend-vault.js";
import { proxyEnvironment } from "../../server/lib/proxy-environment.js";
import { uvCertificateFile } from "../../server/features/mcp-packages/uv-certificates.js";
import { adapterEnvironment } from "../../server/features/adapter-runtime/adapter-supervisor.js";

// What the session tools door gives a session it admitted (SessionToolsDoor#admit).
const door = "/data/session-tools-door/cert.pem";
const admitted = {
  PATH: "/bin",
  NODE_EXTRA_CA_CERTS: door,
  CODEX_CA_CERTIFICATE: door,
  [SESSION_TOOLS_CA_VARIABLE]: door,
};

test("the outer door's trust is dropped, an operator's CA stays", () => {
  assert.deepEqual(withoutSessionToolsCa(admitted), { PATH: "/bin" });
  const own = { ...admitted, NODE_EXTRA_CA_CERTS: "/corp/ca.pem" };
  assert.deepEqual(withoutSessionToolsCa(own), {
    PATH: "/bin",
    NODE_EXTRA_CA_CERTS: "/corp/ca.pem",
  });
  // Without the marker nothing is recognised as the door's.
  const plain = { NODE_EXTRA_CA_CERTS: door };
  assert.equal(withoutSessionToolsCa(plain), plain);
  assert.equal(withoutSessionToolsCa(undefined), undefined);
  // The input is not changed.
  assert.equal(admitted.NODE_EXTRA_CA_CERTS, door);
});

test("an AgentPier started in a session drops the door's trust from its own environment", () => {
  const env = { ...admitted, SSL_CERT_FILE: "/corp/roots.pem" };
  dropSessionToolsCa(env);
  assert.deepEqual(env, { PATH: "/bin", SSL_CERT_FILE: "/corp/roots.pem" });
  const untouched = { NODE_EXTRA_CA_CERTS: "/corp/ca.pem" };
  dropSessionToolsCa(untouched);
  assert.deepEqual(untouched, { NODE_EXTRA_CA_CERTS: "/corp/ca.pem" });
});

test("sessions, the vault, proxies, uv and adapters see no CA in the door's certificate", (t) => {
  const clean = cleanEnvironment(admitted);
  for (const name of [
    "NODE_EXTRA_CA_CERTS",
    "CODEX_CA_CERTIFICATE",
    SESSION_TOOLS_CA_VARIABLE,
  ])
    assert.equal(clean[name], undefined, name);
  assert.equal(
    cleanEnvironment({ ...admitted, CODEX_CA_CERTIFICATE: "/corp/codex.pem" })
      .CODEX_CA_CERTIFICATE,
    "/corp/codex.pem",
  );
  assert.equal(ownNetworkSettings(admitted), false);
  assert.equal(
    ownNetworkSettings({ ...admitted, NODE_EXTRA_CA_CERTS: "/corp/ca.pem" }),
    true,
  );
  assert.deepEqual(proxyEnvironment(admitted), {});
  assert.deepEqual(adapterEnvironment(admitted, { PATH: "/bin" }), { PATH: "/bin" });
  // uv would bundle a readable file; the door's is never taken for a CA.
  const work = fs.mkdtempSync(path.join(os.tmpdir(), "agentpier-door-ca-"));
  t.after(() => fs.rmSync(work, { recursive: true, force: true }));
  const file = path.join(work, "cert.pem");
  fs.writeFileSync(file, "-----BEGIN CERTIFICATE-----\nx\n-----END CERTIFICATE-----\n");
  assert.equal(
    uvCertificateFile(work, {
      NODE_EXTRA_CA_CERTS: file,
      [SESSION_TOOLS_CA_VARIABLE]: file,
    }),
    null,
  );
});
