import { isMainModule } from "../server/lib/is-main-module.js";
import fs from "node:fs";
import path from "node:path";
import os from "node:os";
import { randomUUID } from "node:crypto";
import { execFileSync } from "node:child_process";
import {
  packageRelease,
  unpackRelease,
  smokeRelease,
} from "../server/features/operations/release-archive.js";
import { readFile } from "../server/features/operations/files.js";
import { prepareReleaseRuntime } from "../server/features/operations/release-runtime.js";
import { ownerGuideFiles } from "../server/features/mods/mod-docs.js";

/**
 * Removes the packages from a staged `node_modules` that npm installs but nothing in
 * AgentPier loads. `@napi-rs/canvas` and its prebuilt `@napi-rs/canvas-<platform>`
 * binaries: unpdf lists canvas only as an optional peer, for page rendering
 * AgentPier never asks for, and npm installs it only because the browser PDF.js
 * (the `pdfjs-dist-browser` dev alias) names it as an optional dependency, which
 * makes unpdf's peer resolve to it. Other `@napi-rs` packages stay.
 */
export function pruneUnusedDependencies(nodeModules) {
  const scope = path.join(nodeModules, "@napi-rs");
  let names;
  try {
    names = fs.readdirSync(scope);
  } catch (error) {
    if (error.code === "ENOENT") return;
    throw error;
  }
  for (const name of names)
    if (name === "canvas" || name.startsWith("canvas-"))
      fs.rmSync(path.join(scope, name), { recursive: true, force: true });
  if (!fs.readdirSync(scope).length) fs.rmdirSync(scope);
}

function validateOutput(file) {
  try {
    const info = fs.lstatSync(file);
    if (!info.isFile() || info.nlink !== 1)
      throw Error("Release output must be an absent path or a regular unlinked file.");
  } catch (error) {
    if (error.code !== "ENOENT") throw error;
  }
}
function publish(archive, output, result) {
  const temporary = `${output}.${randomUUID()}.tmp`;
  const metadata = `${output}.json.${randomUUID()}.tmp`;
  try {
    fs.copyFileSync(archive, temporary, fs.constants.COPYFILE_EXCL);
    fs.chmodSync(temporary, 0o600);
    fs.writeFileSync(metadata, JSON.stringify(result, null, 2) + "\n", {
      mode: 0o600,
      flag: "wx",
    });
    validateOutput(output);
    validateOutput(`${output}.json`);
    fs.renameSync(temporary, output);
    fs.renameSync(metadata, `${output}.json`);
  } finally {
    fs.rmSync(temporary, { force: true });
    fs.rmSync(metadata, { force: true });
  }
}

/**
 * Gives every hard-linked file under `dir` its own copy. node-gyp's make build on
 * Linux hard-links each native addon into `build/Release` (`ln -f`), and the
 * archive accepts only files with a single link.
 */
export function separateHardLinks(dir) {
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const file = path.join(dir, entry.name);
    if (entry.isDirectory()) separateHardLinks(file);
    else if (entry.isFile() && fs.lstatSync(file).nlink > 1) {
      const copy = `${file}.${randomUUID()}.tmp`;
      fs.copyFileSync(file, copy, fs.constants.COPYFILE_EXCL);
      fs.chmodSync(copy, fs.statSync(file).mode & 0o7777);
      fs.renameSync(copy, file);
    }
  }
}

export async function buildRelease({
  source,
  output,
  node,
  nodeLicense,
  prepareDependencies = true,
}) {
  source = fs.realpathSync(source);
  if (typeof output !== "string" || !output || /[\x00-\x1f]/.test(output))
    throw Error("A release output file path is required.");
  // A declared output parent may use a system alias such as macOS /tmp. It is not private application storage.
  output = path.join(
    fs.realpathSync(path.dirname(path.resolve(output))),
    path.basename(output),
  );
  validateOutput(output);
  validateOutput(`${output}.json`);
  if (!fs.existsSync(path.join(source, "dist/index.html")))
    throw Error("Build the web application before packaging.");
  const stage = fs.realpathSync(
    fs.mkdtempSync(path.join(os.tmpdir(), "agentpier-package-")),
  );
  const smoke = fs.realpathSync(
    fs.mkdtempSync(path.join(os.tmpdir(), "agentpier-package-smoke-")),
  );
  const runtime = fs.realpathSync(
    fs.mkdtempSync(path.join(os.tmpdir(), "agentpier-runtime-")),
  );
  try {
    node ||= await prepareReleaseRuntime(runtime);
    for (const name of [
      "server",
      "vendor",
      "dist",
      "scripts",
      "vault",
      "package.json",
      "package-lock.json",
      "LICENSE",
      "THIRD_PARTY_NOTICES.md",
      // Mods › Documentation reads the owner's guide and the screenshots it shows.
      ...ownerGuideFiles(source),
    ])
      fs.cpSync(path.join(source, name), path.join(stage, name), { recursive: true });
    // allowScripts keeps the install scripts it disables from running only where this
    // npm enforces it; an older npm may also build optional bindings such as ssh2's
    // (THIRD_PARTY_NOTICES.md), which the archive then ships.
    if (prepareDependencies)
      execFileSync("npm", ["ci", "--omit=dev", "--no-audit", "--no-fund"], {
        cwd: stage,
        stdio: "inherit",
        env: { ...process.env, PATH: `${path.dirname(node)}:${process.env.PATH}` },
      });
    else
      fs.cpSync(path.join(source, "node_modules"), path.join(stage, "node_modules"), {
        recursive: true,
        dereference: false,
      });
    pruneUnusedDependencies(path.join(stage, "node_modules"));
    separateHardLinks(path.join(stage, "node_modules"));
    const version = JSON.parse(fs.readFileSync(path.join(stage, "package.json"))).version;
    const archive = path.join(runtime, path.basename(output));
    const result = packageRelease({
      source: stage,
      node,
      nodeLicense,
      output: archive,
      version,
    });
    fs.rmSync(stage, { recursive: true, force: true });
    unpackRelease(readFile(archive, 768 * 1024 * 1024), smoke);
    await smokeRelease(smoke);
    publish(archive, output, result);
    return result;
  } finally {
    fs.rmSync(stage, { recursive: true, force: true });
    fs.rmSync(smoke, { recursive: true, force: true });
    fs.rmSync(runtime, { recursive: true, force: true });
  }
}
if (isMainModule(import.meta.url)) {
  const source = path.resolve(import.meta.dirname, ".."),
    output = path.resolve(
      process.argv[2] || `agentpier-${process.platform}-${process.arch}.aprelease`,
    );
  const result = await buildRelease({ source, output });
  console.log(JSON.stringify(result, null, 2));
}
