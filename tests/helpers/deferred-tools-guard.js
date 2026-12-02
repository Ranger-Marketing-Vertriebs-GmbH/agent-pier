import fs from "node:fs";
import path from "node:path";

/**
 * With tool search in directory mode a model may call a directory tool by name; the
 * run hydrates it, but the next request does not declare it. OpenClaw 2026.11.6's
 * Chat Completions request builder then replayed that call and its result as
 * assistant text ("[tool call id=… name=…]", openclaw#202415), and AgentPier patched
 * the next turn to keep such tools (`hydrated-tools-kept`). Upstream's fix (#202436,
 * 2026.11.9) tells the request builder which directory tools are callable in the run
 * (`PROVIDER_DEFERRED_TOOL_NAMES`), so their history stays native tool calls while
 * the tool list stays unchanged. This guard reads the installed package, so a pin
 * that loses either half of the fix fails until AgentPier patches it again.
 */
// The embedded runner hands the run's callable directory tools to the provider.
const handed = /getDeferredToolEntries\b[\s\S]{0,400}?\[PROVIDER_DEFERRED_TOOL_NAMES\]/;
// The Chat Completions builder counts them as declared for the history conversion.
const declared = /declaredToolNames\s*:[^;]{0,400}?\[PROVIDER_DEFERRED_TOOL_NAMES\]/;

function* scripts(directory) {
  if (!fs.existsSync(directory)) return;
  for (const entry of fs.readdirSync(directory, { withFileTypes: true })) {
    const file = path.join(directory, entry.name);
    if (entry.isDirectory()) yield* scripts(file);
    else if (entry.isFile() && /\.(m?js|cjs)$/.test(entry.name)) yield file;
  }
}

const relative = (root, file) => path.relative(root, file).split(path.sep).join("/");

// OpenClaw's model transports (`@openclaw/ai`): hoisted beside the package in a
// runtime installation, or nested below it.
function aiPackage(packageDir) {
  const beside = path.join(path.dirname(packageDir), "@openclaw", "ai");
  return fs.existsSync(beside)
    ? beside
    : path.join(packageDir, "node_modules", "@openclaw", "ai");
}

/**
 * Where the package hands the callable directory tools to the provider (`handed`,
 * paths relative to `packageDir`) and where `@openclaw/ai` counts them as declared
 * (`declared`, paths relative to that package).
 */
export function deferredToolsSites(packageDir) {
  const found = { handed: [], declared: [] };
  for (const file of scripts(path.join(packageDir, "dist"))) {
    const text = fs.readFileSync(file, "utf8");
    if (text.includes("PROVIDER_DEFERRED_TOOL_NAMES") && handed.test(text))
      found.handed.push(relative(packageDir, file));
  }
  const ai = aiPackage(packageDir);
  for (const file of scripts(path.join(ai, "dist"))) {
    const text = fs.readFileSync(file, "utf8");
    if (text.includes("PROVIDER_DEFERRED_TOOL_NAMES") && declared.test(text))
      found.declared.push(relative(ai, file));
  }
  return found;
}

/** Throws unless hydrated directory tools stay native tool calls in the history. */
export function assertDeferredToolsNative(packageDir) {
  const found = deferredToolsSites(packageDir);
  const missing = [
    !found.handed.length && "the run hands no callable directory tools to the provider",
    !found.declared.length && "the Chat Completions history counts none as declared",
  ].filter(Boolean);
  if (missing.length)
    throw Error(
      `OpenClaw may replay hydrated tool-search calls as assistant text (openclaw#202415): ${missing.join(
        "; ",
      )} in ${packageDir}. Patch the next turn again (runtime-bundle-patches.js) or update the deferred tools guard.`,
    );
  return found;
}
