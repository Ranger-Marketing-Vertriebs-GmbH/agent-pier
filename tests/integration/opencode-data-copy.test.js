// The copy of an account's OpenCode 1 data that exists before any OpenCode 2 process
// touches it (server/features/clis/opencode/data-copy.js).
import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import fsp from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { execFileSync, spawn } from "node:child_process";
import { DatabaseSync } from "node:sqlite";
import { serverMessages } from "../../server/lib/i18n/de.js";
import { AccountStore } from "../../server/features/accounts/account-store.js";
import {
  copyBeforeMigration,
  deleteCopy,
  listCopies,
  needsCopy,
} from "../../server/features/clis/opencode/data-copy.js";
import { openCodeCopies } from "../../server/features/clis/opencode/account-copies.js";
import { readReloadContext } from "../../server/features/clis/opencode/history.js";
import { ProviderHistory } from "../../server/features/chat/provider-history.js";

const versions = (value = "2.7.0") => ({
  read: async () => value,
  peek: async () => ({ settled: true, version: value }),
});

/** An OpenCode 1 database in `dataDir`: WAL mode, no `session_v2`, plus its login. */
function v1Data(dataDir, { sessions = 1 } = {}) {
  fs.mkdirSync(dataDir, { recursive: true });
  const db = new DatabaseSync(path.join(dataDir, "opencode.db"));
  db.exec("PRAGMA journal_mode=WAL; CREATE TABLE IF NOT EXISTS session(id TEXT)");
  for (let i = 0; i < sessions; i++)
    db.prepare("INSERT INTO session VALUES (?)").run(`ses_${i}`);
  db.close();
  fs.writeFileSync(path.join(dataDir, "auth.json"), '{"a":1}', { mode: 0o644 });
  fs.mkdirSync(path.join(dataDir, "storage"), { recursive: true });
  fs.writeFileSync(path.join(dataDir, "storage", "note.json"), "{}");
}

const rows = (dir) => {
  const db = new DatabaseSync(path.join(dir, "opencode.db"), { readOnly: true });
  try {
    return db.prepare("SELECT count(*) AS n FROM session").get().n;
  } finally {
    db.close();
  }
};

const siblings = (dataDir) =>
  fs.readdirSync(path.dirname(dataDir)).filter((name) => name !== "opencode");

function fixture(t, { version } = {}) {
  const root = fs.realpathSync(
    fs.mkdtempSync(path.join(os.tmpdir(), "agentpier-opencode-copy-")),
  );
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const home = path.join(root, "home");
  fs.mkdirSync(home);
  const xdg = process.env.XDG_DATA_HOME;
  delete process.env.XDG_DATA_HOME;
  t.after(() => xdg !== undefined && (process.env.XDG_DATA_HOME = xdg));
  const accounts = new AccountStore({
    dataDir: path.join(root, "data"),
    home,
    versions: versions(version),
  });
  const account = accounts.create({ name: "Work", tool: "opencode" });
  const dataDir = path.join(accounts.profile(account.id), "data", "opencode");
  const launch = (id = account.id) =>
    accounts.command(id, { opencode: "/usr/local/bin/opencode" });
  return { root, home, accounts, account, dataDir, launch };
}

test("a file of the copy that has another name elsewhere keeps its mode", async (t) => {
  const { root, dataDir, launch } = fixture(t);
  v1Data(dataDir);
  const outside = path.join(root, "outside");
  fs.writeFileSync(outside, "x");
  fs.chmodSync(outside, 0o644);
  const { cp } = fsp;
  // The account's sessions may write beside its data, where the copy is made.
  t.mock.method(fsp, "cp", async (from, to, options) => {
    await cp(from, to, options);
    fs.linkSync(outside, path.join(to, "planted"));
  });
  await launch();
  assert.equal(listCopies(dataDir).length, 1);
  assert.equal(fs.statSync(outside).mode & 0o777, 0o644);
});

