// The per-agent models.json scrub: OpenClaw writes each agent's models.json in merge
// mode and keeps every provider entry already in it, with its key. In vault mode the
// start removes AgentPier's (`ap-*`) providers while the Gateway is stopped; OpenClaw
// rewrites the current ones from openclaw.json at its next start.
import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { scrubAgentModelFiles } from "../../server/features/assistants/runtimes/openclaw/agent-models-scrub.js";

const KEY = "scrub-fixture-key-123";

function stateDir(t) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "openclaw-models-scrub-"));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  return dir;
}

function modelsFile(dir, agentId, text) {
  const folder = path.join(dir, "agents", agentId, "agent");
  fs.mkdirSync(folder, { recursive: true });
  const file = path.join(folder, "models.json");
  fs.writeFileSync(file, text, { mode: 0o644 });
  fs.chmodSync(file, 0o644);
  return file;
}

const read = (file) => JSON.parse(fs.readFileSync(file, "utf8"));

const withAgentPier = () =>
  `${JSON.stringify(
    {
      providers: {
        "ap-c1-11111111-2222-4333-8444-555555555555": {
          baseUrl: "https://openrouter.ai/api/v1",
          apiKey: KEY,
          models: [{ id: "m" }],
        },
        anthropic: { baseUrl: "https://api.anthropic.com", models: [] },
        "agentpier-unavailable": { baseUrl: "http://127.0.0.1:9", models: [] },
      },
      extra: true,
    },
    null,
    2,
  )}\n`;

test("removes ap- providers with their keys from every agent models.json", (t) => {
  const dir = stateDir(t);
  const a1 = modelsFile(dir, "ap-one", withAgentPier());
  const a2 = modelsFile(dir, "ap-two", withAgentPier());
  assert.equal(scrubAgentModelFiles(dir), 2);
  for (const file of [a1, a2]) {
    assert.deepEqual(Object.keys(read(file).providers).sort(), [
      "agentpier-unavailable",
      "anthropic",
    ]);
    assert.equal(read(file).extra, true);
    assert.ok(!fs.readFileSync(file, "utf8").includes(KEY));
    assert.equal(fs.statSync(file).mode & 0o777, 0o600);
  }
  // No temporary file is left beside it.
  assert.deepEqual(fs.readdirSync(path.dirname(a1)), ["models.json"]);
  // A second run finds nothing to remove.
  assert.equal(scrubAgentModelFiles(dir), 0);
});

test("leaves files without ap- providers byte-identical", (t) => {
  const dir = stateDir(t);
  const text = `{"providers":{"anthropic":{"apiKey":"vendor-fixture-key"}}}`;
  const plain = modelsFile(dir, "plain", text);
  const broken = modelsFile(dir, "broken", `{"providers": {"ap-x-1": `);
  const array = modelsFile(dir, "array", `["ap-x-1"]`);
  const before = fs.statSync(plain).mtimeMs;
  // An agent folder without a models.json, and a stray file among the agents.
  fs.mkdirSync(path.join(dir, "agents", "empty", "agent"), { recursive: true });
  fs.writeFileSync(path.join(dir, "agents", "notes.txt"), "x");
  assert.equal(scrubAgentModelFiles(dir), 0);
  assert.equal(fs.readFileSync(plain, "utf8"), text);
  assert.equal(fs.statSync(plain).mtimeMs, before);
  assert.equal(fs.statSync(plain).mode & 0o777, 0o644);
  assert.equal(fs.readFileSync(broken, "utf8"), `{"providers": {"ap-x-1": `);
  assert.equal(fs.readFileSync(array, "utf8"), `["ap-x-1"]`);
});

test("a state folder without agents scrubs nothing", (t) => {
  const dir = stateDir(t);
  assert.equal(scrubAgentModelFiles(dir), 0);
  assert.equal(scrubAgentModelFiles(path.join(dir, "missing")), 0);
});

test("a linked models.json is not followed", (t) => {
  const dir = stateDir(t);
  const outside = path.join(dir, "outside.json");
  fs.writeFileSync(outside, withAgentPier());
  const folder = path.join(dir, "agents", "linked", "agent");
  fs.mkdirSync(folder, { recursive: true });
  fs.symlinkSync(outside, path.join(folder, "models.json"));
  assert.equal(scrubAgentModelFiles(dir), 0);
  assert.equal(fs.readFileSync(outside, "utf8"), withAgentPier());
});

test("a file that cannot be rewritten is left, the others are cleaned, one warning", (t) => {
  if (process.getuid?.() === 0) return t.skip("root writes into a read-only folder");
  const dir = stateDir(t);
  const locked = modelsFile(dir, "ap-locked", withAgentPier());
  const open = modelsFile(dir, "ap-open", withAgentPier());
  const warnings = [];
  fs.chmodSync(path.dirname(locked), 0o500);
  try {
    assert.equal(scrubAgentModelFiles(dir, { warn: (line) => warnings.push(line) }), 1);
  } finally {
    fs.chmodSync(path.dirname(locked), 0o700);
  }
  assert.equal(fs.readFileSync(locked, "utf8"), withAgentPier());
  assert.ok(!fs.readFileSync(open, "utf8").includes(KEY));
  assert.deepEqual(warnings, [
    "Agent model files left with earlier providers: 1 (EACCES).",
  ]);
  for (const text of [dir, "ap-locked", KEY])
    assert.equal(warnings[0].includes(text), false);
});

test("a linked agent folder is not followed", (t) => {
  const dir = stateDir(t);
  const outside = path.join(dir, "outside");
  fs.mkdirSync(outside);
  fs.writeFileSync(path.join(outside, "models.json"), withAgentPier());
  fs.mkdirSync(path.join(dir, "agents", "linked"), { recursive: true });
  fs.symlinkSync(outside, path.join(dir, "agents", "linked", "agent"));
  assert.equal(scrubAgentModelFiles(dir), 0);
  assert.equal(
    fs.readFileSync(path.join(outside, "models.json"), "utf8"),
    withAgentPier(),
  );
});

test("the scrub drops deepgram beside the ap- providers and leaves others", (t) => {
  const dir = stateDir(t);
  const SPEECH = "spoken-words-for-a-test";
  const both = modelsFile(
    dir,
    "ap-both",
    JSON.stringify({
      providers: {
        "ap-c1-1": { apiKey: KEY, models: [] },
        deepgram: { apiKey: SPEECH, baseUrl: "https://api.deepgram.com/v1", models: [] },
        anthropic: { baseUrl: "https://api.anthropic.com", models: [] },
        "deepgram-other": { models: [] },
      },
    }),
  );
  // Only the Deepgram provider: the file is rewritten as well.
  const speech = modelsFile(
    dir,
    "ap-speech",
    JSON.stringify({ providers: { deepgram: { apiKey: SPEECH, models: [] } } }),
  );
  assert.equal(scrubAgentModelFiles(dir), 2);
  assert.deepEqual(Object.keys(read(both).providers).sort(), [
    "anthropic",
    "deepgram-other",
  ]);
  assert.deepEqual(read(speech).providers, {});
  for (const file of [both, speech]) {
    const text = fs.readFileSync(file, "utf8");
    assert.ok(!text.includes(KEY) && !text.includes(SPEECH));
  }
});
