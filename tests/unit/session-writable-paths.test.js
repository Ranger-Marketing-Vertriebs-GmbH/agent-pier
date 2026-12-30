// Folders a session may write (its account's profile, its attachments, a project), where
// a program it left behind puts a link in place of a folder AgentPier is about to use.
// Nothing behind such a link is changed, renamed or removed.
import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import fsp from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { AccountStore } from "../../server/features/accounts/account-store.js";
import { ChatAttachments } from "../../server/features/chat/chat-attachments.js";
import { linkAssets } from "../../server/features/cli-profiles/assets.js";
import { sessionTemporaryFolder } from "../../server/features/clis/session-temporary.js";
import { ExtensionsStore } from "../../server/features/extensions/extension-store.js";
import { createProjectFolder } from "../../server/features/projects/project-folder.js";
import { RepositoryStore } from "../../server/features/repositories/repository-store.js";
import { deleteSession } from "../../server/application/session-deletion.js";
import { privateFolder } from "../../server/lib/storage.js";
import { serverMessages } from "../../server/lib/i18n/de.js";

function fixture(t) {
  const root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "writable-")));
  t.after(() => {
    t.mock.restoreAll();
    fs.rmSync(root, { recursive: true, force: true });
  });
  const home = path.join(root, "home");
  const victim = path.join(root, "victim");
  for (const folder of [home, victim]) fs.mkdirSync(folder);
  fs.chmodSync(victim, 0o755);
  const accounts = () => new AccountStore({ dataDir: path.join(root, "data"), home });
  return { root, home, victim, accounts };
}
const plant = (folder, target) => {
  fs.renameSync(folder, `${folder}.moved`);
  fs.symlinkSync(target, folder);
};
const mode = (file) => fs.statSync(file).mode & 0o777;
const refused = { status: 409, message: serverMessages.sessions.sandboxFolderReplaced };
/** Runs `act` once, right after `object[name]` answered for a path `matches` accepts. */
function after(t, object, name, matches, act) {
  const real = object[name];
  let done = false;
  t.mock.method(object, name, function (file, ...rest) {
    const result = real.call(this, file, ...rest);
    if (done || !matches(String(file))) return result;
    done = true;
    if (typeof result?.then !== "function") {
      act();
      return result;
    }
    return result.then((value) => {
      act();
      return value;
    });
  });
}

for (const [tool, folder] of [
  ["claude", "claude"],
  ["codex", "codex"],
  ["opencode", "config"],
  ["opencode", "data"],
])
  test(`${tool}: a link at the account's ${folder} folder is refused, its target keeps its mode`, (t) => {
    const f = fixture(t);
    const accounts = f.accounts();
    const { id } = accounts.create({ name: "Work", tool });
    plant(path.join(accounts.profile(id), folder), f.victim);
    assert.throws(() => accounts.environment(id), refused);
    assert.equal(mode(f.victim), 0o755);
  });

test("taking the API key out of an account leaves the Local login alone", (t) => {
  const f = fixture(t);
  const local = path.join(f.home, ".codex");
  const login = JSON.stringify({ OPENAI_API_KEY: "local", tokens: { id: "local" } });
  fs.mkdirSync(local);
  fs.writeFileSync(path.join(local, "auth.json"), login);
  const accounts = f.accounts();
  const change = { name: "Work", removeApiKey: true };
  const own = (id) => path.join(accounts.profile(id), "codex");
  const first = accounts.create({ name: "Work", tool: "codex", apiKey: "k" }).id;
  plant(own(first), local);
  assert.throws(() => accounts.update(first, change), refused);
  // The same with the file alone: its content is not copied into the account either.
  const second = accounts.create({ name: "Other", tool: "codex", apiKey: "k" }).id;
  plant(path.join(own(second), "auth.json"), path.join(local, "auth.json"));
  accounts.update(second, { ...change, name: "Other" });
  assert.equal(fs.existsSync(path.join(own(second), "auth.json")), false);
  assert.equal(fs.readFileSync(path.join(local, "auth.json"), "utf8"), login);
});

test("a private folder swapped after the look at it changes no other folder", (t) => {
  const f = fixture(t);
  const folder = path.join(f.root, "private");
  fs.mkdirSync(folder);
  fs.chmodSync(folder, 0o755);
  const swap = () => plant(folder, f.victim);
  after(t, fs, "lstatSync", (file) => file === folder, swap);
  assert.throws(() => privateFolder(folder));
  assert.equal(mode(f.victim), 0o755);
});

