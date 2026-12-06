import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs/promises";
import path from "node:path";
import os from "node:os";
import { execFile, spawn } from "node:child_process";
import { promisify } from "node:util";
import { createHash } from "node:crypto";
import { gzipSync } from "node:zlib";
const exec = promisify(execFile);

async function fixture(t) {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), "agentpier-online-"));
  t.after(() => fs.rm(root, { recursive: true, force: true }));
  const bin = path.join(root, "bin");
  await fs.mkdir(bin);
  const tool = async (name, body) => {
    await fs.writeFile(path.join(bin, name), `#!/bin/sh\n${body}\n`, { mode: 0o755 });
  };
  await tool("uname", 'case "$1" in -s) echo Darwin;; -m) echo arm64;; esac');
  await tool("sw_vers", "echo 14.0");
  await tool("sysctl", "echo 0");
  await tool("id", "echo 501");
  await tool(
    "curl",
    'echo "$*" >> "$CALLS"\nwhile [ "$#" -gt 0 ]; do if [ "$1" = -o ]; then shift; cp "$BUNDLE" "$1"; fi; shift; done\nexit "${CURL_EXIT:-0}"',
  );
  return {
    root,
    env: {
      ...process.env,
      PATH: `${bin}:${process.env.PATH}`,
      CALLS: path.join(root, "calls"),
      SETUP_LOG: path.join(root, "setup"),
    },
  };
}

async function script(t, members) {
  const { createInstallerTar, renderOnlineInstaller } =
    await import("../../scripts/installer-package.mjs");
  const ctx = await fixture(t);
  const bytes = gzipSync(createInstallerTar(members));
  ctx.env.BUNDLE = path.join(ctx.root, "bundle.tar.gz");
  await fs.writeFile(ctx.env.BUNDLE, bytes);
  const content = renderOnlineInstaller({
    version: "1.2.3",
    sha256: createHash("sha256").update(bytes).digest("hex"),
  });
  ctx.script = path.join(ctx.root, "install.sh");
  await fs.writeFile(ctx.script, content);
  ctx.run = (args = [], overrides = {}) =>
    exec("/bin/sh", [ctx.script, ...args], { env: { ...ctx.env, ...overrides } });
  return ctx;
}
const setup = {
  name: "scripts/setup.sh",
  content: Buffer.from('printf "%s\\n" "$@" > "$SETUP_LOG"\nexit 7\n'),
  mode: 0o755,
};

test("online installer downloads a pinned bundle, forwards arguments, and preserves setup exit", async (t) => {
  const ctx = await script(t, [setup]);
  await assert.rejects(ctx.run(["--no-service", "--data-dir", "/a path"]), { code: 7 });
  assert.equal(
    await fs.readFile(ctx.env.SETUP_LOG, "utf8"),
    "--no-service\n--data-dir\n/a path\n",
  );
  assert.match(
    await fs.readFile(ctx.env.CALLS, "utf8"),
    /releases\/download\/v1\.2\.3\/agentpier-installer-1\.2\.3\.tar\.gz/,
  );
});

test("online help and invalid arguments never download or execute setup", async (t) => {
  const ctx = await script(t, [setup]);
  assert.match((await ctx.run(["--help"])).stdout, /AgentPier/);
  await assert.rejects(ctx.run(["--unknown"]), /option/i);
  await assert.rejects(ctx.run(["--data-dir", "relative"]), /absolute/i);
  await assert.rejects(ctx.run(["--install-root", "/"]), /filesystem root/);
  await assert.rejects(
    ctx.run(["--install-root", "/tmp/root", "--data-dir", "/tmp/root/data"]),
    /outside/,
  );
  await assert.rejects(ctx.run(["--install-root", "/tmp/root/../other"]), /normalized/);
  await assert.rejects(fs.access(ctx.env.CALLS));
});

test("online installer never executes incomplete or checksum-mismatched downloads", async (t) => {
  const ctx = await script(t, [setup]);
  await assert.rejects(ctx.run([], { CURL_EXIT: "22" }));
  await fs.appendFile(ctx.env.BUNDLE, "tampered");
  await assert.rejects(ctx.run(), /checksum/i);
  await assert.rejects(fs.access(ctx.env.SETUP_LOG));
});

