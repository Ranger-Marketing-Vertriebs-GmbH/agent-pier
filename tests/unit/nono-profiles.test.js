import test from "node:test";
import assert from "node:assert/strict";
import {
  parseSandboxProfiles,
  profileProxy,
  readSandboxProfiles,
  refusedProfiles,
  sandboxProfilesInTime,
} from "../../server/features/nono/nono-profiles.js";

// Captured verbatim from `nono profile list --silent` (nono 0.77.0). The
// `opencode` row is a real parse failure nono reports inline; it must not
// appear in the parsed sandbox profile list.
const REAL_NONO_OUTPUT =
  "nono profile: 23 profiles\n" +
  "\n" +
  "  Built-in:\n" +
  "    bun-dev          Bun runtime development profile            extends default\n" +
  "    default          Default conservative base profile          \n" +
  "    go-dev           Go SDK development profile with GOPATH and module support extends default\n" +
  "    java-dev         Java SDK development profile with SDKMAN, Maven, and Gradle support extends default\n" +
  "    linux-host-compat Linux compatibility profile for host runtime, sysfs, and temp access extends default\n" +
  "    mise-dev         Mise: dev tools, env vars, task runner     extends default\n" +
  "    node-dev         Node.js SDK development profile with nvm, fnm, pnpm, and npm support extends default\n" +
  "    python-dev       Python SDK development profile with pyenv, conda, and pip support extends default\n" +
  "    rust-dev         Rust SDK development profile with cargo and rustup support extends default\n" +
  "\n" +
  "  Packages:\n" +
  "    agy              Runtime-discovered path additions for agy  from nolabs-ai/antigravity\n" +
  "    antigravity      Runtime-discovered path additions for agy  from nolabs-ai/antigravity\n" +
  "    claude           Anthropic Claude Code CLI agent (registry-managed) from nolabs-ai/claude\n" +
  "    claude-code      Anthropic Claude Code CLI agent (registry-managed) from nolabs-ai/claude\n" +
  "\n" +
  "  User (/Users/chja/.config/nono/profiles):\n" +
  "    agy-default                                                 extends nolabs-ai/antigravity\n" +
  "    agy-kscan-isps   Profile for ISPS monorepo                  extends agy-default\n" +
  "    agy-kscan-library Profile for SIT Shared Library             extends agy-default\n" +
  "    cc-kscan-isps    Profile for ISPS monorepo                  extends claude-default\n" +
  "    cc-kscan-library Profile for SIT Shared Library             extends claude-default\n" +
  "    claude-default                                              extends nolabs-ai/claude\n" +
  "    opencode         [error: Profile parse error: unknown field `model`, expected one of " +
  "`$schema`, `extends`, `meta`, `security`, `groups`, `commands`, `filesystem`, `network`, " +
  "`diagnostics`, `linux`, `env_credentials`, `environment`, `command_policies`, " +
  "`credential_capture`, `credential_providers`, `credential_routes`, `workdir`, `hooks`, " +
  "`session_hooks`, `rollback`, `open_urls`, `allow_launch_services`, `allow_gpu`, " +
  "`allow_parent_of_protected`, `interactive`, `skipdirs`, `packs`, `binary`, `command_args`, " +
  "`unsafe_macos_seatbelt_rules`, `platform_overrides` on line 1 column 1]\n" +
  "    opencode-default                                            extends nolabs-ai/opencode\n" +
  "    opencode-kscan-isps Profile for ISPS monorepo                  extends opencode-default\n" +
  "    opencode-kscan-library Profile for SIT Shared Library             extends opencode-default\n";

test("parseSandboxProfiles reads real nono output, dropping the summary line, headings, and a failed sandbox profile", () => {
  assert.deepEqual(parseSandboxProfiles(REAL_NONO_OUTPUT), [
    "bun-dev",
    "default",
    "go-dev",
    "java-dev",
    "linux-host-compat",
    "mise-dev",
    "node-dev",
    "python-dev",
    "rust-dev",
    "agy",
    "antigravity",
    "claude",
    "claude-code",
    "agy-default",
    "agy-kscan-isps",
    "agy-kscan-library",
    "cc-kscan-isps",
    "cc-kscan-library",
    "claude-default",
    "opencode-default",
    "opencode-kscan-isps",
    "opencode-kscan-library",
  ]);
  const names = parseSandboxProfiles(REAL_NONO_OUTPUT);
  assert.ok(
    !names.includes("opencode"),
    "a sandbox profile nono failed to parse must be excluded",
  );
  assert.ok(names.includes("opencode-default"));
});

test("parseSandboxProfiles reads a heading-and-blank-line row and drops the heading and the blank line", () => {
  const output =
    "  Built-in:\n\n    bun-dev          Bun runtime development profile            extends default\n";
  assert.deepEqual(parseSandboxProfiles(output), ["bun-dev"]);
});

test("parseSandboxProfiles removes duplicates but keeps order", () => {
  const output =
    "    opencode-default                                            extends nolabs-ai/opencode\n" +
    "    claude-default                                              extends nolabs-ai/claude\n" +
    "    opencode-default                                            extends nolabs-ai/opencode\n";
  assert.deepEqual(parseSandboxProfiles(output), ["opencode-default", "claude-default"]);
});

test("readSandboxProfiles returns an empty list when nono fails", async () => {
  const profiles = await readSandboxProfiles({
    executable: "/nonexistent/nono",
    run: async () => {
      throw new Error("spawn failed");
    },
  });
  assert.deepEqual(profiles, []);
});

