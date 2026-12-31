import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import os from "node:os";
import { AccountStore } from "../../server/features/accounts/account-store.js";
import { ProviderHistory } from "../../server/features/chat/provider-history.js";
import { cliDriver } from "../../server/features/clis/drivers.js";

/**
 * Claude Code relocates a session transcript into the project directory of its
 * new working directory when the CLI enters or leaves a worktree. The AgentPier
 * session keeps its original cwd, so the transcript must be found by session id.
 */
function fixture(t) {
  const root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "claude-moved-")));
  const dataDir = path.join(root, "data"),
    home = path.join(root, "home"),
    cwd = path.join(root, "project");
  fs.mkdirSync(home);
  fs.mkdirSync(cwd);
  const accounts = new AccountStore({ dataDir, home });
  const history = new ProviderHistory({ accounts, home });
  const session = {
    id: "native-session",
    accountId: "local-claude",
    tool: "claude",
    cwd,
    status: "running",
  };
  const projects = path.join(home, ".claude", "projects");
  const slug = (directory) => directory.replace(/[^a-zA-Z0-9]/g, "-");
  const write = (directory, id, rows) => {
    const folder = path.join(projects, slug(directory));
    fs.mkdirSync(folder, { recursive: true });
    fs.writeFileSync(
      path.join(folder, `${id}.jsonl`),
      rows.map((row) => JSON.stringify(row)).join("\n") + "\n",
    );
    return path.join(folder, `${id}.jsonl`);
  };
  t.after(async () => {
    await history.close();
    fs.rmSync(root, { recursive: true, force: true });
  });
  return { root, home, cwd, history, session, projects, slug, write };
}
const rows = (cwd, id, text, worktree) => [
  { type: "user", cwd, sessionId: id, message: { content: text } },
  {
    type: "assistant",
    cwd: worktree || cwd,
    sessionId: id,
    uuid: `${id}-reply`,
    message: { id: `${id}-reply`, content: [{ type: "text", text: `${text} reply` }] },
  },
];

test("a transcript moved into a worktree project directory is still read by session id", async (t) => {
  const f = fixture(t);
  const worktree = path.join(f.cwd, ".claude", "worktrees", "feature");
  const moved = f.write(
    worktree,
    f.session.id,
    rows(f.cwd, f.session.id, "Hello", worktree),
  );
  const history = await f.history.read(f.session, f.session.id);
  assert.equal(
    history.messages.some((m) => m.text?.includes("Hello reply")),
    true,
  );
  assert.equal(await f.history.claudeFile(f.session, f.session.id), moved);
  // Leaving the worktree moves the file back; resolution must follow it.
  const original = path.join(f.projects, f.slug(f.cwd), `${f.session.id}.jsonl`);
  fs.mkdirSync(path.dirname(original), { recursive: true });
  fs.renameSync(moved, original);
  assert.equal(await f.history.claudeFile(f.session, f.session.id), original);
});
test("transcripts of other projects or sessions are never adopted", async (t) => {
  const f = fixture(t);
  const other = path.join(f.root, "elsewhere");
  f.write(other, f.session.id, rows(other, f.session.id, "Foreign project"));
  await assert.rejects(f.history.read(f.session, f.session.id), { status: 409 });
  f.write(other, "different-session", rows(f.cwd, "different-session", "Other"));
  await assert.rejects(f.history.read(f.session, "missing-session"), { status: 404 });
});

/**
 * Claude Code copies a conversation into a new session id when another account
 * continues it, or with /branch. The copied rows name the new session but keep the
 * folder each was written in, and after a compaction the first of them may come from
 * a worktree.
 */