for (const kind of ["traversal", "symlink"]) {
  test(`online installer rejects a checksum-valid ${kind} archive before extraction`, async (t) => {
    const { createInstallerTar, renderOnlineInstaller } =
      await import("../../scripts/installer-package.mjs");
    const ctx = await fixture(t);
    const tar = createInstallerTar([setup]);
    if (kind === "traversal") {
      tar.fill(0, 0, 100);
      tar.write("../outside", 0);
    } else {
      tar.write("2", 156);
      tar.write("/tmp/outside", 157);
    }
    tar.fill(32, 148, 156);
    const sum = tar.subarray(0, 512).reduce((total, byte) => total + byte, 0);
    tar.write(sum.toString(8).padStart(6, "0") + "\0 ", 148, 8);
    const bytes = gzipSync(tar);
    ctx.env.BUNDLE = path.join(ctx.root, "bundle.tar.gz");
    await fs.writeFile(ctx.env.BUNDLE, bytes);
    const file = path.join(ctx.root, "install.sh");
    await fs.writeFile(
      file,
      renderOnlineInstaller({
        version: "1.2.3",
        sha256: createHash("sha256").update(bytes).digest("hex"),
      }),
    );
    await assert.rejects(
      exec("/bin/sh", [file], { env: ctx.env }),
      /Unsafe|links|special/,
    );
    await assert.rejects(fs.access(ctx.env.SETUP_LOG));
    await assert.rejects(fs.access(path.join(ctx.root, "outside")));
  });
}

for (const kind of ["truncated gzip", "sparse extension"]) {
  test(`online installer rejects checksum-valid ${kind} before setup`, async (t) => {
    const { createInstallerTar, renderOnlineInstaller } =
      await import("../../scripts/installer-package.mjs");
    const ctx = await fixture(t);
    let bytes;
    if (kind === "truncated gzip")
      bytes = gzipSync(createInstallerTar([setup])).subarray(0, -8);
    else {
      const record = (text) => {
        let size = text.length + 3;
        while (`${size} ${text}\n`.length !== size) size = `${size} ${text}\n`.length;
        return `${size} ${text}\n`;
      };
      const tar = createInstallerTar([
        {
          name: "a-pax",
          content: Buffer.from(
            record("GNU.sparse.map=0,1") + record("GNU.sparse.size=67108865"),
          ),
        },
        { name: "b-sparse", content: Buffer.from("x") },
        setup,
      ]);
      tar.write("x", 156);
      tar.fill(32, 148, 156);
      const sum = tar.subarray(0, 512).reduce((total, byte) => total + byte, 0);
      tar.write(sum.toString(8).padStart(6, "0") + "\0 ", 148, 8);
      bytes = gzipSync(tar);
    }
    ctx.env.BUNDLE = path.join(ctx.root, "bundle.tar.gz");
    await fs.writeFile(ctx.env.BUNDLE, bytes);
    const file = path.join(ctx.root, "install.sh");
    await fs.writeFile(
      file,
      renderOnlineInstaller({
        version: "1.2.3",
        sha256: createHash("sha256").update(bytes).digest("hex"),
      }),
    );
    await assert.rejects(
      exec("/bin/sh", [file], { env: ctx.env }),
      kind === "sparse extension" ? /[Uu]nsafe|[Uu]nsupported/ : /gzip|compressed/,
    );
    await assert.rejects(fs.access(ctx.env.SETUP_LOG));
  });
}

test("online expansion stops at the installer size limit before archive inspection", async (t) => {
  const { renderOnlineInstaller } = await import("../../scripts/installer-package.mjs");
  const ctx = await fixture(t);
  const bytes = gzipSync(Buffer.alloc(64 * 1024 * 1024 + 1));
  ctx.env.BUNDLE = path.join(ctx.root, "bundle.tar.gz");
  await fs.writeFile(ctx.env.BUNDLE, bytes);
  const file = path.join(ctx.root, "install.sh");
  await fs.writeFile(
    file,
    renderOnlineInstaller({
      version: "1.2.3",
      sha256: createHash("sha256").update(bytes).digest("hex"),
    }),
  );
  await assert.rejects(
    exec("/bin/sh", [file], { env: ctx.env }),
    /Expanded installer exceeds size limit/,
  );
  await assert.rejects(fs.access(ctx.env.SETUP_LOG));
});

