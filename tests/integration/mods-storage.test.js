import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs/promises";
import path from "node:path";
import { approveShown, running, setup, temp, writeDraft } from "../helpers/mods.js";
import { Restore } from "../../server/features/operations/restore.js";
import { ModStore } from "../../server/features/mods/mod-store.js";
import { createModHostApi } from "../../server/features/mods/mod-host-api.js";

// A mod whose tool forwards one host call ({ method, params }) and answers its result.
const FORWARDER = `import readline from "node:readline";
const send = (message) => process.stdout.write(JSON.stringify({ jsonrpc: "2.0", ...message }) + "\\n");
const callers = new Map();
let next = 0;
readline.createInterface({ input: process.stdin }).on("line", (line) => {
  const message = JSON.parse(line);
  if (message.method === "mod.hello") send({ id: message.id, result: { apiVersion: 1 } });
  else if (message.method === "tool.call") {
    const id = "h" + ++next;
    callers.set(id, message.id);
    send({ id, method: message.params.input.method, params: message.params.input.params });
  } else if (callers.has(message.id)) {
    send({ id: callers.get(message.id), result: message.result ?? { error: message.error } });
    callers.delete(message.id);
  }
});
`;

async function storageMod(t) {
  const { f, cwd, mods } = await setup(t);
  await writeDraft(cwd, "echo", { manifest: { permissions: ["tools", "storage"] } });
  await fs.writeFile(path.join(cwd, "echo", "server.js"), FORWARDER);
  await mods.submit({ sessionId: "s1", path: "echo" });
  await approveShown(mods, "echo");
  await mods.setEnabled("echo", true);
  await running(mods, "echo");
  const host = (method, params) =>
    mods.callTool(
      "mod__echo__say",
      { method, params },
      { sessionId: "s1", cli: "claude" },
    );
  const kvFile = path.join(f.dataDir, "mods", "storage", "echo", "kv.json");
  return { f, mods, host, kvFile };
}
const onDisk = async (file) => JSON.parse(await fs.readFile(file, "utf8"));

test("mod storage: written on disk when the call returns; the copy goes on stop", async (t) => {
  const { mods, host, kvFile } = await storageMod(t);
  assert.deepEqual(await host("storage.set", { key: "a", value: 1 }), { ok: true });
  assert.deepEqual(await onDisk(kvFile), { a: 1 });
  // An outside edit is not seen while the mod runs (not supported) ...
  await fs.writeFile(kvFile, JSON.stringify({ a: 2 }));
  assert.deepEqual(await host("storage.get", { key: "a" }), { value: 1 });
  // ... but the copy is dropped when the mod stops.
  await mods.setEnabled("echo", false);
  await mods.setEnabled("echo", true);
  await running(mods, "echo");
  assert.deepEqual(await host("storage.get", { key: "a" }), { value: 2 });
  // Deleting the mod with its data leaves no file behind.
  await host("storage.set", { key: "b", value: 3 });
  await mods.remove("echo", { deleteData: true });
  await assert.rejects(fs.stat(path.dirname(kvFile)), { code: "ENOENT" });
});

test("mod storage: a backup flushes the writes first; a restore serves its own data", async (t) => {
  const { f, mods, host } = await storageMod(t);
  let flushed = 0;
  const flushStorage = mods.flushStorage;
  mods.flushStorage = async () => {
    flushed++;
    return flushStorage();
  };
  await host("storage.set", { key: "a", value: "backed up" });
  const made = await f.application.operations.backup.create({
    includeHistory: false,
    withCredentials: false,
  });
  assert.equal(flushed, 1);
  await host("storage.set", { key: "a", value: "later" });
  const target = path.join(await temp(t, "agentpier-mods-restore-"), "restored");
  await new Restore({ dataDir: f.dataDir }).apply({
    archive: made.file,
    targetDataDir: target,
  });
  const restored = createModHostApi(
    {},
    {
      store: {
        get: () => ({ revision: "r", manifest: { permissions: ["storage"] } }),
        storageDir: (id) => new ModStore({ dataDir: target }).storageDir(id),
      },
    },
  );
  assert.deepEqual(await restored.handle("echo", "storage.get", { key: "a" }), {
    value: "backed up",
  });
  assert.deepEqual(await host("storage.get", { key: "a" }), { value: "later" });
});
