import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { createHash } from "node:crypto";
import { execFileSync } from "node:child_process";
import { isMainModule } from "../server/lib/is-main-module.js";

// Maintainer and CI operation only: builds the helper that runs on an Android device
// for the UI overview (android-helper/, server/features/devices/overview-helper.js)
// and writes the one file AgentPier ships, `agentpier-overview.dex`, with its lock.
//
//   node scripts/build-android-helper.mjs            build and write the file and lock
//   node scripts/build-android-helper.mjs --check    build and compare; changes nothing
//
// The built file is committed, so a checkout, `npm run check`, an installation and a
// release package need no Java. The lock names the SHA-256 of every source file and
// of the built file: tests/unit/android-helper-lock.test.js fails when a source
// changed without a rebuild, and CI's `--check` fails when a fresh build differs from
// the committed file.
//
// The build needs a JDK 21 (`JAVA_HOME`, or `javac` and `java` on the PATH) and two
// pinned downloads from Google, checked by size and SHA-256 and kept in `--cache`
// (default: a folder in the system's temporary directory): the Android 16 platform,
// for its `android.jar`, and R8, whose D8 turns the classes into a dex file. javac
// and D8 are deterministic for the same versions, and a dex file is given to
// `app_process` as it is, so no archive with timestamps is involved.
const root = path.resolve(import.meta.dirname, "..");
export const helper = {
  source: "android-helper/src",
  output: "server/features/devices/helper/agentpier-overview.dex",
  lock: "server/features/devices/helper/helper-lock.json",
  jdk: 21,
  // The lowest Android the dex file is built for: Android 11.
  minApi: 30,
  platform: {
    name: "android-36",
    url: "https://dl.google.com/android/repository/platform-36_r02.zip",
    size: 65878410,
    sha256: "37607369a28c5b640b3a7998868d45898ebcb777565a0e85f9acf36f29631d2e",
    jar: "android-36/android.jar",
  },
  r8: {
    version: "8.9.35",
    url: "https://dl.google.com/android/maven2/com/android/tools/r8/8.9.35/r8-8.9.35.jar",
    size: 18012736,
    sha256: "204b2fc2b0f4e888dc0ef748b58090def1bf4185068d36abbb94841dbc7107a8",
  },
};

export const sha256 = (file) =>
  createHash("sha256").update(fs.readFileSync(file)).digest("hex");

/** The Java sources below `folder`, relative to it with `/`, sorted. */
export function sources(folder) {
  return fs
    .readdirSync(folder, { recursive: true })
    .map((name) => name.split(path.sep).join("/"))
    .filter((name) => name.endsWith(".java"))
    .sort();
}

/** What the lock says of the sources in `repo` and the built file `dex`. */
export function lockOf(repo, dex) {
  const folder = path.join(repo, helper.source);
  return {
    sources: Object.fromEntries(
      sources(folder).map((name) => [name, sha256(path.join(folder, name))]),
    ),
    dex: { sha256: sha256(dex), size: fs.statSync(dex).size },
    toolchain: {
      jdk: helper.jdk,
      r8: helper.r8.version,
      platform: helper.platform.name,
      minApi: helper.minApi,
    },
  };
}

async function download({ url, size, sha256: wanted }, file) {
  const good = () => fs.statSync(file).size === size && sha256(file) === wanted;
  if (fs.existsSync(file) && good()) return file;
  const response = await fetch(url, { redirect: "error" });
  if (!response.ok) throw Error(`${url}: HTTP ${response.status}`);
  fs.writeFileSync(file, Buffer.from(await response.arrayBuffer()), { mode: 0o600 });
  if (!good()) {
    fs.rmSync(file, { force: true });
    throw Error(`${url}: not the pinned file (size or SHA-256 differs).`);
  }
  return file;
}

function java(name) {
  const home = process.env.JAVA_HOME;
  return home ? path.join(home, "bin", name) : name;
}

/** Builds the dex file into the new folder `work` and returns its path. */
export async function build({ cache, work }) {
  const version = execFileSync(java("javac"), ["-version"], {
    encoding: "utf8",
    stdio: ["ignore", "pipe", "pipe"],
  }).trim();
  if (!new RegExp(`^javac ${helper.jdk}\\.`).test(version))
    throw Error(`A JDK ${helper.jdk} is required; found "${version}".`);
  fs.mkdirSync(cache, { recursive: true, mode: 0o700 });
  const platform = await download(helper.platform, path.join(cache, "platform.zip"));
  const r8 = await download(helper.r8, path.join(cache, `r8-${helper.r8.version}.jar`));
  // The JDK's own `jar` takes the one file out of the platform archive.
  execFileSync(java("jar"), ["-xf", platform, helper.platform.jar], { cwd: work });
  const android = path.join(work, helper.platform.jar);
  const folder = path.join(root, helper.source);
  const classes = path.join(work, "classes");
  const run = (program, args) =>
    execFileSync(java(program), args, { stdio: ["ignore", "inherit", "inherit"] });
  run("javac", [
    "--release",
    "11",
    // The deprecated calls are the ones uiautomator itself makes; they work on every
    // Android the helper is built for.
    "-Xlint:all,-options,-deprecation",
    "-Werror",
    "-proc:none",
    "-cp",
    android,
    "-d",
    classes,
    ...sources(folder).map((name) => path.join(folder, name)),
  ]);
  const compiled = fs
    .readdirSync(classes, { recursive: true })
    .filter((name) => name.endsWith(".class"))
    .sort()
    .map((name) => path.join(classes, name));
  const dex = path.join(work, "dex");
  fs.mkdirSync(dex);
  run("java", [
    "-cp",
    r8,
    "com.android.tools.r8.D8",
    "--release",
    "--min-api",
    String(helper.minApi),
    "--lib",
    android,
    "--output",
    dex,
    ...compiled,
  ]);
  return path.join(dex, "classes.dex");
}

async function main(args) {
  const check = args.includes("--check");
  const at = args.indexOf("--cache");
  const cache =
    at >= 0
      ? path.resolve(args[at + 1])
      : path.join(os.tmpdir(), "agentpier-android-helper");
  const work = fs.mkdtempSync(path.join(os.tmpdir(), "agentpier-helper-build-"));
  try {
    const built = await build({ cache, work });
    const output = path.join(root, helper.output);
    const lockFile = path.join(root, helper.lock);
    const fresh = lockOf(root, built);
    if (check) {
      const committed = JSON.parse(fs.readFileSync(lockFile, "utf8"));
      const same =
        sha256(output) === fresh.dex.sha256 &&
        JSON.stringify(committed) === JSON.stringify(fresh);
      if (!same) {
        console.error(
          `The committed ${helper.output} or its lock is not what the sources build ` +
            `(fresh build: ${fresh.dex.sha256}). Run node scripts/build-android-helper.mjs ` +
            "and commit the result.",
        );
        process.exitCode = 1;
      } else
        console.log(`${helper.output} is what the sources build (${fresh.dex.sha256}).`);
      return;
    }
    fs.mkdirSync(path.dirname(output), { recursive: true });
    fs.copyFileSync(built, output);
    fs.writeFileSync(lockFile, JSON.stringify(fresh, null, 2) + "\n");
    console.log(`Wrote ${helper.output} (${fresh.dex.size} bytes, ${fresh.dex.sha256}).`);
  } finally {
    fs.rmSync(work, { recursive: true, force: true });
  }
}

if (isMainModule(import.meta.url)) await main(process.argv.slice(2));