test("an OpenCode 1 database gets one copy before the launch", async (t) => {
  const { dataDir, launch } = fixture(t);
  v1Data(dataDir, { sessions: 3 });
  assert.equal(needsCopy(dataDir), true);

  await launch();
  const [copy, ...more] = listCopies(dataDir);
  assert.equal(more.length, 0);
  assert.match(copy.name, /^opencode\.opencode1-\d{4}-\d{2}-\d{2}$/);
  assert.equal(copy.path, path.join(path.dirname(dataDir), copy.name));
  assert.ok(copy.bytes > 0);
  assert.ok(Date.parse(copy.createdAt));
  assert.equal(rows(copy.path), 3);
  assert.equal(fs.readFileSync(path.join(copy.path, "auth.json"), "utf8"), '{"a":1}');
  assert.ok(fs.existsSync(path.join(copy.path, "storage", "note.json")));
  // Owner only, whatever the original allowed.
  for (const name of ["", "auth.json", "opencode.db", "storage", "storage/note.json"])
    assert.equal(fs.statSync(path.join(copy.path, name)).mode & 0o077, 0, name);

  await launch();
  assert.equal(listCopies(dataDir).length, 1);
  assert.deepEqual(siblings(dataDir), [copy.name]);
});

test("data OpenCode 1 changed after a copy is copied again", async (t) => {
  const { dataDir, launch } = fixture(t);
  v1Data(dataDir);
  await launch();
  v1Data(dataDir, { sessions: 2 });
  await launch();
  const copies = listCopies(dataDir);
  assert.equal(copies.length, 2);
  assert.deepEqual(copies.map((copy) => rows(copy.path)).sort(), [1, 3]);
});

test("rows still in the WAL are part of the copy", async (t) => {
  const { dataDir } = fixture(t);
  v1Data(dataDir);
  // A process that ended without a checkpoint leaves its last rows in the WAL.
  const writer = [
    'const { DatabaseSync } = require("node:sqlite");',
    "const db = new DatabaseSync(process.argv[1]);",
    "db.exec(\"INSERT INTO session VALUES ('late')\");",
    'process.kill(process.pid, "SIGKILL");',
  ].join("\n");
  const file = path.join(dataDir, "opencode.db");
  assert.throws(() => execFileSync(process.execPath, ["-e", writer, file]));
  assert.ok(fs.statSync(`${file}-wal`).size > 0);
  const copy = await copyBeforeMigration(dataDir);
  assert.equal(fs.existsSync(path.join(copy.path, "opencode.db-wal")), false);
  assert.equal(rows(copy.path), 2);
});

test("a migrated database and an account without data get no copy", async (t) => {
  const { dataDir, launch } = fixture(t);
  await launch();
  assert.deepEqual(siblings(dataDir), []);
  v1Data(dataDir);
  const db = new DatabaseSync(path.join(dataDir, "opencode.db"));
  db.exec("CREATE TABLE session_v2(id TEXT)");
  db.close();
  assert.equal(needsCopy(dataDir), false);
  await launch();
  assert.deepEqual(listCopies(dataDir), []);
});

test("an OpenCode 1 binary needs no copy", async (t) => {
  const { dataDir, accounts, account } = fixture(t, { version: "1.19.6" });
  v1Data(dataDir);
  await accounts.runEnvironment(account.id, "/usr/local/bin/opencode");
  assert.deepEqual(listCopies(dataDir), []);
});

test("starts at the same time make one copy", async (t) => {
  const { dataDir, launch } = fixture(t);
  v1Data(dataDir);
  await Promise.all([launch(), launch(), launch()]);
  assert.equal(listCopies(dataDir).length, 1);
  assert.equal(siblings(dataDir).length, 1);
});

test("data another process holds open is not copied or started", async (t) => {
  const { dataDir, launch } = fixture(t);
  v1Data(dataDir);
  const holder = spawn(
    process.execPath,
    [
      "-e",
      `const { DatabaseSync } = require("node:sqlite");
       const db = new DatabaseSync(process.argv[1]);
       db.exec("SELECT 1 FROM session");
       process.stdout.write("open");
       setInterval(() => {}, 1000);`,
      path.join(dataDir, "opencode.db"),
    ],
    { stdio: ["ignore", "pipe", "inherit"] },
  );
  t.after(() => holder.kill("SIGKILL"));
  await new Promise((resolve) => holder.stdout.once("data", resolve));

  await assert.rejects(launch(), (error) => {
    assert.equal(error.code, "OPENCODE_DATA_COPY_FAILED");
    assert.equal(error.inUse, true);
    assert.match(error.message, /OpenCode/);
    return true;
  });
  assert.deepEqual(siblings(dataDir), []);
});

