import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { renderLaunchDaemon, renderSystemdUnit } from "../../scripts/vault-service.mjs";

const awkward = [
  "/opt/with space/node",
  "/opt/it's/node",
  '/opt/dq"/node',
  "/opt/back\\slash/node",
  "/opt/$HOME/node",
  "/opt/100%/node",
  "/opt/a&b<c>/node",
];

const options = (node) => ({
  node,
  main: `${path.dirname(node)}/vault/main.mjs`,
  enrollment: "/etc/agentpier-vault/enrolled.json",
  state: "/var/db/agentpier-vault",
  runDir: "/var/run/agentpier-vault",
  user: "_agentpier-vault",
});

test("the launch daemon runs the vault as a system service without a UserName", () => {
  const plist = renderLaunchDaemon(options("/Library/x/bin/node"));
  assert.match(plist, /<key>Label<\/key><string>dev.agentpier.vault<\/string>/);
  assert.match(plist, /<key>RunAtLoad<\/key><true\/>/);
  assert.match(plist, /<key>KeepAlive<\/key><true\/>/);
  assert.match(plist, /<key>ThrottleInterval<\/key><integer>5<\/integer>/);
  assert.match(plist, /<key>Umask<\/key><integer>63<\/integer>/);
  assert.doesNotMatch(plist, /UserName/);
  assert.match(plist, /<key>PATH<\/key><string>\/usr\/bin:\/bin:\/usr\/sbin:\/sbin</);
  assert.equal((plist.match(/\/var\/log\/dev.agentpier.vault.log/g) ?? []).length, 2);
  const args = [
    "/Library/x/bin/node",
    "/Library/x/bin/vault/main.mjs",
    "--enrollment",
    "/etc/agentpier-vault/enrolled.json",
    "--state",
    "/var/db/agentpier-vault",
    "--run-dir",
    "/var/run/agentpier-vault",
    "--user",
    "_agentpier-vault",
  ];
  assert.ok(
    plist.includes(`<array>${args.map((a) => `<string>${a}</string>`).join("")}</array>`),
  );
});

test("the plist escapes awkward paths and stays well-formed", (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "apv-plist-"));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  for (const [index, node] of awkward.entries()) {
    const plist = renderLaunchDaemon(options(node));
    assert.doesNotMatch(plist, /&(?!(lt|gt|amp|quot|apos);)/);
    if (/[<>&'"]/.test(node)) assert.ok(!plist.includes(`<string>${node}</string>`));
    if (process.platform === "darwin") {
      const file = path.join(dir, `${index}.plist`);
      fs.writeFileSync(file, plist);
      execFileSync("plutil", ["-lint", file]);
    }
  }
});

test("the systemd unit sets the hardening options and no user", () => {
  const unit = renderSystemdUnit(options("/usr/local/libexec/agentpier-vault/bin/node"));
  assert.match(unit, /^Description=AgentPier key vault$/m);
  assert.match(unit, /^After=local-fs.target$/m);
  assert.match(unit, /^Type=exec$/m);
  assert.match(unit, /^Restart=always$/m);
  assert.match(unit, /^RestartSec=2$/m);
  assert.match(unit, /^Environment=PATH=\/usr\/bin:\/bin:\/usr\/sbin:\/sbin$/m);
  assert.match(unit, /^UMask=0077$/m);
  assert.match(unit, /^NoNewPrivileges=yes$/m);
  assert.match(unit, /^ProtectHome=yes$/m);
  assert.match(unit, /^PrivateTmp=yes$/m);
  assert.match(unit, /^ProtectSystem=full$/m);
  assert.match(unit, /^WantedBy=multi-user.target$/m);
  assert.doesNotMatch(
    unit,
    /^(User|DynamicUser|RuntimeDirectory|CapabilityBoundingSet)=/m,
  );
  assert.match(
    unit,
    /^ExecStart=:"\/usr\/local\/libexec\/agentpier-vault\/bin\/node" "\/usr\/local\/libexec\/agentpier-vault\/bin\/vault\/main.mjs" "--enrollment" "\/etc\/agentpier-vault\/enrolled.json" "--state" "\/var\/db\/agentpier-vault" "--run-dir" "\/var\/run\/agentpier-vault" "--user" "_agentpier-vault"$/m,
  );
});

test("the systemd unit keeps awkward paths literal", () => {
  const unit = renderSystemdUnit({
    ...options("/opt/node $money%/node"),
    main: '/tmp/quote " $HOME %n \\ trailing /main.mjs',
  });
  assert.ok(
    unit.includes(
      'ExecStart=:"/opt/node $money%%/node" "/tmp/quote \\" $HOME %%n \\\\ trailing /main.mjs"',
    ),
  );
  for (const node of awkward) {
    const text = renderSystemdUnit(options(node));
    assert.match(text, /^ExecStart=:"/m);
    assert.equal(text.split("\n").filter((l) => l.startsWith("ExecStart=")).length, 1);
  }
  for (const key of ["node", "main", "enrollment", "state", "runDir", "user"])
    assert.throws(
      () => renderSystemdUnit({ ...options("/node"), [key]: "/bad\nExecStart=/evil" }),
      /Ungültig/,
    );
  assert.throws(() => renderSystemdUnit({ ...options("/node"), node: "relative/node" }));
});

test("the unit passes systemd-analyze verify when it is available", (t) => {
  const have = spawnSync("systemd-analyze", ["--version"], { stdio: "ignore" });
  if (have.error) return t.skip("systemd-analyze is not installed");
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "apv-unit-"));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const file = path.join(dir, "dev.agentpier.vault.service");
  fs.writeFileSync(file, renderSystemdUnit(options("/bin/true")));
  const result = spawnSync("systemd-analyze", ["verify", file], { encoding: "utf8" });
  assert.doesNotMatch(result.stderr, /Unknown|Invalid|Failed to parse/i);
});

test("both renderers refuse a missing or odd service user", () => {
  for (const user of [undefined, "", "a b", "-x", "a\nb", 5, 'a"b']) {
    assert.throws(() => renderLaunchDaemon({ ...options("/node"), user }), /Ungültig/);
    assert.throws(() => renderSystemdUnit({ ...options("/node"), user }), /Ungültig/);
  }
});

test("the units leave outbound TCP to the vault", () => {
  const opts = options("/usr/local/libexec/agentpier-vault/bin/node");
  for (const text of [renderSystemdUnit(opts)])
    for (const option of ["RestrictAddressFamilies", "IPAddressDeny", "PrivateNetwork"])
      assert.ok(!text.includes(option));
});
