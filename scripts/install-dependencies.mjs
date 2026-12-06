import { execFile, spawn } from "node:child_process";
import { promisify } from "node:util";
import { fileURLToPath } from "node:url";
import { hostEnvironment } from "../server/lib/host-environment.js";
import {
  parseOpenSshVersion,
  supportsSessionBind,
} from "../server/features/ssh/ssh-openssh-version.js";

const execute = promisify(execFile);
// Package managers need the terminal for sudo passwords and installation progress.
function installCommand(command, args, options) {
  return new Promise((resolve, reject) => {
    const child = spawn(command, args, { ...options, stdio: "inherit" });
    child.once("error", reject);
    child.once("close", (code) => {
      if (code === 0) resolve();
      else
        reject(Error(`${command} failed. Check the package manager output and retry.`));
    });
  });
}

// Coding sessions reach SSH hosts only through their own SSH agent, which needs the
// session-bind extension OpenSSH clients send since 8.9. There is no fallback.
const packages = {
  darwin: { tmux: "tmux", git: "git", ssh: "openssh" },
  linux: { tmux: "tmux", git: "git", ssh: "openssh-client" },
};
const versionArgs = { tmux: ["-V"], git: ["--version"], ssh: ["-V"] };
// The llama.cpp server behind the agents' semantic memory search (OpenClaw's local
// embeddings, docs/assistant-gateway.md) is built with OpenMP, whose runtime a
// minimal Debian or Ubuntu lacks. It is optional: AgentPier runs without it and the
// setting then names the missing library, so it never fails an installation.
//
// The Android emulator needs two X11 client libraries even without a window (the
// second is loaded late, so `ldd` does not name it). They are looked for only where
// Android devices are wanted (`when: "androidDevices"`, on x64, the only Linux the
// emulator is built for): a headless server that never asked gets no X libraries.
const optionalLibraries = {
  linux: [
    {
      file: "libgomp.so.1",
      package: "libgomp1",
      dnf: "libgomp",
      purpose: "the agents' semantic memory search",
      when: "always",
    },
    // The pinned Node.js 26 toolchain (MCP packages, the OpenClaw runtime) loads
    // libatomic.so.1, which a fresh Ubuntu 24.04 server lacks.
    {
      file: "libatomic.so.1",
      package: "libatomic1",
      dnf: "libatomic",
      purpose: "the Node.js toolchain of MCP packages and assistants",
      when: "always",
    },
    {
      file: "libX11.so.6",
      package: "libx11-6",
      dnf: "libX11",
      purpose: "Android devices",
      when: "androidDevices",
      arch: "x64",
    },
    {
      file: "libX11-xcb.so.1",
      package: "libx11-xcb1",
      dnf: "libX11-xcb",
      purpose: "Android devices",
      when: "androidDevices",
      arch: "x64",
    },
  ],
};

/**
 * The packages of optional shared libraries this Linux host lacks, read from the
 * dynamic linker's cache. A listing that cannot be read means unknown: nothing is
 * installed on a guess. `optional.androidDevices` adds the Android emulator's
 * libraries on `arch` x64.
 */
export async function missingLibraryPackages(platform, probe, options) {
  return (await missingLibraries(platform, probe, options)).map((l) => l.package);
}

async function missingLibraries(
  platform,
  probe,
  { optional = {}, arch = process.arch } = {},
) {
  const libraries = optionalLibraries[platform]?.filter(
    (library) =>
      (library.when === "always" || optional[library.when] === true) &&
      (!library.arch || library.arch === arch),
  );
  if (!libraries?.length) return [];
  let listing;
  try {
    listing = String((await probe("ldconfig", ["-p"]))?.stdout ?? "");
  } catch {
    return [];
  }
  if (!/\.so\b/.test(listing)) return [];
  return libraries.filter(({ file }) => !listing.includes(file));
}

/**
 * `ssh -V` (it prints to stderr): `missing` when it does not run, otherwise the OpenSSH
 * version, or an Error when it is not OpenSSH 8.9 or newer.
 */
export async function checkOpenSsh(probe) {
  let output;
  try {
    output = await probe("ssh", versionArgs.ssh);
  } catch {
    return "missing";
  }
  const text = `${output?.stderr ?? ""}\n${output?.stdout ?? ""}`;
  const version = parseOpenSshVersion(text);
  if (!version)
    return Error(
      "AgentPier needs OpenSSH 8.9 or newer, but ssh -V does not report an OpenSSH version. Install the OpenSSH client and make it the ssh on PATH, then retry.",
    );
  if (!supportsSessionBind(version))
    return Error(
      `AgentPier needs OpenSSH 8.9 or newer; this computer has OpenSSH ${version.major}.${version.minor}. Update the OpenSSH client (for example Ubuntu 22.04 or Debian 12 and newer ship 8.9 or later), then retry.`,
    );
  return version;
}

/**
 * Names the optional libraries the owner should install: one line per purpose, with
 * the dnf package names where dnf is the package manager (Fedora, RHEL).
 */
async function adviseOptional(libraries, probe) {
  let dnf = false;
  try {
    await probe("apt-get", ["--version"]);
  } catch {
    try {
      await probe("dnf", ["--version"]);
      dnf = true;
    } catch {
      /* Another package manager: the Debian names still identify the libraries. */
    }
  }
  for (const purpose of new Set(libraries.map((library) => library.purpose))) {
    const wanted = libraries.filter((library) => library.purpose === purpose);
    console.error(
      dnf
        ? `Optional: sudo dnf install ${wanted.map((l) => l.dnf).join(" ")} for ${purpose}.`
        : `Optional: install ${wanted.map((l) => l.package).join(", ")} for ${purpose}.`,
    );
  }
}