test("a private folder nobody may read is opened up", (t) => {
  const f = fixture(t);
  const folder = path.join(f.root, "private");
  fs.mkdirSync(folder);
  fs.chmodSync(folder, 0o000);
  assert.equal(privateFolder(folder), folder);
  assert.equal(mode(folder), 0o700);
});

const pack = (text) => ({
  name: "demo",
  description: "d",
  files: [["SKILL.md", Buffer.from(text)]],
});
function skill(t) {
  const f = fixture(t);
  const accounts = f.accounts();
  const { id } = accounts.create({ name: "Work", tool: "claude" });
  const store = new ExtensionsStore({ accounts, home: f.home });
  const { id: skillId, path: folder } = store.installPackageSkill(id, pack("one"), {
    name: "p",
    version: "1",
  });
  const skills = path.dirname(folder);
  // What the link names holds a folder of the same name.
  fs.mkdirSync(path.join(f.victim, "demo"));
  fs.writeFileSync(path.join(f.victim, "demo", "keep"), "keep");
  const owned = store.ownedSkill.bind(store);
  const swapped = () => {
    store.ownedSkill = (...args) => {
      const result = owned(...args);
      plant(skills, f.victim);
      return result;
    };
  };
  const untouched = () => {
    assert.deepEqual(fs.readdirSync(f.victim), ["demo"]);
    assert.deepEqual(fs.readdirSync(path.join(f.victim, "demo")), ["keep"]);
  };
  return { ...f, store, id, skillId, folder, skills, swapped, untouched };
}

test("removing and replacing a skill never leaves the profile", (t) => {
  for (const act of [
    (f) => f.store.removeSkill(f.id, f.skillId),
    (f) => f.store.replaceSkill(f.id, f.skillId, pack("two"), {}),
  ]) {
    const f = skill(t);
    f.swapped();
    assert.throws(() => act(f));
    f.untouched();
  }
});

test("a skill is replaced and removed as before without a swap", (t) => {
  const f = skill(t);
  f.store.replaceSkill(f.id, f.skillId, pack("two"), {});
  assert.equal(fs.readFileSync(path.join(f.folder, "SKILL.md"), "utf8"), "two");
  assert.deepEqual(fs.readdirSync(f.skills), ["demo"]);
  f.store.removeSkill(f.id, f.skillId);
  assert.deepEqual(fs.readdirSync(f.skills), []);
});

test("linking the shared folders renames nothing behind a link", (t) => {
  const f = fixture(t);
  const target = path.join(f.root, "profile", "claude");
  const source = path.join(f.home, ".claude");
  fs.mkdirSync(path.join(target, "skills"), { recursive: true });
  fs.mkdirSync(source);
  fs.mkdirSync(path.join(f.victim, "skills"));
  const file = path.join(target, "skills");
  // The last look at the entry, after the folder above it was checked.
  let looks = 0;
  const real = fs.lstatSync;
  t.mock.method(fs, "lstatSync", (at, ...rest) => {
    const result = real(at, ...rest);
    if (at === file && ++looks === 1) plant(target, f.victim);
    return result;
  });
  assert.throws(() =>
    linkAssets(
      { root: source, boundary: f.home, account: { tool: "claude" } },
      { root: target, boundary: path.join(f.root, "profile"), account: {} },
    ),
  );
  assert.equal(looks > 0, true);
  assert.deepEqual(fs.readdirSync(f.victim), ["skills"]);
});

test("rolling back a new project leaves a folder put in its place", async (t) => {
  const f = fixture(t);
  const target = path.join(f.root, "projects", "Alpha");
  fs.mkdirSync(path.dirname(target));
  t.mock.method(console, "error", () => {});
  let unchanged = 0;
  await assert.rejects(
    createProjectFolder({
      preferences: { get: () => ({ defaultCwd: path.dirname(target) }) },
      memory: { claimsFolder: () => true, projectNames: () => [] },
      name: "Alpha",
      git: false,
      unchanged: async () => {
        // The next look at the folder is the one of the rollback.
        if (++unchanged === 2)
          after(
            t,
            fsp,
            "lstat",
            (file) => file === target,
            () => {
              fs.renameSync(target, `${target}.moved`);
              fs.mkdirSync(target);
              fs.writeFileSync(path.join(target, "keep"), "keep");
            },
          );
      },
    }),
  );
  assert.deepEqual(fs.readdirSync(target), ["keep"]);
});

