import test from "node:test";
import assert from "node:assert/strict";
import { installerArguments, resolveSetupOptions } from "../../scripts/setup-options.mjs";

const context = (overrides = {}) => ({
  home: "/Users/fixture",
  env: {},
  platform: "darwin",
  arch: "arm64",
  ...overrides,
});

test("setup options use macOS user defaults", () => {
  assert.deepEqual(resolveSetupOptions([], context()), {
    installRoot: "/Users/fixture/.local/share/agentpier-app",
    dataDir: "/Users/fixture/Library/Application Support/AgentPier",
    service: true,
    installDependencies: true,
    dependenciesOnly: false,
    resume: true,
  });
});

test("CLI paths override environment paths, which override home defaults", () => {
  const env = {
    AGENTPIER_INSTALL_ROOT: "/env/app",
    AGENTPIER_DATA_DIR: "/env/data",
  };
  assert.deepEqual(resolveSetupOptions([], context({ env })), {
    installRoot: "/env/app",
    dataDir: "/env/data",
    service: true,
    installDependencies: true,
    dependenciesOnly: false,
    resume: true,
  });
  assert.deepEqual(
    resolveSetupOptions(
      ["--install-root", "/cli/app", "--data-dir", "/cli/data"],
      context({ env }),
    ),
    {
      installRoot: "/cli/app",
      dataDir: "/cli/data",
      service: true,
      installDependencies: true,
      dependenciesOnly: false,
      resume: true,
    },
  );
});

test("setup switches service and dependency policies", () => {
  assert.deepEqual(
    resolveSetupOptions(["--no-service", "--skip-dependencies"], context()),
    {
      installRoot: "/Users/fixture/.local/share/agentpier-app",
      dataDir: "/Users/fixture/Library/Application Support/AgentPier",
      service: false,
      installDependencies: false,
      dependenciesOnly: false,
      resume: true,
    },
  );
  assert.equal(
    resolveSetupOptions(["--dependencies-only"], context()).dependenciesOnly,
    true,
  );
});

for (const [name, args, message] of [
  ["unknown options", ["--wat"], /Unknown setup option/],
  ["missing values", ["--data-dir"], /requires a value/],
  ["relative roots", ["--install-root", "relative"], /absolute/],
  ["relative data", ["--data-dir", "relative"], /absolute/],
  [
    "data equal to root",
    ["--install-root", "/place/app", "--data-dir", "/place/app"],
    /outside the install root/,
  ],
  [
    "data below root",
    ["--install-root", "/place/app", "--data-dir", "/place/app/data"],
    /outside the install root/,
  ],
  [
    "dependency-only path options",
    ["--dependencies-only", "--data-dir", "/place/data"],
    /cannot be combined/,
  ],
  [
    "dependency-only service options",
    ["--dependencies-only", "--no-service"],
    /cannot be combined/,
  ],
  [
    "dependency-only skip",
    ["--dependencies-only", "--skip-dependencies"],
    /cannot be combined/,
  ],
])
  test(`setup rejects ${name}`, () => {
    assert.throws(() => resolveSetupOptions(args, context()), message);
  });

test("setup rejects unsupported runtime platforms and architectures", () => {
  assert.throws(
    () => resolveSetupOptions([], context({ platform: "win32" })),
    /^Error: Unsupported operating system\.$/,
  );
  assert.throws(
    () => resolveSetupOptions([], context({ platform: "linux", arch: "ia32" })),
    /^Error: Unsupported Linux architecture\.$/,
  );
  assert.throws(() => resolveSetupOptions([], context({ arch: "mips" })), /architecture/);
});

test("setup rejects the filesystem root as an install root", () => {
  assert.throws(
    () =>
      resolveSetupOptions(["--install-root", "/", "--data-dir", "/tmp/data"], context()),
    /filesystem root/,
  );
});

test("installer arguments pin the first release while retaining setup defaults", () => {
  const args = installerArguments(resolveSetupOptions([], context()), "1.17.0");
  assert.deepEqual(args, [
    "--install-root",
    "/Users/fixture/.local/share/agentpier-app",
    "--data-dir",
    "/Users/fixture/Library/Application Support/AgentPier",
    "--resume",
    "--initial-channel",
    "https://github.com/Ranger-Marketing-Vertriebs-GmbH/agent-pier/releases/download/v1.17.0/",
    "--service",
  ]);
});

