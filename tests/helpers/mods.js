import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { applicationFixture } from "./application.js";

const FIXTURES = new URL("../fixtures/mods/", import.meta.url).pathname;
export const TOOL = {
  name: "say",
  description: "Says something",
  inputSchema: { type: "object" },
};

export async function temp(t, prefix) {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), prefix));
  t.after(() => fs.rm(dir, { recursive: true, force: true }));
  return dir;
}

/** Copies a fixture mod into `<cwd>/<name>`, with a tool, and marks its answers. */
export async function writeDraft(
  cwd,
  fixture,
  { name = fixture, version = "A", manifest = {} } = {},
) {
  const dir = path.join(cwd, name);
  await fs.cp(path.join(FIXTURES, fixture), dir, { recursive: true });
  const file = path.join(dir, "mod.json");
  const current = JSON.parse(await fs.readFile(file, "utf8"));
  await fs.writeFile(
    file,
    JSON.stringify({ ...current, permissions: ["tools"], tools: [TOOL], ...manifest }),
  );
  const server = path.join(dir, "server.js");
  const code = await fs.readFile(server, "utf8");
  await fs.writeFile(
    server,
    code.replace("result: { echo", `result: { v: "${version}", echo`),
  );
  return name;
}

// Approves what the owner's page shows: the pending revision at the time of reading.
export const approveShown = (mods, id) =>
  mods.approve(id, { revision: mods.get(id).pending.revision });

export const until = async (check, ms = 10000) => {
  const end = Date.now() + ms;
  for (;;) {
    const value = await check();
    if (value) return value;
    if (Date.now() > end) throw new Error("condition not reached");
    await new Promise((resolve) => setTimeout(resolve, 25));
  }
};
export const running = (mods, id) => until(() => mods.get(id).status === "running");

/** The service of a fixture application, with one fake owner session at `cwd`. */
export async function setup(t, overrides) {
  const f = await applicationFixture(t, overrides);
  const cwd = await temp(t, "agentpier-mods-cwd-");
  const sessions = f.application.sessions;
  sessions.get = async (id) =>
    id === "s1" ? { id: "s1", tool: "claude", cwd, status: "running" } : null;
  const { mods } = f.application;
  return { f, cwd, mods };
}
