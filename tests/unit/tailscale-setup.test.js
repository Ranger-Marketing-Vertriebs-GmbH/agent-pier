import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { configureTailscale } from "../../scripts/tailscale.mjs";
import { updateStoredConfig } from "../../server/lib/config.js";

const status = {
  BackendState: "Running",
  Self: { UserID: 7, DNSName: "box.tail.ts.net." },
  User: { 7: { LoginName: "owner@example.com" } },
};

function fakeTailscale(calls) {
  return (args) => {
    calls.push(args);
    if (args.join(" ") === "status --json") return JSON.stringify(status);
    if (args.join(" ") === "serve status --json") return "{}";
    return "Available within your tailnet";
  };
}

async function withDataDir(fn) {
  const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), "agentpier-tailscale-"));
  try {
    return await fn(dataDir);
  } finally {
    fs.rmSync(dataDir, { recursive: true, force: true });
  }
}

const read = (dataDir) =>
  JSON.parse(fs.readFileSync(path.join(dataDir, "config.json"), "utf8"));

test("Tailscale setup keeps every other saved setting", () =>
  withDataDir(async (dataDir) => {
    const saved = {
      port: 4390,
      remoteUrl: "https://old.tail.ts.net:8443",
      ownerLogin: "old@example.com",
      network: { enabled: true, bind: "0.0.0.0", hosts: ["a.example"] },
      pipelines: { portRange: { start: 41000, end: 41999 } },
      files: { limits: { uploadBytes: 1024 } },
    };
    fs.writeFileSync(path.join(dataDir, "config.json"), JSON.stringify(saved));
    const calls = [];
    const url = await configureTailscale({
      config: { dataDir, port: 4390 },
      run: fakeTailscale(calls),
      log: () => {},
    });
    assert.equal(url, "https://box.tail.ts.net:8443");
    assert.deepEqual(read(dataDir), {
      ...saved,
      remoteUrl: "https://box.tail.ts.net:8443",
      ownerLogin: "owner@example.com",
    });
    assert.equal(fs.statSync(path.join(dataDir, "config.json")).mode & 0o777, 0o600);
    assert.deepEqual(calls.at(-1), [
      "serve",
      "--bg",
      "--https=8443",
      "http://127.0.0.1:4390",
    ]);
  }));

test("Tailscale setup creates the config file when none exists", () =>
  withDataDir(async (dataDir) => {
    await configureTailscale({
      config: { dataDir, port: 4380 },
      run: fakeTailscale([]),
      log: () => {},
    });
    assert.deepEqual(read(dataDir), {
      port: 4380,
      remoteUrl: "https://box.tail.ts.net:8443",
      ownerLogin: "owner@example.com",
    });
  }));

test("updateStoredConfig merges a patch into config.json privately", () =>
  withDataDir(async (dataDir) => {
    fs.writeFileSync(
      path.join(dataDir, "config.json"),
      JSON.stringify({ port: 4390, files: { limits: {} } }),
    );
    const next = updateStoredConfig(dataDir, { remoteUrl: "https://x" });
    assert.deepEqual(next, { port: 4390, files: { limits: {} }, remoteUrl: "https://x" });
    assert.deepEqual(read(dataDir), next);
    assert.equal(fs.statSync(path.join(dataDir, "config.json")).mode & 0o777, 0o600);
  }));

const previews = { enabled: true, portRangeStart: 41100, portRangeEnd: 41101 };
const writes = (calls) =>
  calls.filter((args) => args[0] === "serve" && args[1] !== "status");

test("Tailscale setup registers the preview range when previews are on", () =>
  withDataDir(async (dataDir) => {
    fs.writeFileSync(path.join(dataDir, "config.json"), JSON.stringify({ previews }));
    const calls = [];
    await configureTailscale({
      config: { dataDir, port: 4380 },
      run: fakeTailscale(calls),
      log: () => {},
    });
    assert.deepEqual(writes(calls), [
      ["serve", "--bg", "--https=8443", "http://127.0.0.1:4380"],
      ["serve", "--bg", "--https=41100", "http://127.0.0.1:42100"],
      ["serve", "--bg", "--https=41101", "http://127.0.0.1:42101"],
    ]);
    assert.deepEqual(read(dataDir).previews, previews);
  }));

