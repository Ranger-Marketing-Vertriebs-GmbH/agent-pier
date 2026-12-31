import test from "node:test";
import assert from "node:assert/strict";
import { accountDialog } from "../../server/features/requests/claude-account-dialogs.js";
import {
  answeredBySwitch,
  switchStep,
} from "../../server/features/requests/claude-switch-answers.js";
import { folderTrustScreen } from "../../server/features/requests/claude-folder-trust.js";
import { startupScreen } from "../../server/features/requests/claude-startup-prompts.js";
import {
  claudeComposerBox,
  claudeComposerState,
} from "../../server/features/sessions/claude-composer.js";
import { parseSessionActivity } from "../../server/features/sessions/session-activity.js";
import {
  selected,
  switchFrames as frames,
} from "../fixtures/requests/claude-account-switch.js";
import { folderScreen358 } from "../fixtures/requests/claude-folder-trust.js";

const cwd = "/fixture/project";
const next = (step) => step && [step.dialog, step.key];

test("both account questions are read at every recorded width", () => {
  for (const [name, dialog, selected] of [
    ["owner100", "sessionOwner", "exit"],
    ["owner60", "sessionOwner", "exit"],
    ["owner40", "sessionOwner", "exit"],
    ["copy100", "sessionCopy", "cancel"],
    ["copy40", "sessionCopy", "cancel"],
  ]) {
    const found = accountDialog(frames[name].raw);
    assert.equal(found?.dialog, dialog, name);
    assert.equal(found.selected, selected, name);
    // Claude asks them after its receipt, so they count during a session too.
    const screen = startupScreen(frames[name].raw, cwd, { sessionOnly: true });
    assert.equal(screen?.dialog, dialog, name);
  }
});

test("a quoted or finished account question is none", () => {
  const owner = frames.owner100.raw;
  assert.equal(accountDialog(`${owner}\n${"─".repeat(100)}\n❯ \n`), null);
  assert.equal(accountDialog(owner.replace("▔".repeat(100), "")), null);
  assert.equal(accountDialog(owner.replace("❯ Exit", "  Exit")), null);
  assert.equal(accountDialog(frames.titled100.raw), null);
  for (const value of [null, "", "x".repeat(64001)])
    assert.equal(accountDialog(value), null);
});

test("a switch moves to its own answer and confirms only that", () => {
  const { owner100, copy100, titled100 } = frames;
  assert.deepEqual(next(switchStep(folderScreen358(cwd), cwd)), ["trust", "Down"]);
  assert.deepEqual(next(switchStep(folderScreen358(cwd, "trust"), cwd)), [
    "trust",
    "Enter",
  ]);
  assert.equal(switchStep(folderScreen358("/another/project"), cwd), null);
  assert.deepEqual(next(switchStep(owner100.raw, cwd)), ["sessionOwner", "Down"]);
  const login = selected("owner100", "Change login");
  assert.deepEqual(next(switchStep(login, cwd)), ["sessionOwner", "Down"]);
  const copy = selected("owner100", "Copy to");
  assert.deepEqual(next(switchStep(copy, cwd)), ["sessionOwner", "Enter"]);
  assert.deepEqual(next(switchStep(copy100.raw, cwd)), ["sessionCopy", "Up"]);
  const go = selected("copy100", "Continue");
  assert.deepEqual(next(switchStep(go, cwd)), ["sessionCopy", "Enter"]);
  assert.equal(switchStep(titled100.raw, cwd), null);
  for (const other of ["login", "theme", "apiKey", "unknown", "toString", undefined])
    assert.equal(answeredBySwitch(other), false);
});

test("the folder question is read with the address a terminal without links shows", () => {
  const address =
    "Learn more: https://code.claude.com/docs/en/permissions#project-allow-rules";
  for (const shown of [
    address.split("#")[0],
    address.split("#")[0].replace("docs/", "docs/\n "),
  ])
    assert.deepEqual(
      folderTrustScreen(folderScreen358(cwd).replace("Learn more", shown), cwd),
      { selected: "exit" },
    );
});

test("the prompt of a named session is the prompt, also in a narrow pane", () => {
  for (const name of ["titled100", "titled50", "titled38", "titled24"]) {
    const { raw, pane } = frames[name];
    assert.deepEqual(claudeComposerBox(raw, pane)?.rows.length, 1, name);
    assert.notEqual(claudeComposerState(raw, pane).state, "unknown", name);
    if (name !== "titled24")
      assert.equal(parseSessionActivity("claude", raw).state, "idle", name);
  }
});