// The setup signals its whole process group as Ctrl+C would; run detached so the
// group is the installer's own. Resolves with the exit code and signal.
function interrupted(ctx) {
  return new Promise((resolve, reject) => {
    const child = spawn("/bin/sh", [ctx.script], {
      detached: true,
      stdio: "ignore",
      env: ctx.env,
    });
    child.on("error", reject);
    child.on("close", (code, signal) => resolve({ code, signal }));
  });
}

test("online installer keeps the setup's status when the setup survives Ctrl+C", async (t) => {
  // As after a cancelled sudo at the key vault offer: the setup goes on and succeeds.
  const ctx = await script(t, [
    {
      ...setup,
      content: Buffer.from("trap : INT\nkill -INT 0\nsleep 0.2\nexit 0\n"),
    },
  ]);
  assert.deepEqual(await interrupted(ctx), { code: 0, signal: null });
});

test("online installer ends with status 130 when Ctrl+C ends the setup", async (t) => {
  const ctx = await script(t, [
    { ...setup, content: Buffer.from("kill -INT 0\nsleep 1\nexit 0\n") },
  ]);
  const result = await interrupted(ctx);
  assert.ok(
    result.code === 130 || result.signal === "SIGINT",
    `ended with ${JSON.stringify(result)}`,
  );
});

// Linux: a fake uname/id, an optional fake apt-get, and a systemd marker directory. The
// PATH holds only the fixture tools and links to the base tools, so that a real apt-get
// of the test machine can never be found.
async function linux(
  t,
  { machine = "x86_64", uid = "1000", apt = true, systemd = true } = {},
) {
  const ctx = await script(t, [setup]);
  const bin = path.join(ctx.root, "bin");
  const base = path.join(ctx.root, "base");
  await fs.mkdir(base);
  for (const name of [
    "mktemp",
    "rm",
    "wc",
    "shasum",
    "sha256sum",
    "awk",
    "gzip",
    "head",
    "od",
    "tar",
    "mkdir",
    "cp",
    "cat",
    "dirname",
  ]) {
    const found = await exec("/bin/sh", ["-c", `command -v ${name} || true`]);
    const target = found.stdout.trim();
    if (target.startsWith("/")) await fs.symlink(target, path.join(base, name));
  }
  const tool = (name, body) =>
    fs.writeFile(path.join(bin, name), `#!/bin/sh\n${body}\n`, { mode: 0o755 });
  await tool("uname", `case "$1" in -s) echo Linux;; -m) echo ${machine};; esac`);
  await tool("id", `echo ${uid}`);
  if (apt) await tool("apt-get", "exit 0");
  const marker = path.join(ctx.root, systemd ? "systemd" : "missing");
  if (systemd) await fs.mkdir(marker);
  ctx.env.PATH = `${bin}:${base}`;
  ctx.env.AGENTPIER_TEST_SYSTEMD_DIR = marker;
  return ctx;
}

for (const machine of ["x86_64", "aarch64"])
  test(`online installer accepts Linux ${machine} and runs setup`, async (t) => {
    const ctx = await linux(t, { machine });
    await assert.rejects(ctx.run(["--no-service"]), { code: 7 });
    assert.equal(await fs.readFile(ctx.env.SETUP_LOG, "utf8"), "--no-service\n");
  });

test("online installer refuses root on Linux before downloading", async (t) => {
  const ctx = await linux(t, { uid: "0" });
  await assert.rejects(ctx.run(), /Run setup as your normal user, without sudo\./);
  await assert.rejects(fs.access(ctx.env.CALLS));
});

test("online installer refuses an unsupported Linux architecture", async (t) => {
  const ctx = await linux(t, { machine: "armv7l" });
  await assert.rejects(ctx.run(), /Unsupported Linux architecture\./);
  await assert.rejects(fs.access(ctx.env.CALLS));
});

test("online installer refuses Linux without apt-get unless --skip-dependencies", async (t) => {
  const ctx = await linux(t, { apt: false });
  await assert.rejects(ctx.run(), (error) => {
    // Package names differ between distributions (Fedora: openssh-clients), so the
    // message names the programs, plus the optional libraries the toolchains load.
    assert.match(error.stderr, /tmux, Git and the OpenSSH client \(8\.9 or newer\)/);
    assert.match(error.stderr, /libgomp and libatomic/);
    assert.match(error.stderr, /--skip-dependencies/);
    return true;
  });
  await assert.rejects(fs.access(ctx.env.CALLS));
  await assert.rejects(ctx.run(["--skip-dependencies"]), { code: 7 });
  assert.equal(await fs.readFile(ctx.env.SETUP_LOG, "utf8"), "--skip-dependencies\n");
});