test("readSandboxProfiles passes the profile list arguments", async () => {
  const calls = [];
  const profiles = await readSandboxProfiles({
    executable: "/opt/homebrew/bin/nono",
    run: async (executable, args) => {
      calls.push([executable, args]);
      return "    claude-default                                              extends nolabs-ai/claude\n";
    },
  });
  assert.deepEqual(profiles, ["claude-default"]);
  assert.deepEqual(calls, [["/opt/homebrew/bin/nono", ["profile", "list", "--silent"]]]);
});

// What `nono profile show <name> --json` prints about the network (0.79.0 to 0.84.0).
const network = (settings = {}) => ({
  block: false,
  network_profile: null,
  allow_domain: [],
  credentials: [],
  open_port: [],
  listen_port: [],
  no_proxy: [],
  upstream_proxy: null,
  upstream_bypass: [],
  ...settings,
});
/** A nono of `version` that knows `profiles`; every call is kept in `calls`. */
function stubNono(version, profiles, calls = []) {
  return async (executable, args, options) => {
    calls.push([executable, args, options.env]);
    if (args[0] === "--version") return `nono ${version}\n`;
    assert.deepEqual([args[0], args[1]], ["profile", "show"], "only read, never started");
    const settings = profiles[args[2]];
    if (settings instanceof Error) throw settings;
    return JSON.stringify({ name: args[2], network: network(settings) });
  };
}

test("a list that comes too late is told from an empty one", async () => {
  const late = Object.assign(Error("timed out"), { killed: true });
  const asked = [];
  const ask = (answers) =>
    sandboxProfilesInTime({
      executable: "n",
      timeouts: [1, 2],
      run: async (_executable, _args, { timeout }) => {
        asked.push(timeout);
        const answer = answers.shift();
        if (answer instanceof Error) throw answer;
        return answer;
      },
    });
  const row = "    strict  Strict profile\n";
  assert.deepEqual(await ask([late, row]), ["strict"]);
  assert.equal(await ask([late, late]), null);
  assert.deepEqual(await ask([Error("spawn failed")]), []);
  assert.deepEqual(asked, [1, 2, 1, 2, 1]);
});

test("a profile that needs nono's proxy is known from its settings and nono's version", async () => {
  const profiles = {
    default: {},
    "node-dev": { network_profile: "developer" },
    hosts: { allow_domain: ["example.com"], block: true },
    login: { credentials: ["openai"] },
    company: { upstream_proxy: "127.0.0.1:3128", allow_domain: ["example.com"] },
    empty: { upstream_proxy: "" },
    ports: { open_port: [4000], listen_port: [1], upstream_bypass: ["a"], block: true },
  };
  const ask = async (version) => {
    const run = stubNono(version, profiles);
    const answers = {};
    for (const profile of Object.keys(profiles)) {
      const { answer, settings } = await profileProxy({ executable: "n", profile, run });
      assert.equal(answer, settings.length ? "refused" : "starts");
      answers[profile] = settings.join();
    }
    return answers;
  };
  // Measured with every release from 0.79.0 to 0.84.0, on macOS and Linux.
  const before = {
    default: "",
    "node-dev": "",
    hosts: "",
    login: "",
    company: "upstream_proxy",
    empty: "upstream_proxy",
    ports: "",
  };
  const since = {
    ...before,
    "node-dev": "network_profile",
    hosts: "allow_domain",
    login: "credentials",
    company: "allow_domain,upstream_proxy",
  };
  assert.deepEqual(await ask("0.79.0"), before);
  assert.deepEqual(await ask("0.82.0"), before);
  assert.deepEqual(await ask("0.83.0"), since);
  assert.deepEqual(await ask("0.84.0"), since);
  // A version nobody can read: only what every version refuses.
  assert.deepEqual(await ask("from source"), before);
});

test("reading a profile starts nothing and uses the environment of the launch", async () => {
  const calls = [];
  const run = stubNono("0.84.0", { default: {} }, calls);
  const env = { HOME: "/h" };
  await profileProxy({ executable: "/bin/nono", profile: "default", env, run });
  assert.deepEqual(calls, [
    ["/bin/nono", ["--version"], env],
    ["/bin/nono", ["profile", "show", "default", "--json", "--silent"], env],
  ]);
});

test("no answer in time is told from an answer nobody can read", async () => {
  const late = Object.assign(Error("timed out"), { killed: true });
  const ask = (failure, timeouts) => {
    const calls = [];
    const run = stubNono("0.84.0", { x: failure }, calls);
    return profileProxy({ executable: "n", profile: "x", run, timeouts }).then(
      ({ answer }) => [answer, calls.filter(([, args]) => args[0] === "profile").length],
    );
  };
  assert.deepEqual(await ask(late, [1, 2]), ["silent", 2]);
  // Any other failure is left to the launch, which says itself what is wrong.
  assert.deepEqual(await ask(Error("nono: Profile not found"), [1, 2]), ["unknown", 1]);
});

test("the list of refused profiles asks for nono's version once", async () => {
  const calls = [];
  const late = Object.assign(Error("timed out"), { killed: true });
  const run = stubNono(
    "0.84.0",
    { default: {}, "node-dev": { network_profile: "developer" }, slow: late },
    calls,
  );
  const profiles = ["default", "node-dev", "slow"];
  assert.deepEqual(await refusedProfiles({ executable: "n", profiles, run }), [
    "node-dev",
  ]);
  assert.equal(calls.filter(([, args]) => args[0] === "--version").length, 1);
});