test("every optional component round-trips from the setup options to the installer arguments", () => {
  const flags = {
    "--with-assistants": "withAssistants",
    "--with-agent-browser": "withAgentBrowser",
    "--with-rea": "withRea",
    "--with-craft-anything": "withCraftAnything",
    "--with-hermes": "withHermes",
    "--with-android-devices": "withAndroidDevices",
  };
  const base = installerArguments(resolveSetupOptions([], context()), "1.17.0");
  for (const [flag, option] of Object.entries(flags)) {
    const options = resolveSetupOptions([flag], context());
    assert.equal(options[option], true, flag);
    assert.deepEqual(installerArguments(options, "1.17.0"), [...base, flag]);
    // Not combinable with the dependency repair.
    assert.throws(
      () => resolveSetupOptions(["--dependencies-only", flag], context()),
      /cannot be combined/,
    );
  }
  const all = resolveSetupOptions(Object.keys(flags), context());
  assert.deepEqual(installerArguments(all, "1.17.0"), [...base, ...Object.keys(flags)]);
  assert.equal("withAndroidDevices" in resolveSetupOptions([], context()), false);
});

test("dependency repair omits release, path, resume, and service arguments", () => {
  const options = resolveSetupOptions(
    ["--dependencies-only"],
    context({
      env: { AGENTPIER_INSTALL_ROOT: "relative", AGENTPIER_DATA_DIR: "also-relative" },
    }),
  );
  assert.deepEqual(installerArguments(options, "1.17.0"), ["--dependencies-only"]);
});

for (const ambiguous of ["/tmp/app/", "/tmp/./app", "/tmp/other/../app", "/tmp//app"])
  test(`setup rejects ambiguous path spelling ${ambiguous}`, () => {
    assert.throws(
      () => resolveSetupOptions(["--install-root", ambiguous], context()),
      /normalized absolute paths/,
    );
  });

for (const name of ["..data", "...", "..data/nested"]) {
  test(`setup rejects a child data directory named ${name}`, () => {
    assert.throws(
      () =>
        resolveSetupOptions(
          ["--install-root", "/place/app", "--data-dir", `/place/app/${name}`],
          context(),
        ),
      /outside the install root/,
    );
  });
}
for (const dataDir of ["/place", "/place/..data", "/place/app-other"]) {
  test(`setup accepts the external data directory ${dataDir}`, () => {
    assert.equal(
      resolveSetupOptions(
        ["--install-root", "/place/app", "--data-dir", dataDir],
        context(),
      ).dataDir,
      dataDir,
    );
  });
}
for (const version of [
  "",
  "undefined",
  "v1.17.0",
  "1.17.0/other",
  "1.17.0?download=bad",
]) {
  test(`installer arguments reject invalid version ${JSON.stringify(version)}`, () => {
    assert.throws(
      () => installerArguments(resolveSetupOptions([], context()), version),
      /Invalid installer version/,
    );
  });
}

const linux = (env = {}, arch = "x64") =>
  context({ home: "/home/u", env, platform: "linux", arch });

test("setup options use Linux user defaults on x64 and arm64", () => {
  for (const arch of ["x64", "arm64"]) {
    const options = resolveSetupOptions([], linux({}, arch));
    assert.equal(options.installRoot, "/home/u/.local/share/agentpier-app");
    assert.equal(options.dataDir, "/home/u/.local/share/agentpier");
  }
});

test("Linux data dir honours only an absolute XDG_DATA_HOME", () => {
  assert.equal(
    resolveSetupOptions([], linux({ XDG_DATA_HOME: "/x/data" })).dataDir,
    "/x/data/agentpier",
  );
  assert.equal(
    resolveSetupOptions([], linux({ XDG_DATA_HOME: "data" })).dataDir,
    "/home/u/.local/share/agentpier",
  );
  assert.equal(
    resolveSetupOptions([], linux({ XDG_DATA_HOME: "/x/data", AGENTPIER_DATA_DIR: "/d" }))
      .dataDir,
    "/d",
  );
});

test("XDG_DATA_HOME inside the install root is refused", () => {
  assert.throws(
    () =>
      resolveSetupOptions(
        [],
        linux({ XDG_DATA_HOME: "/home/u/.local/share/agentpier-app/d" }),
      ),
    /The data directory must be outside the install root\./,
  );
});

test("--port is validated and handed to the installer", () => {
  const options = resolveSetupOptions(["--port", "4381"], context());
  assert.equal(options.port, 4381);
  const args = installerArguments(options, "1.17.0");
  assert.deepEqual(args.slice(args.indexOf("--port"), args.indexOf("--port") + 2), [
    "--port",
    "4381",
  ]);
  assert.equal(
    installerArguments(resolveSetupOptions([], context()), "1.17.0").includes("--port"),
    false,
  );
  for (const value of [undefined, "80", "65536", "43x", "--no-service"])
    assert.throws(
      () =>
        resolveSetupOptions(
          value === undefined ? ["--port"] : ["--port", value],
          context(),
        ),
      /--port requires a port number from 1024 to 65535\./,
    );
});