const skipRoot = process.getuid?.() === 0 && "root ignores file modes";

// The local profile: a managed account's folders get their mode back at each start.
function localData(f) {
  const dataDir = path.join(f.home, ".local", "share", "opencode");
  v1Data(dataDir);
  return { dataDir, launch: () => f.launch("local-opencode") };
}

test(
  "a copy that cannot be written refuses the launch",
  { skip: skipRoot },
  async (t) => {
    const { dataDir, launch } = localData(fixture(t));
    const parent = path.dirname(dataDir);
    fs.chmodSync(parent, 0o500);
    try {
      await assert.rejects(launch(), (error) => {
        assert.equal(error.code, "OPENCODE_DATA_COPY_FAILED");
        assert.equal(error.status, 409);
        // The reason, never a path of the server's file system.
        assert.equal(error.message, serverMessages.accounts.openCodeDataCopyNoAccess);
        return true;
      });
      assert.deepEqual(siblings(dataDir), []);
      assert.deepEqual(listCopies(dataDir), []);
    } finally {
      fs.chmodSync(parent, 0o700);
    }
  },
);

test("a copy that fails midway leaves nothing behind", { skip: skipRoot }, async (t) => {
  const { dataDir, launch } = localData(fixture(t));
  const unreadable = path.join(dataDir, "auth.json");
  fs.chmodSync(unreadable, 0o000);
  try {
    await assert.rejects(launch(), { code: "OPENCODE_DATA_COPY_FAILED" });
    assert.deepEqual(siblings(dataDir), []);
  } finally {
    fs.chmodSync(unreadable, 0o600);
  }
});

test("what a crash left behind is no copy and goes with the next one", async (t) => {
  const { dataDir, launch } = fixture(t);
  v1Data(dataDir);
  const partial = `${dataDir}.opencode1-partial-abc`;
  fs.mkdirSync(partial);
  fs.writeFileSync(path.join(partial, "auth.json"), "{}");
  assert.deepEqual(listCopies(dataDir), []);
  await launch();
  assert.equal(listCopies(dataDir).length, 1);
  assert.equal(fs.existsSync(partial), false);
});

test("deleteCopy takes only names of listed copies", async (t) => {
  const { dataDir } = fixture(t);
  v1Data(dataDir);
  const copy = await copyBeforeMigration(dataDir);
  // A folder with a copy's name that AgentPier did not finish.
  const stray = `${dataDir}.opencode1-2000-01-01`;
  fs.mkdirSync(stray);
  for (const name of ["../x", "opencode", path.basename(stray), "", undefined])
    await assert.rejects(deleteCopy(dataDir, name), { status: 404 });
  assert.ok(fs.existsSync(dataDir));
  assert.ok(fs.existsSync(stray));
  await deleteCopy(dataDir, copy.name);
  assert.deepEqual(listCopies(dataDir), []);
  assert.equal(fs.existsSync(copy.path), false);
});

test(
  "a copy that cannot be read or deleted is refused without a path",
  { skip: skipRoot },
  async (t) => {
    const { dataDir } = fixture(t);
    v1Data(dataDir);
    const copy = await copyBeforeMigration(dataDir);
    const parent = path.dirname(dataDir);
    t.mock.method(console, "error", () => {});
    const refused = {
      status: 409,
      code: "OPENCODE_DATA_COPY_FAILED",
      message: serverMessages.accounts.openCodeDataCopyNoAccess,
    };
    try {
      fs.chmodSync(parent, 0o500);
      await assert.rejects(deleteCopy(dataDir, copy.name), refused);
      fs.chmodSync(parent, 0o300);
      assert.throws(() => listCopies(dataDir), refused);
      await assert.rejects(deleteCopy(dataDir, copy.name), refused);
    } finally {
      // Before the fixture removes the folder.
      fs.chmodSync(parent, 0o700);
    }
    // The detail, with its path, is in the server log.
    assert.equal(console.error.mock.callCount(), 3);
    assert.match(console.error.mock.calls[0].arguments[0], /EACCES/);
  },
);

