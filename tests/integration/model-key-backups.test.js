// A provider connection whose key lives in the key vault travels in a snapshot as its
// marker, and restore puts the marker back as it was.
import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { ProviderConnections } from "../../server/features/providers/provider-connections.js";
import { Backup } from "../../server/features/operations/backup.js";
import { Restore } from "../../server/features/operations/restore.js";

test("a snapshot with credentials carries the connection marker and restore puts it back", async (t) => {
  const temporary = await fs.realpath(
    await fs.mkdtemp(path.join(os.tmpdir(), "agentpier-model-key-backup-")),
  );
  t.after(() => fs.rm(temporary, { recursive: true, force: true }));
  const dataDir = path.join(temporary, "data"),
    target = path.join(temporary, "restored");
  const ref = "6f1c2d3e-4a5b-4c6d-8e7f-0123456789ab";
  const connections = new ProviderConnections({ dataDir });
  const connection = connections.create(
    { name: "Vaulted", providerId: "openrouter", apiKey: "sk-or-fixture-key-1" },
    { vaultRefs: { main: ref } },
  );
  assert.deepEqual(connections.secret(connection.id), { vaultRefs: { main: ref } });
  const passphrase = "model key backup fixture phrase";
  const backup = await new Backup({ dataDir }).create({
    withCredentials: true,
    passphrase,
  });
  await new Restore({ dataDir }).apply({
    archive: backup.file,
    targetDataDir: target,
    passphrase,
  });
  const restoredFile = path.join(
    target,
    "provider-connection-secrets",
    `${connection.id}.json`,
  );
  assert.deepEqual(JSON.parse(await fs.readFile(restoredFile, "utf8")), {
    vaultRefs: { main: ref },
  });
  const restored = new ProviderConnections({ dataDir: target });
  assert.equal(restored.get(connection.id).hasSecret, true);
});