test("a failed clone leaves a folder put in its place", async (t) => {
  const f = fixture(t);
  const store = new RepositoryStore({ dataDir: path.join(f.root, "data"), home: f.home });
  const target = path.join(f.root, "clone");
  const credential = store.createCredential({
    name: "Work",
    host: "127.0.0.1:9",
    token: "fixture",
  });
  const replace = () => {
    fs.renameSync(target, `${target}.moved`);
    fs.mkdirSync(target);
    fs.writeFileSync(path.join(target, "keep"), "keep");
  };
  // The look after the one that records the new folder: the cleanup's own.
  let looks = 0;
  const real = fs.lstatSync;
  t.mock.method(fs, "lstatSync", (file, ...rest) => {
    const result = real(file, ...rest);
    if (String(file).endsWith("/clone") && result?.isDirectory() && ++looks === 2)
      replace();
    return result;
  });
  await assert.rejects(
    store.clone({
      credentialId: credential.id,
      url: "https://127.0.0.1:9/a/b",
      parentDirectory: f.root,
      folderName: "clone",
    }),
  );
  assert.equal(looks, 2);
  assert.deepEqual(fs.readdirSync(target), ["keep"]);
});

test("a chat attachment is not written through a link", async (t) => {
  const f = fixture(t);
  const directory = path.join(f.root, "data", "chat-attachments", "a", "s");
  const session = {
    id: "s",
    accountId: "a",
    tool: "claude",
    status: "running",
    attachments: { directory },
  };
  const store = new ChatAttachments({
    dataDir: path.join(f.root, "data"),
    sessions: { get: async () => session },
  });
  const saved = await store.write("s", "note.txt", Buffer.from("hi"));
  assert.equal(fs.readFileSync(saved.path, "utf8"), "hi");
  assert.equal(path.dirname(path.dirname(saved.path)), directory);
  plant(directory, f.victim);
  await assert.rejects(store.write("s", "note.txt", Buffer.from("hi")), { status: 409 });
  assert.deepEqual(fs.readdirSync(f.victim), []);
  assert.equal(mode(f.victim), 0o755);
});

test("a session's temporary folder is not made behind a link", async (t) => {
  const f = fixture(t);
  const own = path.join(f.root, "native-sessions", "s1");
  fs.mkdirSync(own, { recursive: true });
  const env = { AGENTPIER_NATIVE_BINDING_FILE: path.join(own, "s1.json") };
  const made = await sessionTemporaryFolder(env);
  assert.equal(path.dirname(made), own);
  assert.equal(mode(made), 0o700);
  fs.rmdirSync(made);
  let looks = 0;
  const real = fs.lstatSync;
  t.mock.method(fs, "lstatSync", (file, ...rest) => {
    const result = real(file, ...rest);
    if (file === own && ++looks === 2) plant(own, f.victim);
    return result;
  });
  await assert.rejects(sessionTemporaryFolder(env), { status: 409 });
  assert.ok(looks >= 2);
  assert.deepEqual(fs.readdirSync(f.victim), []);
});

test("files that stay behind a deleted session are reported without their paths", async (t) => {
  const calls = [];
  const logged = [];
  t.mock.method(console, "error", (...args) => logged.push(args.join(" ")));
  const noop = { discard: async () => {}, remove: () => {}, forgetSession: () => {} };
  const raw = Object.assign(new Error("ENOTEMPTY: rmdir '/.nofollow/x/requests/s9'"), {
    code: "ENOTEMPTY",
  });
  const services = {
    sessions: { remove: async () => {} },
    chatDelivery: noop,
    chatAttachments: noop,
    requests: { discard: async () => Promise.reject(raw) },
    memoryIntegration: noop,
    activity: noop,
    chat: noop,
    bindings: noop,
    github: { discard: async () => calls.push("github") },
    models: { remove: () => calls.push("models") },
    live: { invalidate: () => calls.push("live") },
  };
  await assert.rejects(deleteSession(services, { id: "s9" }), {
    status: 409,
    message: serverMessages.sessions.filesLeft,
  });
  // The rest of the session goes all the same.
  assert.deepEqual(calls, ["github", "models", "live"]);
  assert.match(logged.join("\n"), /s9.*ENOTEMPTY/);
});