test("a managed account's data folder that is a link is refused", async (t) => {
  const { root, dataDir, launch } = fixture(t);
  const elsewhere = path.join(root, "elsewhere", "opencode");
  v1Data(elsewhere);
  fs.mkdirSync(path.dirname(dataDir), { recursive: true });
  fs.rmSync(dataDir, { recursive: true, force: true });
  fs.symlinkSync(elsewhere, dataDir);
  await assert.rejects(launch(), { code: "OPENCODE_DATA_COPY_FAILED" });
  assert.deepEqual(siblings(dataDir), []);
});

test("the built-in local profile's folder is copied the same way", async (t) => {
  const { home, launch } = fixture(t);
  const dataDir = path.join(home, ".local", "share", "opencode");
  v1Data(dataDir);
  await launch("local-opencode");
  assert.equal(listCopies(dataDir).length, 1);
});

test("a history read copies before it runs the CLI", async (t) => {
  const { root, accounts, account, dataDir } = fixture(t);
  v1Data(dataDir);
  const cli = path.join(root, "bin", "opencode");
  fs.mkdirSync(path.dirname(cli));
  // Answers with what existed when it ran.
  fs.writeFileSync(
    cli,
    `#!${process.execPath}
     const fs = require("node:fs"), path = require("node:path");
     const data = path.join(process.env.XDG_DATA_HOME);
     fs.writeFileSync(${JSON.stringify(path.join(root, "seen"))}, JSON.stringify(fs.readdirSync(data)));`,
    { mode: 0o700 },
  );
  const history = new ProviderHistory({ accounts, home: root });
  history.executable = () => cli;
  const session = { tool: "opencode", accountId: account.id, cwd: root };
  await assert.rejects(history.readPage(session, "ses_a"), { status: 409 });
  const seen = JSON.parse(fs.readFileSync(path.join(root, "seen"), "utf8"));
  assert.equal(seen.filter((name) => name.includes(".opencode1-")).length, 1);
  // A refusal starts nothing.
  fs.rmSync(path.join(root, "seen"));
  accounts.prepareData = async () => {
    throw Object.assign(Error("in use"), { inUse: true });
  };
  await assert.rejects(history.readPage(session, "ses_a"), { inUse: true });
  assert.equal(fs.existsSync(path.join(root, "seen")), false);
});

test("the local account's copies are listed where the guard put them", async (t) => {
  const f = fixture(t);
  // Sessions and the guard never see the server's XDG_DATA_HOME (cleanEnvironment).
  process.env.XDG_DATA_HOME = path.join(f.root, "server-xdg");
  try {
    const { launch } = localData(f);
    await launch();
    assert.equal(openCodeCopies(f.accounts, "local-opencode").copies.length, 1);
  } finally {
    delete process.env.XDG_DATA_HOME;
  }
});

/** Another process holding the database of `dataDir` open, as OpenCode 1 does. */
async function holding(t, dataDir, sql = "SELECT 1 FROM session") {
  const holder = spawn(
    process.execPath,
    [
      "-e",
      `const { DatabaseSync } = require("node:sqlite");
       const db = new DatabaseSync(process.argv[1]);
       db.exec(process.argv[2]);
       process.stdout.write("open");
       setInterval(() => {}, 1000);`,
      path.join(dataDir, "opencode.db"),
      sql,
    ],
    { stdio: ["ignore", "pipe", "ignore"] },
  );
  t.after(() => holder.kill("SIGKILL"));
  await new Promise((resolve) => holder.stdout.once("data", resolve));
  return async () => {
    const closed = new Promise((resolve) => holder.once("close", resolve));
    holder.kill("SIGKILL");
    await closed;
  };
}

/** The longest time the event loop did not run while `work` was pending. */
async function longestStall(work) {
  let last = performance.now();
  let longest = 0;
  const tick = () => {
    const now = performance.now();
    longest = Math.max(longest, now - last);
    last = now;
  };
  const timer = setInterval(tick, 5);
  try {
    await work();
    tick();
  } finally {
    clearInterval(timer);
  }
  return longest;
}

