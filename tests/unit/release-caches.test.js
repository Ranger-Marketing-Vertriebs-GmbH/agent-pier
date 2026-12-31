import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import YAML from "yaml";

// Any workflow run of `main` can save a cache entry, also one in which third-party
// code took the runner over (cli-canary.yml). A release run therefore restores none:
// release.yml calls full.yml with `no-caches`, which every workflow and composite
// action below it hands on.
const root = path.resolve(import.meta.dirname, "../..");
const load = (file) => YAML.parse(fs.readFileSync(path.join(root, file), "utf8"));
const release = load(".github/workflows/release.yml");

const inner = (value) =>
  String(value ?? "")
    .trim()
    .replace(/^\$\{\{\s*/, "")
    .replace(/\s*\}\}$/, "");
/** The value of an expression that reads nothing but `inputs`. */
const evaluate = (value, inputs) => {
  if (typeof value !== "string" || !value.includes("${{")) return value;
  const source = inner(value).replace(/inputs\.([\w-]+)/g, 'inputs["$1"]');
  return new Function("inputs", "matrix", "startsWith", `return (${source})`)(
    inputs,
    { runner: "ubuntu-latest" },
    (text, start) => text.startsWith(start),
  );
};

const switches = ["no-caches", "require-contracts"];

/** Every step and call a workflow reaches, each with the inputs it runs with. */
function reach(file, inputs, found = []) {
  const document = load(file);
  const visit = (owner, step) => {
    if (step.uses?.startsWith("./")) {
      const called = step.uses.slice(2);
      const next = fs.statSync(path.join(root, called)).isDirectory()
        ? path.join(called, "action.yml")
        : called;
      // GitHub hands a composite action every input as a string.
      const composite = next.endsWith("action.yml");
      const given = switches.map((name) => {
        const value = evaluate(step.with?.[name], inputs);
        return [name, composite ? String(value ?? "false") : value];
      });
      reach(next, Object.fromEntries(given), found);
    } else found.push({ owner, step, inputs });
  };
  if (document.runs) for (const step of document.runs.steps) visit(file, step);
  for (const [id, job] of Object.entries(document.jobs ?? {})) {
    if (job.uses) visit(`${file} ${id}`, job);
    for (const step of job.steps ?? []) visit(`${file} ${id}`, step);
  }
  return found;
}

/** Whether a step uses the Actions cache. */
function caches({ owner, step, inputs }) {
  if (!step.uses) return false;
  if (step.uses.startsWith("actions/setup-node@"))
    return Boolean(evaluate(step.with.cache, inputs));
  if (!step.uses.startsWith("actions/cache")) return false;
  if (step.if === undefined) return true;
  // The switch must decide alone, whatever else the condition asks.
  const [guard, ...rest] = inner(step.if).split(" && ");
  assert.ok(!rest.join().includes("||"), `${owner}: ${step.if}`);
  if (!guard.includes("inputs.no-caches")) return true;
  return Boolean(evaluate(`\${{ ${guard} }}`, inputs));
}

const known =
  /^actions\/(checkout|setup-node|cache|cache\/restore|cache\/save|upload-artifact|download-artifact)@/;

test("no job of a release run restores or saves a cache", () => {
  const steps = reach(".github/workflows/release.yml", {});
  const files = new Set(steps.map(({ owner }) => owner.split(" ")[0]));
  // The walk went everywhere: these hold caches of their own.
  for (const file of [
    ".github/workflows/assistant-runtime.yml",
    ".github/workflows/android-devices.yml",
    ".github/workflows/mcp-toolchains.yml",
    ".github/actions/browser-shard/action.yml",
    ".github/actions/native-filesystem-matrix/action.yml",
  ])
    assert.ok(files.has(file), file);
  for (const one of steps.filter(({ step }) => step.uses)) {
    // Another action may cache on its own: look at it before adding it here.
    assert.match(one.step.uses, known, one.owner);
    assert.equal(caches(one), false, `${one.owner}: ${one.step.uses}`);
    // setup-node caches by itself once package.json names a packageManager.
    if (one.step.uses.startsWith("actions/setup-node@"))
      assert.equal(one.step.with["package-manager-cache"], false, one.owner);
  }
});

test("nightly runs, the merge queue and pull requests keep their caches", () => {
  for (const [file, least] of [
    ["full.yml", 18],
    ["webkit.yml", 4],
    ["verify.yml", 6],
    ["assistant-runtime.yml", 11],
    ["mcp-toolchains.yml", 1],
    ["android-devices.yml", 2],
  ]) {
    // Without a caller `inputs` is empty, whatever default the input names.
    const steps = reach(`.github/workflows/${file}`, {});
    const own = steps.filter(({ step }) => step.uses?.startsWith("actions/cache"));
    assert.ok(own.every(caches), file);
    assert.ok(
      steps.filter(caches).length >= least,
      `${file}: ${steps.filter(caches).length}`,
    );
  }
});

const assetScripts = ["android-device-assets.mjs", "assistant-embedding-assets.mjs"];
const requiredIn = (file) =>
  assetScripts.map((script) => {
    const found = reach(`.github/workflows/${file}`, {}).filter(({ step }) =>
      step.run?.includes(script),
    );
    assert.equal(found.length, 1, `${file}: ${script}`);
    const [{ step, inputs }] = found;
    assert.ok(step.run.includes("${REQUIRED:+--required}"), script);
    return Boolean(evaluate(step.env.REQUIRED, inputs));
  });

test("a release run needs the contracts whose files are downloaded, a nightly does not", () => {
  assert.deepEqual(requiredIn("release.yml"), [true, true]);
  assert.deepEqual(requiredIn("full.yml"), [false, false]);
});

test("jobs that download more in a release run get more time there", () => {
  const minutes = (file, job, inputs) =>
    evaluate(load(`.github/workflows/${file}`).jobs[job]["timeout-minutes"], inputs);
  const releaseRun = Object.fromEntries(switches.map((name) => [name, true]));
  for (const [file, job, usual, released] of [
    ["webkit.yml", "webkit-shards", 40, 60],
    ["full.yml", "chromium", 35, 55],
    ["assistant-runtime.yml", "native-contracts", 30, 50],
    ["assistant-runtime.yml", "hermes-contracts", 45, 60],
    ["android-devices.yml", "contract", 30, 50],
  ]) {
    assert.equal(minutes(file, job, {}), usual, file);
    assert.equal(minutes(file, job, releaseRun), released, file);
  }
});

test("a release publishes the artifacts of its own jobs, each by name", () => {
  const { installer, package: packages, publish } = release.jobs;
  const upload = (job) =>
    job.steps.find((step) => step.uses?.startsWith("actions/upload-artifact@")).with.name;
  const names = [
    upload(installer),
    ...packages.strategy.matrix.include.map(({ platform }) =>
      upload(packages).replace("${{ matrix.platform }}", platform),
    ),
  ];
  const downloads = publish.steps.filter((step) =>
    step.uses?.startsWith("actions/download-artifact@"),
  );
  assert.deepEqual(
    downloads.map((step) => step.with).sort((a, b) => a.name.localeCompare(b.name)),
    names.sort().map((name) => ({ name, path: "release-artifacts" })),
  );
});