test("Tailscale setup leaves previews alone when off or in network mode", async () => {
  for (const saved of [
    { previews: { ...previews, enabled: false } },
    { previews, network: { enabled: true, bind: "0.0.0.0", hosts: [] } },
  ])
    await withDataDir(async (dataDir) => {
      fs.writeFileSync(path.join(dataDir, "config.json"), JSON.stringify(saved));
      const calls = [];
      await configureTailscale({
        config: { dataDir, port: 4380 },
        run: fakeTailscale(calls),
        log: () => {},
      });
      assert.equal(writes(calls).length, 1);
    });
});

test("Tailscale setup prints the commands of slots it could not register", () =>
  withDataDir(async (dataDir) => {
    fs.writeFileSync(path.join(dataDir, "config.json"), JSON.stringify({ previews }));
    const lines = [];
    const run = fakeTailscale([]);
    await configureTailscale({
      config: { dataDir, port: 4380 },
      run: (args) => {
        if (args.includes("--https=41101")) throw new Error("denied");
        return run(args);
      },
      log: (line) => lines.push(line),
    });
    const text = lines.join("\n");
    assert.match(text, /41101.*denied/);
    assert.match(text, /tailscale serve --bg --https=41101 http:\/\/127\.0\.0\.1:42101/);
    assert.doesNotMatch(text, /--https=41100 /);
  }));

test("a failed tailscale call shows its output and login link and fails the command", async () => {
  const { tailscaleMain } = await import("../../scripts/tailscale.mjs");
  const failure = Object.assign(new Error("Command failed: tailscale serve --bg"), {
    cmd: "tailscale serve --bg --https=8443 http://127.0.0.1:4380",
    stdout:
      "Serve is not enabled on your tailnet.\nTo enable, visit:\n\n         https://login.tailscale.com/f/serve?node=abc\n",
    stderr: "",
  });
  const errors = [];
  const status = await tailscaleMain({
    configure: async () => {
      throw failure;
    },
    error: (text) => errors.push(text),
  });
  assert.equal(status, 1);
  assert.match(errors[0], /https:\/\/login\.tailscale\.com\/f\/serve\?node=abc/);
  assert.match(errors[0], /Serve is not enabled on your tailnet/);
  assert.doesNotMatch(errors[0], /^Command failed/);
});

test("a missing Tailscale CLI says it is not installed and fails the command", async () => {
  const { tailscaleMain } = await import("../../scripts/tailscale.mjs");
  const missing = Object.assign(new Error("spawn tailscale ENOENT"), {
    code: "ENOENT",
    stdout: "",
    stderr: "",
  });
  const errors = [];
  const status = await tailscaleMain({
    configure: async () => {
      throw missing;
    },
    error: (text) => errors.push(text),
  });
  assert.equal(status, 1);
  assert.match(errors[0], /Tailscale is not installed/);
  assert.doesNotMatch(errors[0], /ENOENT/);
});

test("a Tailscale that needs a login names the login link", () =>
  withDataDir(async (dataDir) => {
    const run = (args) =>
      args.join(" ") === "status --json"
        ? JSON.stringify({
            BackendState: "NeedsLogin",
            AuthURL: "https://login.tailscale.com/a/xyz",
          })
        : "{}";
    await assert.rejects(
      configureTailscale({ config: { dataDir, port: 4380 }, run, log: () => {} }),
      /https:\/\/login\.tailscale\.com\/a\/xyz/,
    );
  }));

test("a Tailscale without login and link says how to sign in", () =>
  withDataDir(async (dataDir) => {
    const run = () => JSON.stringify({ BackendState: "NeedsLogin", AuthURL: "" });
    await assert.rejects(
      configureTailscale({ config: { dataDir, port: 4380 }, run, log: () => {} }),
      /not connected\. Sign in with sudo tailscale up/,
    );
  }));

test("a successful setup exits with status 0", async () => {
  const { tailscaleMain } = await import("../../scripts/tailscale.mjs");
  assert.equal(await tailscaleMain({ configure: async () => "https://x" }), 0);
});
