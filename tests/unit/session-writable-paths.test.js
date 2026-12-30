// Folders a session may write (its account's profile, its attachments, a project), where
// a program it left behind puts a link in place of a folder AgentPier is about to use.
// Nothing behind such a link is changed, renamed or removed.
import test from "node:test";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import fs from "node:fs";
import fsp from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { AccountStore } from "../../server/features/accounts/account-store.js";
import {
  markEarlierSessions,
  markSandboxed,
} from "../../server/features/accounts/sandbox-marker.js";
import { SharedCliProfiles } from "../../server/features/cli-profiles/shared-profiles.js";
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
const refused = (account, folder) => ({
  status: 409,
  code: "SANDBOX_REFUSED",
  message: serverMessages.accounts.folderReplaced(account, folder),
});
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
  ["opencode", "state"],
  ["opencode", "cache"],
])
  test(`${tool}: a link at the account's ${folder} folder is refused, its target keeps its mode`, (t) => {
    const f = fixture(t);
    const accounts = f.accounts();
    const { id } = accounts.create({ name: "Work", tool });
    markSandboxed(accounts, id);
    plant(path.join(accounts.profile(id), folder), f.victim);
    assert.throws(() => accounts.environment(id), refused("Work", folder));
    assert.equal(mode(f.victim), 0o755);
  });

test("a named pipe in place of the key file is refused at once", (t) => {
  const f = fixture(t);
  const accounts = f.accounts();
  const { id } = accounts.create({ name: "Work", tool: "claude", apiKey: "k" });
  const file = path.join(accounts.profile(id), "secret.json");
  fs.unlinkSync(file);
  execFileSync("mkfifo", [file]);
  assert.throws(() => accounts.environment(id), { status: 400 });
});

test("a link on the way to a provider's folder is refused too", (t) => {
  const f = fixture(t);
  const accounts = f.accounts();
  const provider = { id: "openrouter", modelId: "z-ai/glm-5.3" };
  const input = { name: "Work", tool: "claude", apiKey: "k", provider };
  const { id } = accounts.create(input);
  markSandboxed(accounts, id);
  plant(path.join(accounts.profile(id), "providers"), f.victim);
  assert.throws(() => accounts.environment(id), refused("Work", "claude"));
  assert.deepEqual(fs.readdirSync(f.victim), []);
});

test("an account without a sandboxed session keeps a folder its owner linked", (t) => {
  const f = fixture(t);
  const accounts = f.accounts();
  const { id } = accounts.create({ name: "Work", tool: "opencode" });
  const cache = path.join(accounts.profile(id), "cache");
  plant(cache, f.victim);
  assert.equal(accounts.environment(id).XDG_CACHE_HOME, cache);
  // The first sandboxed session changes nothing about it, also after a restart.
  markSandboxed(accounts, id);
  const again = f.accounts();
  assert.equal(again.environment(id).XDG_CACHE_HOME, cache);
  // Another target, or another folder, is not the owner's link any more.
  const elsewhere = path.join(f.root, "elsewhere");
  fs.mkdirSync(elsewhere);
  fs.unlinkSync(cache);
  fs.symlinkSync(elsewhere, cache);
  assert.throws(() => again.environment(id), refused("Work", "cache"));
  fs.unlinkSync(cache);
  plant(path.join(accounts.profile(id), "data"), f.victim);
  assert.throws(() => again.environment(id), refused("Work", "data"));
});

test("sessions from before the mark mark their account, and no link there is trusted", (t) => {
  const f = fixture(t);
  const accounts = f.accounts();
  const make = (name) => accounts.create({ name, tool: "opencode" }).id;
  const [boxed, open, first] = [make("Boxed"), make("Open"), make("First")];
  for (const id of [boxed, open])
    plant(path.join(accounts.profile(id), "cache"), f.victim);
  markEarlierSessions(accounts, [
    // Started on another account and switched since.
    { accountId: boxed, deliveryAccountId: first, sandbox: { profile: "mine" } },
    { accountId: open, sandbox: { profile: null } },
    { accountId: open },
    { accountId: "local-opencode", sandbox: { profile: "mine" } },
  ]);
  assert.throws(() => accounts.environment(boxed), refused("Boxed", "cache"));
  accounts.environment(open);
  assert.deepEqual(
    accounts.accounts.map((account) => Boolean(account.sandboxedAt)),
    [true, false, true],
  );
});

test("a folder nobody can read does not stop the marking", (t) => {
  const f = fixture(t);
  const accounts = f.accounts();
  const { id } = accounts.create({ name: "Work", tool: "claude" });
  const locked = path.join(accounts.profile(id), "providers");
  fs.mkdirSync(locked);
  fs.chmodSync(locked, 0);
  try {
    markSandboxed(accounts, id);
  } finally {
    fs.chmodSync(locked, 0o700);
  }
  assert.ok(accounts.get(id).sandboxedAt);
});

test("a file in place of an account's folder is not called a sandbox matter", (t) => {
  const f = fixture(t);
  const accounts = f.accounts();
  const { id } = accounts.create({ name: "Work", tool: "opencode" });
  const cache = path.join(accounts.profile(id), "cache");
  fs.rmSync(cache, { recursive: true, force: true });
  fs.writeFileSync(cache, "");
  const message = serverMessages.accounts.folderUnusable("Work", "cache");
  assert.throws(() => accounts.environment(id), { status: 409, message });
  assert.doesNotMatch(message, /Sandbox/);
});

