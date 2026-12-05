import test from "node:test";
import assert from "node:assert/strict";
import {
  ensureLinger,
  linuxClosingNotes,
  prepareLinuxService,
} from "../../scripts/linux-linger.mjs";

// A fake command runner: `answers` maps "command first-arg" to a function returning
// stdout or throwing.
function runner(answers) {
  const calls = [];
  const run = async (command, args) => {
    calls.push([command, ...args].join(" "));
    const answer = answers[`${command} ${args[0]}`];
    if (!answer) throw Object.assign(Error(`unexpected ${command}`), { status: 1 });
    return { stdout: answer() };
  };
  return { run, calls };
}
const silent = () => {};

test("lingering already on asks for no sudo at all", async () => {
  const fake = runner({ "loginctl show-user": () => "Linger=yes\n" });
  assert.deepEqual(await ensureLinger({ user: "u", run: fake.run, notify: silent }), {
    status: "already",
    command: "sudo loginctl enable-linger u",
  });
  assert.deepEqual(fake.calls, ["loginctl show-user u -p Linger"]);
});

for (const interactive of [true, false])
  test(`lingering is enabled with ${interactive ? "sudo" : "sudo -n"}`, async () => {
    let linger = "no";
    const fake = runner({
      "loginctl show-user": () => `Linger=${linger}\n`,
      [`sudo ${interactive ? "loginctl" : "-n"}`]: () => {
        linger = "yes";
        return "";
      },
    });
    const result = await ensureLinger({
      user: "u",
      interactive,
      run: fake.run,
      notify: silent,
    });
    assert.equal(result.status, "enabled");
    assert.equal(
      fake.calls[1],
      `sudo ${interactive ? "" : "-n "}loginctl enable-linger u`,
    );
  });

test("a user unknown to logind is enabled too", async () => {
  let known = false;
  const fake = runner({
    "loginctl show-user": () => {
      if (!known) throw Object.assign(Error("not logged in"), { status: 1 });
      return "Linger=yes\n";
    },
    "sudo -n": () => {
      known = true;
      return "";
    },
  });
  const result = await ensureLinger({
    user: "u",
    interactive: false,
    run: fake.run,
    notify: silent,
  });
  assert.equal(result.status, "enabled");
});

test("a refused sudo is reported, not thrown", async () => {
  const fake = runner({ "loginctl show-user": () => "Linger=no\n" });
  const result = await ensureLinger({ user: "u", run: fake.run, notify: silent });
  assert.deepEqual(result, {
    status: "refused",
    command: "sudo loginctl enable-linger u",
  });
});

test("a missing loginctl is unavailable", async () => {
  const run = async () => {
    throw Object.assign(Error("spawn loginctl ENOENT"), { code: "ENOENT" });
  };
  assert.equal(
    (await ensureLinger({ user: "u", run, notify: silent })).status,
    "unavailable",
  );
});

for (const user of ["-u", "a b", "", undefined])
  test(`an unsafe user name ${JSON.stringify(user)} is never passed to a command`, async () => {
    const fake = runner({});
    assert.equal(
      (await ensureLinger({ user, run: fake.run, notify: silent })).status,
      "refused",
    );
    assert.deepEqual(fake.calls, []);
  });

test("the service step finds the user manager through its runtime directory", async () => {
  const env = {};
  const fake = runner({
    "loginctl show-user": () => "Linger=yes\n",
    "systemctl --user": () => {
      if (!env.XDG_RUNTIME_DIR) throw Error("no bus");
      return "255\n";
    },
  });
  const linger = await prepareLinuxService({
    user: "u",
    uid: 1000,
    run: fake.run,
    env,
    exists: (file) => file === "/run/user/1000",
    sleep: async () => {},
  });
  assert.equal(linger.status, "already");
  assert.equal(env.XDG_RUNTIME_DIR, "/run/user/1000");
});

test("an unreachable user manager fails with the log-in-and-rerun hint", async () => {
  const fake = runner({ "loginctl show-user": () => "Linger=yes\n" });
  const sleeps = [];
  await assert.rejects(
    prepareLinuxService({
      user: "u",
      uid: 1000,
      run: fake.run,
      env: {},
      exists: () => false,
      sleep: async (ms) => sleeps.push(ms),
      attempts: 3,
    }),
    /Allow lingering \(sudo loginctl enable-linger u\) and rerun the installer, or log in directly as u \(SSH or console\)/,
  );
  assert.equal(sleeps.length, 2);
});

const done = (status) => ({
  serviceInstalled: true,
  linger: { status, command: "sudo loginctl enable-linger u" },
});

test("closing notes name the URL and boot start", () => {
  for (const status of ["already", "enabled"])
    assert.deepEqual(linuxClosingNotes(done(status), { DISPLAY: ":0" }), [
      "AgentPier is running at http://127.0.0.1:4380.",
      "AgentPier starts at boot without a login.",
    ]);
});

test("closing notes give the exact lingering command when it is off", () => {
  for (const status of ["refused", "unavailable"]) {
    const [, line] = linuxClosingNotes(done(status), { WAYLAND_DISPLAY: "wayland-0" });
    assert.equal(
      line,
      "AgentPier runs only while u is logged in. To start it at boot without a login, run: sudo loginctl enable-linger u",
    );
  }
});

test("closing notes explain remote access only without a graphical session", () => {
  const headless = linuxClosingNotes(done("enabled"), {});
  assert.equal(headless.length, 3);
  // The tunnel is a command to copy on the other device: it names the user to log in as.
  assert.match(headless[2], /\(ssh -L 4380:127\.0\.0\.1:4380 u@<this server>\)/);
  assert.match(headless[2], /Tailscale/);
  assert.match(headless[2], /setup code/);
  assert.match(headless[2], /docs\/login\.md/);
  assert.equal(linuxClosingNotes(done("enabled"), { DISPLAY: ":1" }).length, 2);
  assert.deepEqual(linuxClosingNotes({ serviceInstalled: false }, {}), []);
});

test("closing notes use the chosen port in the URL and the tunnel", () => {
  const [url, , tunnel] = linuxClosingNotes({ ...done("enabled"), port: 4381 }, {});
  assert.equal(url, "AgentPier is running at http://127.0.0.1:4381.");
  assert.match(tunnel, /\(ssh -L 4381:127\.0\.0\.1:4381 u@<this server>\)/);
});

test("a terminal on stderr lets sudo ask, as in curl … | sh", async (t) => {
  // Piped into sh, stdin is the download, but sudo reads the password from the
  // terminal; the port question already asks there, so lingering must not use sudo -n.
  const saved = [process.stdin.isTTY, process.stderr.isTTY];
  process.stdin.isTTY = false;
  process.stderr.isTTY = true;
  t.after(() => {
    [process.stdin.isTTY, process.stderr.isTTY] = saved;
  });
  const fake = runner({
    "loginctl show-user": () => "Linger=no\n",
    "sudo loginctl": () => "",
  });
  await ensureLinger({ user: "u", run: fake.run, notify: silent });
  assert.equal(fake.calls[1], "sudo loginctl enable-linger u");
});
