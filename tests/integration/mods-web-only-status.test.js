import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs/promises";
import path from "node:path";
import { approveShown, running, setup } from "../helpers/mods.js";

const timeout = 60000;
const FIXTURE = new URL("../fixtures/mods/web-part-replace/", import.meta.url).pathname;

// A mod without `server` runs no process, so its state is not "stopped" once it is
// enabled: it is in the app (`status: "app"`), and `hasServer` says why.
test(
  "a mod without a server part is in the app while enabled, stopped while not",
  { timeout },
  async (t) => {
    const { cwd, mods } = await setup(t);
    await fs.cp(FIXTURE, path.join(cwd, "web-only"), { recursive: true });
    await mods.submit({ sessionId: "s1", path: "web-only" });
    // Not approved yet: nothing runs.
    assert.equal(mods.get("web-part-replace").status, "stopped");
    await approveShown(mods, "web-part-replace");
    const off = mods.get("web-part-replace");
    assert.equal(off.hasServer, false);
    assert.equal(off.status, "stopped");
    await mods.setEnabled("web-part-replace", true);
    const on = mods.get("web-part-replace");
    assert.equal(on.hasServer, false);
    assert.equal(on.status, "app");
    assert.equal(mods.list()[0].status, "app");
    await mods.setEnabled("web-part-replace", false);
    assert.equal(mods.get("web-part-replace").status, "stopped");
  },
);

test("a mod with a server keeps the process state", { timeout }, async (t) => {
  const { cwd, mods } = await setup(t);
  const echo = new URL("../fixtures/mods/echo/", import.meta.url).pathname;
  await fs.cp(echo, path.join(cwd, "echo"), { recursive: true });
  await fs.copyFile(
    new URL("../../server/features/mods/client/agentpier-mod.mjs", import.meta.url)
      .pathname,
    path.join(cwd, "echo", "agentpier-mod.mjs"),
  );
  await mods.submit({ sessionId: "s1", path: "echo" });
  await approveShown(mods, "echo");
  assert.equal(mods.get("echo").hasServer, true);
  assert.equal(mods.get("echo").status, "stopped");
  await mods.setEnabled("echo", true);
  await running(mods, "echo");
  assert.equal(mods.get("echo").status, "running");
});