/** Installs optional library packages; resolves the packages it installed. */
async function installOptional(libraries, { probe, installRun, uid, interactive, env }) {
  const command = uid === 0 ? "apt-get" : "sudo";
  const prefix = uid === 0 ? [] : [...(interactive ? [] : ["-n"]), "apt-get"];
  try {
    await probe("apt-get", ["--version"]);
    await installRun(
      command,
      [...prefix, "install", "-y", ...libraries.map((library) => library.package)],
      { env, timeout: 600000 },
    );
    return libraries.map((library) => library.package);
  } catch {
    // One line per purpose, so the owner sees what each package is for.
    await adviseOptional(libraries, probe);
    return [];
  }
}

export async function ensureDependencies({
  install = true,
  platform = process.platform,
  run = execute,
  installRun = run === execute ? installCommand : run,
  env = process.env,
  uid = process.getuid?.(),
  interactive = Boolean(process.stdin.isTTY),
  arch = process.arch,
  // `androidDevices`: also the libraries of the Android emulator.
  optional = {},
} = {}) {
  const runtimeEnv = hostEnvironment(env, platform);
  const probe = (command, args) => run(command, args, { env: runtimeEnv, timeout: 3000 });
  const missing = [];
  for (const tool of ["tmux", "git"]) {
    try {
      await probe(tool, versionArgs[tool]);
    } catch {
      missing.push(tool);
    }
  }
  // An old OpenSSH is refused before anything is installed: no package manager
  // step here replaces the distribution's client.
  const openssh = await checkOpenSsh(probe);
  if (openssh instanceof Error) throw openssh;
  if (openssh === "missing") missing.push("ssh");
  const libraries = await missingLibraries(platform, probe, { optional, arch });
  if (!missing.length) {
    // Only an optional library is missing: installed when packages may be installed
    // and apt-get is there; a refusal (no sudo) is no error.
    // With --skip-dependencies they are named, not installed.
    if (!install && libraries.length) await adviseOptional(libraries, probe);
    const installed =
      install && libraries.length
        ? await installOptional(libraries, {
            probe,
            installRun,
            uid,
            interactive,
            env: runtimeEnv,
          })
        : [];
    return { installed, env: runtimeEnv };
  }
  const names = (platformPackages) =>
    missing.map((tool) => platformPackages?.[tool] ?? tool);
  if (!install)
    throw Error(
      `Missing ${missing.join(", ")}. Install them with your package manager and run the installer again; on macOS or with apt-get the installer can install them itself when run without --skip-dependencies.`,
    );
  const options = { env: runtimeEnv, timeout: 600000 };
  if (platform === "darwin") {
    try {
      await probe("brew", ["--version"]);
    } catch {
      await installRun(
        "/bin/sh",
        [fileURLToPath(new URL("./install-homebrew.sh", import.meta.url))],
        {
          env: runtimeEnv,
          timeout: 1800000,
        },
      );
      try {
        await probe("brew", ["--version"]);
      } catch {
        throw Error(
          "Homebrew is still unavailable after installation. Check its installer output and administrator access, then retry.",
        );
      }
    }
    await installRun("brew", ["install", ...names(packages.darwin)], options);
  } else if (platform === "linux") {
    try {
      await probe("apt-get", ["--version"]);
    } catch {
      throw Error(
        `Missing ${missing.join(", ")}. Automatic Linux setup requires apt-get. Install these tools with your package manager, then re-run the installer.`,
      );
    }
    const command = uid === 0 ? "apt-get" : "sudo";
    const prefix = uid === 0 ? [] : [...(interactive ? [] : ["-n"]), "apt-get"];
    try {
      await installRun(command, [...prefix, "update"], options);
      await installRun(
        command,
        [
          ...prefix,
          "install",
          "-y",
          ...names(packages.linux),
          ...libraries.map((library) => library.package),
        ],
        options,
      );
    } catch {
      throw Error(
        `Could not install ${missing.join(", ")}. Run the installer in a terminal with sudo access, or install these packages as an administrator and retry.`,
      );
    }
  } else {
    throw Error(
      "Automatic dependency setup supports macOS/Homebrew and Linux/apt. Install tmux, Git and OpenSSH 8.9 or newer with your platform package manager.",
    );
  }
  for (const tool of missing) {
    if (tool === "ssh") {
      const installed = await checkOpenSsh(probe);
      if (installed instanceof Error) throw installed;
      if (installed !== "missing") continue;
      throw Error(
        "ssh is still unavailable after installation. Check the OpenSSH client installation and PATH before starting AgentPier.",
      );
    }
    try {
      await probe(tool, versionArgs[tool]);
    } catch {
      throw Error(
        `${tool} is still unavailable after installation. Check its installation and PATH before starting AgentPier.`,
      );
    }
  }
  // The packages the package manager installed, as it names them.
  return {
    installed: [
      ...names(platform === "darwin" ? packages.darwin : packages.linux),
      ...(platform === "linux" ? libraries.map((library) => library.package) : []),
    ],
    env: runtimeEnv,
  };
}
