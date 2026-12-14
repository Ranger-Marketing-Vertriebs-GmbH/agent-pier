import { readdir, readFile } from "node:fs/promises";
import path from "node:path";

// Scanners behind tests/unit/runtime-port-rules.test.js (ADR 0006): server code outside
// server/features/assistants/runtimes/ reaches a runtime only through the port.

export const root = path.resolve(import.meta.dirname, "../..");
export const portDirectory = "server/features/assistants/runtimes/";

async function walk(directory, out = []) {
  for (const entry of await readdir(directory, { withFileTypes: true })) {
    const file = path.join(directory, entry.name);
    if (entry.isDirectory()) await walk(file, out);
    else out.push(file);
  }
  return out;
}

// Whole-line comments only: stripping block comments would also eat globs in strings.
const withoutCommentLines = (text) => text.replace(/^[ \t]*(?:\/\/|\/\*|\*).*$/gm, "");

/** Every server source outside the port as { file: "server/…", text }. */
export async function serverSources() {
  const files = (await walk(path.join(root, "server"))).filter((file) =>
    /\.m?js$/.test(file),
  );
  const sources = await Promise.all(
    files.sort().map(async (file) => ({
      file: path.relative(root, file).split(path.sep).join("/"),
      text: withoutCommentLines(await readFile(file, "utf8")),
    })),
  );
  return sources.filter(({ file }) => !file.startsWith(portDirectory));
}

// `.call("sessions.list", …)` or `.request("chat.history", …)`, also across a line break.
const gatewayMethod =
  /\.(?:call|request)\(\s*["'`]([a-z][a-zA-Z]*(?:\.[a-zA-Z]+)+)["'`]/g;
// `runtime.client`, `runtime?.client`, `this.assistants.runtime.client`,
// `assistantRuntime.client`; never `runtime.clientFactory`.
const clientAccess = /[rR]untime\??\.client\b/g;

// AgentPier mods speak their own JSON-RPC with the mod process (mod.hello, tool.call),
// not the Gateway protocol; their method names are not Gateway methods.
export const modsDirectory = "server/features/mods/";

/** { file: [method, …] } for the Gateway methods each file names, sorted. */
export function gatewayMethods(sources) {
  const found = {};
  for (const { file, text } of sources) {
    if (file.startsWith(modsDirectory)) continue;
    const methods = [...new Set([...text.matchAll(gatewayMethod)].map((m) => m[1]))];
    if (methods.length) found[file] = methods.sort();
  }
  return found;
}

// The port's public modules; every other module below runtimes/ belongs to an adapter.
export const publicPortModules = [
  `${portDirectory}agent-runtime.js`,
  `${portDirectory}runtime-for.js`,
  `${portDirectory}runtime-traits.js`,
  `${portDirectory}runtime-descriptors.js`,
  // What runtimes bring beside the port (ADR 0007, decision 7): their wiring into
  // the application, their parts of shared features, their backup path rules.
  `${portDirectory}runtime-wiring.js`,
  `${portDirectory}runtime-services.js`,
  `${portDirectory}runtime-backup-paths.js`,
  // Each runtime's per-agent options (ADR 0007, decision 9), without an adapter, so
  // the desired state may read them.
  `${portDirectory}runtime-options.js`,
];
// Imports and re-exports, static and dynamic: `from "…"`, `import "…"`, `import("…")`.
const specifier = /(?:\bfrom\s*|\bimport\s*\(?\s*)["'`](\.{1,2}\/[^"'`]+)["'`]/g;

/** { file: [module, …] } for the adapter modules each file imports, sorted. */
export function adapterImports(sources) {
  const found = {};
  for (const { file, text } of sources) {
    const modules = [...text.matchAll(specifier)]
      .map((m) => path.posix.join(path.posix.dirname(file), m[1]))
      .filter((target) => target.startsWith(portDirectory))
      .filter((target) => !publicPortModules.includes(target));
    if (modules.length) found[file] = [...new Set(modules)].sort();
  }
  return found;
}

/** { file: count } for the files that reach the runtime's client. */
export function clientAccesses(sources) {
  const found = {};
  for (const { file, text } of sources) {
    const count = text.match(clientAccess)?.length ?? 0;
    if (count) found[file] = count;
  }
  return found;
}