for (const [name, sql] of [
  ["open", "SELECT 1 FROM session"],
  ["locked", "PRAGMA locking_mode=EXCLUSIVE; SELECT 1 FROM session"],
])
  test(`a database another process has ${name} does not stall the server`, async (t) => {
    const { dataDir, launch } = fixture(t);
    v1Data(dataDir);
    await holding(t, dataDir, sql);
    const stall = await longestStall(() => assert.rejects(launch(), { inUse: true }));
    assert.ok(stall < 400, `the event loop stood for ${Math.round(stall)} ms`);
  });

test("data in use is asked again, also by a background read", async (t) => {
  const { dataDir, accounts, account } = fixture(t);
  v1Data(dataDir);
  const stop = await holding(t, dataDir);
  const read = () => accounts.runEnvironment(account.id, "/usr/local/bin/opencode");
  await assert.rejects(read(), { inUse: true });
  await stop();
  await read();
  assert.equal(listCopies(dataDir).length, 1);
});

test(
  "a failed copy is not made again by background reads",
  { skip: skipRoot },
  async (t) => {
    const f = fixture(t);
    const { dataDir, launch } = localData(f);
    const read = () =>
      f.accounts.runEnvironment("local-opencode", "/usr/local/bin/opencode");
    const unreadable = path.join(dataDir, "auth.json");
    const view = () => openCodeCopies(f.accounts, "local-opencode");
    fs.chmodSync(unreadable, 0o000);
    try {
      await assert.rejects(read(), { code: "OPENCODE_DATA_COPY_FAILED" });
    } finally {
      fs.chmodSync(unreadable, 0o600);
    }
    // The cause is gone, yet nothing retries by itself; the account says why.
    await assert.rejects(read(), {
      message: serverMessages.accounts.openCodeDataCopyNoAccess,
    });
    assert.deepEqual(siblings(dataDir), []);
    assert.equal(view().problem.messageKey, "accounts.openCodeDataCopyNoAccess");
    assert.ok(!JSON.stringify(view()).includes(f.root));
    await launch();
    assert.equal(listCopies(dataDir).length, 1);
    assert.equal(view().problem, undefined);
  },
);

test(
  "data OpenCode 1 changed since a failure is tried again",
  { skip: skipRoot },
  async (t) => {
    const f = fixture(t);
    const { dataDir } = localData(f);
    const read = () =>
      f.accounts.runEnvironment("local-opencode", "/usr/local/bin/opencode");
    const unreadable = path.join(dataDir, "auth.json");
    fs.chmodSync(unreadable, 0o000);
    try {
      await assert.rejects(read());
    } finally {
      fs.chmodSync(unreadable, 0o600);
    }
    v1Data(dataDir, { sessions: 2 });
    await read();
    assert.equal(listCopies(dataDir).length, 1);
  },
);

test("a background read does not wait for a long copy", async (t) => {
  const { dataDir, accounts, account, launch } = fixture(t);
  v1Data(dataDir);
  for (let i = 0; i < 200; i++)
    fs.writeFileSync(path.join(dataDir, "storage", `${i}.json`), "{}");
  const env = accounts.environment(account.id);
  await assert.rejects(
    accounts.prepareData(account.id, "/usr/local/bin/opencode", env, { waitMs: 0 }),
    { code: "OPENCODE_DATA_COPY_FAILED", pending: true },
  );
  // The copy goes on; a start waits for it.
  await launch();
  assert.equal(listCopies(dataDir).length, 1);
});

const migrate = (dataDir) => {
  const db = new DatabaseSync(path.join(dataDir, "opencode.db"));
  db.exec("CREATE TABLE session_v2(id TEXT)");
  db.close();
};

test("data another start migrated meanwhile is neither copied nor refused", async (t) => {
  const { dataDir } = fixture(t);
  v1Data(dataDir);
  migrate(dataDir);
  assert.equal(await copyBeforeMigration(dataDir), null);
  // OpenCode 2 runs on it.
  await holding(t, dataDir);
  assert.equal(await copyBeforeMigration(dataDir), null);
  assert.deepEqual(siblings(dataDir), []);
});

