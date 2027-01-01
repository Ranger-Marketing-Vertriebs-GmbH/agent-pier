import test from "node:test";
import assert from "node:assert/strict";
import fc from "fast-check";
import { ruleInput } from "../../server/features/tickets/rule-input.js";
import { authorAllowed } from "../../server/features/tickets/ticket.js";
import { serverMessages } from "../../server/lib/i18n/de.js";

const base = (extra = {}) => ({
  source: "github",
  label: " agent ",
  kind: "session",
  allowMerge: false,
  session: { tool: "claude", accountId: "a1" },
  ...extra,
});
const rejects = (input) =>
  assert.throws(() => ruleInput(input), {
    message: serverMessages.tickets.invalidRule,
    status: 400,
  });

test("ruleInput accepts a session rule", () => {
  const out = ruleInput(base());
  assert.equal(out.label, "agent");
  assert.equal(out.paused, false);
  assert.equal(out.kind, "session");
  assert.equal(out.options.allowMerge, false);
  assert.deepEqual(out.options.session, { tool: "claude", accountId: "a1" });
});

test("ruleInput accepts a pipeline rule with repair and paused", () => {
  const out = ruleInput(
    base({
      source: "plane",
      kind: "pipeline",
      session: undefined,
      pipeline: { pipelineId: "p1" },
      repair: { tool: "claude" },
      paused: true,
    }),
  );
  assert.equal(out.paused, true);
  assert.deepEqual(out.options.pipeline, { pipelineId: "p1" });
  assert.deepEqual(out.options.repair, { tool: "claude" });
});

test("ruleInput requires an explicit allowMerge boolean", () => {
  rejects(base({ allowMerge: undefined }));
  rejects(base({ allowMerge: "yes" }));
});

test("ruleInput refuses repair on a session rule", () => {
  rejects(base({ repair: { tool: "claude" } }));
});

test("ruleInput refuses labels with a comma, control characters or 51 characters", () => {
  const refusesLabel = (label) =>
    assert.throws(() => ruleInput(base({ label })), {
      message: serverMessages.tickets.invalidRuleLabel,
      status: 400,
    });
  refusesLabel("a,b");
  refusesLabel("a\nb");
  refusesLabel("x".repeat(51));
  refusesLabel("   ");
  assert.equal(ruleInput(base({ label: "x".repeat(50) })).label.length, 50);
});

test("ruleInput refuses an unknown source, kind or paused value", () => {
  rejects(base({ source: "jira" }));
  rejects(base({ kind: "other" }));
  rejects(base({ paused: "no" }));
  rejects(null);
});

test("ruleInput strips session cwd and ticket", () => {
  const out = ruleInput(
    base({ session: { tool: "claude", cwd: "/etc", ticket: { key: "x" } } }),
  );
  assert.ok(!("cwd" in out.options.session));
  assert.ok(!("ticket" in out.options.session));
});

test("ruleInput never returns unknown top-level keys", () => {
  fc.assert(
    fc.property(fc.dictionary(fc.string(), fc.anything()), (extra) => {
      try {
        const out = ruleInput({ ...extra, ...base() });
        assert.ok(
          Object.keys(out).every((k) =>
            ["source", "label", "authors", "kind", "paused", "options"].includes(k),
          ),
        );
      } catch (error) {
        assert.equal(error.status, 400);
      }
    }),
  );
});

test("ruleInput takes GitHub logins and drops an empty limit", () => {
  const authors = ["github-actions[bot]", "octocat", "dev_acme", "Copilot"];
  assert.deepEqual(ruleInput(base({ authors })).authors, authors);
  for (const none of [undefined, []])
    assert.ok(!("authors" in ruleInput(base({ authors: none }))));
  assert.ok(!("authors" in ruleInput(base({ source: "plane", authors: [] }))));
});

test("ruleInput refuses names that are no login, duplicates and too many", () => {
  const refuses = (authors, extra) =>
    assert.throws(() => ruleInput(base({ authors, ...extra })), {
      message: serverMessages.tickets.invalidRuleAuthors,
      status: 400,
    });
  for (const name of [
    "",
    " octocat",
    "@octocat",
    "-octocat",
    "a b",
    "a/b",
    "octocat\n",
    "[bot]",
    "app[bot]x",
    "app[BOT] ",
    "x".repeat(40),
    "ghost",
    7,
    null,
  ])
    refuses([name]);
  for (const list of ["octocat", null, {}, 1]) refuses(list);
  refuses(["octocat", "OctoCat"]);
  const many = Array.from({ length: 21 }, (_, n) => `user${n}`);
  refuses(many);
  assert.equal(ruleInput(base({ authors: many.slice(0, 20) })).authors.length, 20);
  assert.equal(ruleInput(base({ authors: ["x".repeat(39)] })).authors.length, 1);
});

test("ruleInput refuses a creator limit on a Plane rule", () => {
  assert.throws(() => ruleInput(base({ source: "plane", authors: ["octocat"] })), {
    message: serverMessages.tickets.ruleAuthorsGithubOnly,
    status: 400,
  });
});

test("authorAllowed ignores case and never passes an unknown creator", () => {
  const bot = ["github-actions[bot]"];
  assert.equal(authorAllowed(undefined, {}), true);
  assert.equal(authorAllowed(bot, { author: "GitHub-Actions[bot]" }), true);
  // Someone may register the name without the suffix.
  assert.equal(authorAllowed(bot, { author: "github-actions" }), false);
  for (const author of [undefined, null, "", "ghost", {}])
    assert.equal(authorAllowed(bot, { author }), false);
  assert.equal(authorAllowed(["ghost"], { author: "ghost" }), false);
  assert.equal(authorAllowed(bot, undefined), false);
});