test("a refused folder stops only the launch of its own account", (t) => {
  const f = fixture(t);
  const accounts = f.accounts();
  const make = (name) => accounts.create({ name, tool: "opencode" });
  const [bad, good, odd] = [make("Bad"), make("Good"), make("Odd")];
  fs.rmSync(path.join(accounts.profile(odd.id), "cache"), {
    recursive: true,
    force: true,
  });
  fs.writeFileSync(path.join(accounts.profile(odd.id), "cache"), "no folder");
  markSandboxed(accounts, bad.id);
  plant(path.join(accounts.profile(bad.id), "cache"), f.victim);
  const warned = t.mock.method(console, "warn", () => {});
  const profiles = new SharedCliProfiles({ accounts });
  profiles.prepare(good, {});
  profiles.prepare(accounts.get("local-opencode"), {});
  // The sandboxed account is not even read; the page names it.
  const warnings = warned.mock.calls.map((call) => call.arguments.join(" "));
  assert.ok(warnings.length && warnings.every((text) => text.includes("„Odd“")));
  assert.equal(profiles.held.list(good.id).accounts[0].unreadable, true);
  assert.throws(() => profiles.prepare(bad, {}), refused("Bad", "cache"));
  // A change of the shared profile still reaches the others.
  const state = path.join(f.root, "data", "shared-cli-profiles.json");
  const known = JSON.parse(fs.readFileSync(state, "utf8"));
  fs.writeFileSync(state, JSON.stringify({ [bad.id]: { profiles: {} }, ...known }));
  assert.deepEqual(profiles.project("opencode"), [bad.id]);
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
  markSandboxed(accounts, first);
  plant(own(first), local);
  const provider = { id: "openrouter", modelId: "z-ai/glm-5.3" };
  const key = path.join(accounts.profile(first), "secret.json");
  for (const next of [change, { name: "New", apiKey: "k2", provider }])
    assert.throws(() => accounts.update(first, next), refused("Work", "codex"));
  // Nothing of the refused change stays, in memory or on disk.
  assert.deepEqual(JSON.parse(fs.readFileSync(key, "utf8")), { apiKey: "k" });
  assert.equal(accounts.get(first).provider, undefined);
  assert.equal(accounts.get(first).hasSecret, true);
  // The same with the file alone: its content is not copied into the account either.
  const second = accounts.create({ name: "Other", tool: "codex", apiKey: "k" }).id;
  markSandboxed(accounts, second);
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
    assert.throws(() => act(f), {
      message: serverMessages.extensions.skillDirectoryReplaced,
    });
    f.untouched();
  }
});

test("a skill folder that fills up during its removal is reported in words", (t) => {
  const f = skill(t);
  const logged = t.mock.method(console, "error", () => {});
  const raw = Object.assign(Error("ENOTEMPTY: rmdir '/.nofollow/x'"), {
    code: "ENOTEMPTY",
  });
  t.mock.method(fs, "rmdirSync", () => {
    throw raw;
  });
  assert.throws(() => f.store.removeSkill(f.id, f.skillId), {
    status: 409,
    message: serverMessages.extensions.skillRemoveFailed,
  });
  assert.match(logged.mock.calls[0].arguments.join(" "), /ENOTEMPTY/);
});

test("a skill whose old version could not be put back says so", (t) => {
  const f = skill(t);
  t.mock.method(console, "error", () => {});
  const rename = fs.renameSync;
  let moves = 0;
  t.mock.method(fs, "renameSync", (...args) => {
    if (++moves > 1) throw Object.assign(Error("EIO"), { code: "EIO" });
    return rename(...args);
  });
  assert.throws(
    () => f.store.replaceSkill(f.id, f.skillId, pack("two"), {}),
    ({ status, message }) => {
      const [left] = fs.readdirSync(f.skills).filter((name) => name.endsWith("-old"));
      assert.equal(message, serverMessages.extensions.skillRollbackFailed(left));
      return status === 409;
    },
  );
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

test("a chat attachment is not written through a link put there meanwhile", async (t) => {
  const f = fixture(t);
  const directory = path.join(f.root, "data", "chat-attachments", "a", "s");
  const attachments = { directory };
  const session = { id: "s", accountId: "a", tool: "claude", status: "running" };
  const store = new ChatAttachments({
    dataDir: path.join(f.root, "data"),
    sessions: { get: async () => ({ ...session, attachments }) },
  });
  fs.mkdirSync(directory, { recursive: true, mode: 0o700 });
  // Right after the check of the folder, and right after the message's own was made.
  after(
    t,
    fs,
    "lstatSync",
    (file) => file === directory,
    () => plant(directory, f.victim),
  );
  await assert.rejects(store.write("s", "note.txt", Buffer.from("hi")));
  assert.deepEqual(fs.readdirSync(f.victim), []);
  t.mock.restoreAll();
  fs.unlinkSync(directory);
  after(
    t,
    fsp,
    "mkdir",
    (file) => /file-[0-9a-f]+$/.test(file),
    () => plant(directory, f.victim),
  );
  await assert.rejects(store.write("s", "note.txt", Buffer.from("hi")));
  assert.deepEqual(fs.readdirSync(f.victim), []);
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
