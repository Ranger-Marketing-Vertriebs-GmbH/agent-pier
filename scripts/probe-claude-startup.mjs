import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { setTimeout as delay } from "node:timers/promises";
import fs from "node:fs/promises";
import path from "node:path";

// Claude 2.1.319 replaced "? for shortcuts" with the permission mode footer.
const shortcutsFooter = (screen) =>
  screen.includes("for shortcuts") || screen.includes("(shift+tab to cycle)");

export const startupRequestsEnabled = (options) =>
  ["--hook-trust", "--folder-trust", "--fresh-profile"].some((o) => options.includes(o));
/** --fresh-profile keeps Claude's first-run onboarding (theme, API key, notes). */
export async function seedClaudeProfile(configDir, options) {
  if (options.includes("--fresh-profile")) return;
  await fs.writeFile(
    path.join(configDir, ".claude.json"),
    JSON.stringify({ hasCompletedOnboarding: true, theme: "dark" }),
  );
}

export async function prepareClaude({
  fixture,
  session,
  capture,
  keys,
  options,
  waitFor,
}) {
  const fresh = options.includes("--fresh-profile");
  const folder = fresh || options.includes("--folder-trust");
  const manager = fixture.application.sessions;
  const target = `${manager.target(session.id)}:0`;
  if (folder) await manager.tmux(["resize-window", "-t", target, "-x", "50", "-y", "35"]);
  if (fresh) await walkOnboarding({ fixture, session, capture, waitFor });
  const frame = await waitFor(capture, (screen) =>
    screen.includes("Yes, I trust this folder"),
  );
  let heldDelivery;
  if (folder) {
    const reqs = await fixture.application.requests.list(session.id);
    const request = reqs.requests.find((r) => r.presentation === "claudeFolderTrust");
    assert.ok(request, frame.replaceAll(fixture.root, "<fixture>"));
    const deliveryId = randomUUID(),
      text = "AP_PROBE_FOLDER_TRUST";
    const deliveryScope = JSON.stringify([
      session.id,
      session.accountId,
      session.tool,
      session.createdAt || null,
    ]);
    const blocked = await fixture.request(`/api/sessions/${session.id}/input`, {
      method: "POST",
      body: { deliveryId, deliveryScope, text, submit: true },
    });
    // The message waits for the startup approval; nothing reaches the dialog.
    const held = await blocked.json();
    assert.equal(held.status, "pending", JSON.stringify(held));
    // Behind the messages still held from the first-run dialogs, if any.
    assert.equal(held.waiting, fresh ? "queue" : "request", JSON.stringify(held));
    assert.equal(
      fixture.application.chatDelivery.read(
        fixture.application.chatDelivery.file(session.id, deliveryId),
      ).journal.phase,
      "reserved",
    );
    const result = await fixture.request(
      `/api/sessions/${session.id}/requests/${request.id}/answer`,
      { method: "POST", body: { choice: "trust", expectedRevision: request.revision } },
    );
    const answer = await result.json();
    if (result.status !== 200)
      console.error((await capture()).replaceAll(fixture.root, "<fixture>"));
    assert.equal(result.status, 200, JSON.stringify(answer));
    heldDelivery = deliveryId;
    await manager.tmux(["resize-window", "-t", target, "-x", "120", "-y", "35"]);
  } else {
    await delay(750);
    await keys(...(/❯[^\n]*Yes, I trust/.test(frame) ? ["Enter"] : ["Down", "Enter"]));
  }
  const auth = await waitFor(
    capture,
    (screen) => screen.includes("custom API key") || shortcutsFooter(screen),
  );
  if (auth.includes("custom API key")) {
    await delay(750);
    await keys("Up", "Enter");
  }
  await waitFor(capture, (screen) => shortcutsFooter(screen));
  if (heldDelivery) {
    // The API key dialog after the trust was answered in the terminal: the held
    // message must still be delivered on its own, without a retry.
    const receipt = () =>
      fixture.application.chatDelivery.read(
        fixture.application.chatDelivery.file(session.id, heldDelivery),
      );
    // It may wait behind a later startup notice too; "uncertain" still waits there.
    await waitFor(
      receipt,
      (value) => ["handed-off", "accepted", "rejected"].includes(value.status),
      30000,
    );
    assert.ok(
      ["handed-off", "accepted"].includes(receipt().status),
      JSON.stringify(receipt()),
    );
    await waitFor(capture, (screen) =>
      screen.includes("Synthetic response complete: AP_PROBE_FOLDER_TRUST"),
    );
    console.log(
      JSON.stringify({
        folderTrust: {
          nativeApproval: true,
          mobileWidth: 50,
          heldBeforePaste: true,
          deliveredAfterTerminalAnswer: true,
          accepted: true,
        },
      }),
    );
  }
}

/** Answers Claude's first-run dialogs only through chat requests; chat sends wait. */
async function walkOnboarding({ fixture, session, capture, waitFor }) {
  const steps = [
    ["theme", "Choose the text style", "3"],
    ["apiKey", "Do you want to use this API key?", "yes"],
    ["securityNotes", "Press Enter to continue", "continue"],
  ];
  const walked = [];
  for (const [dialog, marker, choice] of steps) {
    await waitFor(capture, (screen) => screen.replace(/\s+/g, " ").includes(marker));
    const find = (list) =>
      list.requests.find(
        (r) => r.presentation === "claudeStartupPrompt" && r.subject.dialog === dialog,
      );
    const request = find(
      await waitFor(() => fixture.application.requests.list(session.id), find),
    );
    const deliveryId = randomUUID();
    const blocked = await fixture.request(`/api/sessions/${session.id}/input`, {
      method: "POST",
      body: {
        deliveryId,
        deliveryScope: JSON.stringify([
          session.id,
          session.accountId,
          session.tool,
          session.createdAt || null,
        ]),
        text: `AP_PROBE_${dialog.toUpperCase()}`,
        submit: true,
      },
    });
    // The message waits for the startup dialog, later ones behind the first;
    // nothing reaches the dialog.
    const held = await blocked.json();
    assert.equal(held.status, "pending", `${dialog} ${JSON.stringify(held)}`);
    assert.equal(
      held.waiting,
      walked.length ? "queue" : "request",
      `${dialog} ${JSON.stringify(held)}`,
    );
    assert.equal(
      fixture.application.chatDelivery.read(
        fixture.application.chatDelivery.file(session.id, deliveryId),
      ).journal.phase,
      "reserved",
      dialog,
    );
    const result = await fixture.request(
      `/api/sessions/${session.id}/requests/${request.id}/answer`,
      { method: "POST", body: { choice, expectedRevision: request.revision } },
    );
    const answer = await result.json();
    if (result.status !== 200)
      console.error((await capture()).replaceAll(fixture.root, "<fixture>"));
    assert.equal(result.status, 200, JSON.stringify(answer));
    walked.push({ dialog, choice, heldChatSend: true });
  }
  console.log(JSON.stringify({ onboarding: walked }));
}
