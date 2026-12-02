import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import {
  assertDeferredToolsNative,
  deferredToolsSites,
} from "../helpers/deferred-tools-guard.js";

// OpenClaw 2026.11.13's halves of upstream's fix (#202436), minified as shipped: the
// embedded runner's stream options (dist/attempt-*.mjs) and @openclaw/ai's Chat
// Completions request builder (dist/openai-completions-transport-*.mjs).
const runner =
  'import{PROVIDER_DEFERRED_TOOL_NAMES,PROVIDER_MODEL_INPUT}from"@openclaw/ai/provider-types";' +
  "let D;let O;n.agent.streamFn=(n,r,i)=>{const a=e.getDeferredToolEntries?.();" +
  "if(a!==D){D=a;O=a&&new Set(a.map(e=>e.name))}" +
  "const o={...i,...O?{[PROVIDER_DEFERRED_TOOL_NAMES]:O}:{}};return T(n,r,o)};\n";
const transport =
  "const convertedMessages = convertMessages(providerModel, context, compat, {\n" +
  "\tsupportsTools,\n" +
  "\tdeclaredToolNames: converted?.projection.inputToolCount ? /* @__PURE__ */ new Set([" +
  "...converted.projection.tools.map((tool) => tool.name), " +
  "...options?.[PROVIDER_DEFERRED_TOOL_NAMES] ?? []]) : void 0,\n" +
  "});\n";

// An installation's node_modules with `openclaw` and `@openclaw/ai` side by side.
function installation(t, { runnerText = runner, transportText = transport } = {}) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "deferred-tools-"));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const write = (file, text) => {
    fs.mkdirSync(path.dirname(path.join(root, file)), { recursive: true });
    fs.writeFileSync(path.join(root, file), text);
  };
  write("openclaw/dist/attempt-Do3m6qg9.mjs", runnerText);
  write("@openclaw/ai/dist/openai-completions-transport-CaAMxcoU.mjs", transportText);
  return path.join(root, "openclaw");
}

test("the pinned package keeps hydrated directory tools native", (t) => {
  const dir = installation(t);
  assert.deepEqual(assertDeferredToolsNative(dir), {
    handed: ["dist/attempt-Do3m6qg9.mjs"],
    declared: ["dist/openai-completions-transport-CaAMxcoU.mjs"],
  });
});

test("a package that loses either half of the fix fails", (t) => {
  // 2026.11.6: the runner hands nothing over and the builder declares only the list.
  const runner6 = "n.agent.streamFn=(n,r,i)=>T(n,r,i);\n";
  const transport6 =
    "declaredToolNames: new Set(converted?.projection.tools.map((tool) => tool.name)),\n";
  assert.throws(
    () => assertDeferredToolsNative(installation(t, { runnerText: runner6 })),
    /hands no callable directory tools/,
  );
  assert.throws(
    () => assertDeferredToolsNative(installation(t, { transportText: transport6 })),
    /counts none as declared/,
  );
  assert.deepEqual(
    deferredToolsSites(
      installation(t, { runnerText: runner6, transportText: transport6 }),
    ),
    { handed: [], declared: [] },
  );
});

test("a nested @openclaw/ai is found too", (t) => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "deferred-tools-nested-"));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const dir = path.join(root, "openclaw");
  for (const [file, text] of [
    ["dist/attempt-Do3m6qg9.mjs", runner],
    [
      "node_modules/@openclaw/ai/dist/openai-completions-transport-CaAMxcoU.mjs",
      transport,
    ],
  ]) {
    fs.mkdirSync(path.dirname(path.join(dir, file)), { recursive: true });
    fs.writeFileSync(path.join(dir, file), text);
  }
  assert.equal(assertDeferredToolsNative(dir).declared.length, 1);
});