const copied = (id, cwd, text) => ({
  type: "user",
  cwd,
  sessionId: id,
  uuid: `${id}-copied`,
  message: { content: text },
  forkedFrom: { sessionId: "original", messageUuid: `${id}-copied` },
});
const own = (id, cwd, text) => ({
  type: "assistant",
  cwd,
  sessionId: id,
  uuid: `${id}-own`,
  message: {
    id: `${id}-own`,
    model: "claude-opus-5-5",
    usage: { input_tokens: 10 },
    content: [{ type: "text", text }],
  },
});
const texts = (page) => page.messages.map((message) => message.text).join("\n");
test("a copied conversation that starts in a worktree of the project is read", async (t) => {
  for (const place of ["inside", "beside"]) {
    const f = fixture(t);
    const id = f.session.id;
    const worktree =
      place === "inside"
        ? path.join(f.cwd, ".claude", "worktrees", "feature")
        : path.join(f.root, "project-feature");
    f.write(f.cwd, id, [
      { type: "session-owner", sessionId: id },
      copied(id, worktree, "Earlier"),
      own(id, f.cwd, "Continued"),
    ]);
    assert.match(texts(await f.history.read(f.session, id)), /Earlier[^]*Continued/);
    assert.match(texts(await f.history.readPage(f.session, id)), /Earlier[^]*Continued/);
    const reload = await f.history.readReloadContext(f.session, id);
    assert.equal(reload.observability.context.modelId, "claude-opus-5-5");
    const listed = await f.history.list(f.session);
    assert.deepEqual(
      listed.map((choice) => choice.id),
      [id],
    );
  }
});
test("a copied conversation is found in the folder of a worktree it moved to", async (t) => {
  const f = fixture(t);
  const id = f.session.id;
  const worktree = path.join(f.cwd, ".claude", "worktrees", "feature");
  f.write(worktree, id, [
    copied(id, worktree, "Earlier"),
    own(id, worktree, "Continued"),
  ]);
  assert.match(texts(await f.history.readPage(f.session, id)), /Continued/);
});
test("a copied conversation of another project or session is never adopted", async (t) => {
  const f = fixture(t);
  const id = f.session.id;
  // A sibling whose name starts like the project is not inside it.
  for (const other of [path.join(f.root, "elsewhere"), `${f.cwd}-other`]) {
    const file = f.write(other, id, [
      copied(id, other, "Foreign"),
      own(id, other, "Own"),
    ]);
    await assert.rejects(f.history.read(f.session, id), { status: 409 });
    await assert.rejects(f.history.readPage(f.session, id), { status: 409 });
    await assert.rejects(f.history.readReloadContext(f.session, id), { status: 409 });
    fs.rmSync(file);
  }
  f.write(f.cwd, id, [copied("another-session", f.cwd, "Foreign")]);
  await assert.rejects(f.history.readPage(f.session, id), { status: 409 });
});
test("a copy of a project whose folder name Claude Code writes the same way is refused", async (t) => {
  const f = fixture(t);
  const id = f.session.id;
  const long = "x".repeat(210 - f.root.length);
  for (const [mine, other] of [
    [path.join(f.root, "app-web"), path.join(f.root, "app", "web")],
    // Long names are cut, so only their beginning is compared.
    [path.join(f.root, long, "one"), path.join(f.root, long, "two")],
  ]) {
    const session = { ...f.session, cwd: mine };
    const file = f.write(mine, id, [copied(id, other, "Foreign"), own(id, other, "Own")]);
    await assert.rejects(f.history.readPage(session, id), { status: 409 });
    assert.deepEqual(await f.history.list(session), []);
    fs.rmSync(file);
  }
});
test("a conversation that is no copy still needs the project as its first folder", async (t) => {
  const f = fixture(t);
  const id = f.session.id;
  f.write(f.cwd, id, rows(path.join(f.cwd, "packages", "app"), id, "Nested"));
  await assert.rejects(f.history.readPage(f.session, id), { status: 409 });
});
test("a copy names the conversation it was made from", async (t) => {
  const f = fixture(t);
  const { copyOf } = cliDriver("claude").transfer;
  const ask = (id, source) =>
    copyOf({ history: f.history, session: f.session, id, source });
  assert.equal(await ask("not-written", "original"), null);
  f.write(f.cwd, "copy", [copied("copy", f.cwd, "Earlier")]);
  assert.equal(await ask("copy", "original"), true);
  assert.equal(await ask("copy", "another"), false);
  f.write(f.cwd, "plain", rows(f.cwd, "plain", "Own"));
  assert.equal(await ask("plain", "original"), false);
});