test("an OpenCode 1 binary is never refused over data that cannot be read", async (t) => {
  const { dataDir, accounts, account } = fixture(t, { version: "1.19.6" });
  fs.mkdirSync(dataDir, { recursive: true });
  fs.writeFileSync(path.join(dataDir, "opencode.db"), "no database".repeat(200));
  await accounts.runEnvironment(account.id, "/usr/local/bin/opencode");
});

test("a damaged database is named as that, without a path", async (t) => {
  const { dataDir, launch } = fixture(t);
  fs.mkdirSync(dataDir, { recursive: true });
  fs.writeFileSync(path.join(dataDir, "opencode.db"), "no database".repeat(200));
  t.mock.method(console, "error", () => {});
  await assert.rejects(launch(), {
    message: serverMessages.accounts.openCodeDataCopyDamaged,
  });
  assert.equal(console.error.mock.callCount(), 1);
});

test("before a reload, what would stop the copy is found", async (t) => {
  const { dataDir, accounts, account } = fixture(t);
  v1Data(dataDir);
  const check = (options) =>
    accounts.prepareData(
      account.id,
      "/usr/local/bin/opencode",
      accounts.environment(account.id),
      { check: { others: false, running: true, ...options } },
    );
  await check();
  await assert.rejects(check({ others: true }), { inUse: true });
  const stop = await holding(t, dataDir);
  // The session being reloaded holds it itself.
  await check();
  await assert.rejects(check({ running: false }), { inUse: true });
  await stop();
  t.mock.method(fs.promises, "statfs", async () => ({ bavail: 0, bsize: 4096 }));
  await assert.rejects(check(), {
    message: serverMessages.accounts.openCodeDataCopyNoSpace,
  });
  assert.deepEqual(listCopies(dataDir), []);
});

test("a reload during a copy is told of the copy, not of other sessions", async (t) => {
  const { dataDir, accounts, account } = fixture(t);
  v1Data(dataDir);
  const copy = copyBeforeMigration(dataDir);
  await assert.rejects(
    accounts.prepareData(
      account.id,
      "/usr/local/bin/opencode",
      accounts.environment(account.id),
      { check: { others: true, running: true } },
    ),
    { message: serverMessages.accounts.openCodeDataCopying, pending: true },
  );
  await copy;
});

test(
  "a reload onto a folder that takes no copy is refused before it",
  { skip: skipRoot },
  async (t) => {
    const f = fixture(t);
    const { dataDir } = localData(f);
    const parent = path.dirname(dataDir);
    fs.chmodSync(parent, 0o500);
    try {
      await assert.rejects(
        f.accounts.prepareData(
          "local-opencode",
          "/usr/local/bin/opencode",
          f.accounts.environment("local-opencode"),
          { check: { others: false, running: true } },
        ),
        { message: serverMessages.accounts.openCodeDataCopyNoAccess },
      );
    } finally {
      fs.chmodSync(parent, 0o700);
    }
  },
);

test("a reload of a running OpenCode 1 session still checks its conversation", async (t) => {
  const { root, accounts, account, dataDir } = fixture(t);
  v1Data(dataDir);
  const db = new DatabaseSync(path.join(dataDir, "opencode.db"));
  db.exec("ALTER TABLE session ADD COLUMN directory TEXT");
  db.prepare("UPDATE session SET directory=?").run("/projects/one");
  db.close();
  await holding(t, dataDir);
  const history = new ProviderHistory({ accounts, home: root });
  history.executable = () => "/usr/local/bin/opencode";
  const session = { tool: "opencode", accountId: account.id, cwd: "/projects/one" };
  assert.deepEqual(await readReloadContext(history, session, "ses_0"), {});
  assert.deepEqual(await readReloadContext(history, session, "ses_new"), {});
  await assert.rejects(
    readReloadContext(history, { ...session, cwd: "/projects/two" }, "ses_0"),
    { message: serverMessages.chat.historyProjectMismatch },
  );
});