test("online installer refuses Linux without systemd unless --no-service", async (t) => {
  const ctx = await linux(t, { systemd: false });
  await assert.rejects(ctx.run(), (error) => {
    assert.match(error.stderr, /systemd/);
    assert.match(error.stderr, /--no-service/);
    return true;
  });
  await assert.rejects(fs.access(ctx.env.CALLS));
  await assert.rejects(ctx.run(["--no-service"]), { code: 7 });
});

test("online installer still refuses other systems", async (t) => {
  const ctx = await script(t, [setup]);
  await fs.writeFile(
    path.join(ctx.root, "bin/uname"),
    '#!/bin/sh\ncase "$1" in -s) echo FreeBSD;; -m) echo amd64;; esac\n',
  );
  await assert.rejects(ctx.run(), /Unsupported operating system\./);
  await assert.rejects(fs.access(ctx.env.CALLS));
});

// `curl … | sh`: the script arrives on standard input.
const terminalProbe = {
  name: "scripts/setup.sh",
  content: Buffer.from(
    '{ [ -t 0 ] && echo terminal || echo no-terminal; printf "%s\\n" "$@"; } > "$SETUP_LOG"\n',
  ),
  mode: 0o755,
};
const quote = (text) => `'${String(text).replaceAll("'", `'\\''`)}'`;
// Runs a shell command line with a pseudo-terminal as its terminal (util-linux and BSD
// `script` take the command differently; BSD `script` refuses a pipe as its own input).
const inTerminal = (command, env) =>
  new Promise((resolve, reject) => {
    const child = spawn(
      "script",
      process.platform === "darwin"
        ? ["-q", "/dev/null", "/bin/sh", "-c", command]
        : ["-qec", command, "/dev/null"],
      { env, stdio: "ignore" },
    );
    child.once("error", reject);
    child.once("close", (code) =>
      code === 0 ? resolve() : reject(Error(`script exited with ${code}`)),
    );
  });

test("a piped online installer runs the setup with its arguments", async (t) => {
  const ctx = await script(t, [terminalProbe]);
  await exec("/bin/sh", ["-c", `cat ${quote(ctx.script)} | /bin/sh -s -- --no-service`], {
    env: ctx.env,
  });
  assert.equal(
    await fs.readFile(ctx.env.SETUP_LOG, "utf8"),
    "no-terminal\n--no-service\n",
  );
});

test("a piped online installer gives the setup the terminal for its questions", async (t) => {
  const ctx = await script(t, [terminalProbe]);
  await inTerminal(`cat ${quote(ctx.script)} | /bin/sh -s -- --no-service`, ctx.env);
  assert.equal(await fs.readFile(ctx.env.SETUP_LOG, "utf8"), "terminal\n--no-service\n");
});

test("an online installer run from a file keeps the standard input it was given", async (t) => {
  const ctx = await script(t, [terminalProbe]);
  await inTerminal(`echo answer | /bin/sh ${quote(ctx.script)}`, ctx.env);
  assert.equal(await fs.readFile(ctx.env.SETUP_LOG, "utf8"), "no-terminal\n\n");
});

test("a piped online installer that stopped halfway executes nothing", async (t) => {
  const ctx = await script(t, [terminalProbe]);
  const content = await fs.readFile(ctx.script, "utf8");
  const lines = content.trimEnd().split("\n");
  const last = lines.at(-1);
  const head = `${lines.slice(0, -1).join("\n")}\n`;
  const cuts = [
    head,
    `${lines.slice(0, -2).join("\n")}\n`,
    `${lines.slice(0, Math.floor(lines.length / 2)).join("\n")}\n`,
    // Every cut inside the last line, the call of the installer.
    ...Array.from(
      { length: last.length - 1 },
      (_, index) => `${head}${last.slice(0, index + 1)}`,
    ),
  ];
  for (const [index, text] of cuts.entries()) {
    const cut = path.join(ctx.root, `cut-${index}.sh`);
    await fs.writeFile(cut, text);
    await exec("/bin/sh", ["-c", `cat ${quote(cut)} | /bin/sh; true`], {
      env: ctx.env,
    }).catch(() => {});
    await assert.rejects(fs.access(ctx.env.CALLS));
    await assert.rejects(fs.access(ctx.env.SETUP_LOG));
  }
});
