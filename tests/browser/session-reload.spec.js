import { test, expect } from "../helpers/browser-test.js";
import { sessionAction } from "../helpers/session-actions.js";
import { baseURL } from "../helpers/browser.js";
import { docScreenshot } from "../helpers/doc-screenshots.js";
import { recordApiRequests } from "../helpers/visibility.js";
import { serverMessages } from "../../server/lib/i18n/de.js";

async function fixture(page, language = "en", configure = () => {}) {
  const state = {
    session: {
      id: "reload",
      accountId: "local-codex",
      tool: "codex",
      createdAt: "2026-09-09",
      name: "Reload fixture",
      cwd: "/fixture",
      status: "running",
      restartGeneration: 0,
    },
    reload: {
      eligible: true,
      reason: null,
      nativeId: "native-fixture",
      activity: { state: "busy" },
      state: "idle",
    },
    posts: [],
    deletes: 0,
    inputs: [],
    gets: 0,
    sockets: 0,
    terminalInputs: [],
    holdPost: null,
    abortPost: false,
    rejectPost: false,
    assignedIds: [],
    tools: { state: "reload-required" },
    toolPuts: [],
  };
  configure(state);
  await page.addInitScript(
    (language) => localStorage.setItem("agentpier-language", language),
    language,
  );
  await page.route("**/api/**", async (route) => {
    const request = route.request(),
      path = new URL(request.url()).pathname;
    if (path === "/api/state")
      return route.fulfill({
        json: {
          tools: [{ id: "codex", name: "Codex", installed: true }],
          accounts: [],
          sessions: [state.session],
          home: "/fixture",
        },
      });
    if (path.endsWith("/reload")) {
      if (request.method() === "POST") {
        const body = request.postDataJSON();
        state.posts.push(body);
        if (state.abortPost) return route.abort();
        if (state.rejectPost)
          return route.fulfill({
            status: 409,
            json: { error: "Activity changed; acknowledge interruption" },
          });
        state.reload = {
          ...state.reload,
          state:
            body.mode === "when-idle"
              ? "waiting"
              : state.awaitingHooks
                ? "reloading"
                : "completed",
          requestId: body.requestId,
          modelFallback: state.modelFallback || null,
        };
        state.session.reload = { ...state.reload };
        if (body.mode === "now") state.session.restartGeneration++;
        if (state.failSwitch) {
          state.session.deliveryAccountId ||= state.session.accountId;
          state.session.accountId = body.targetAccountId || state.session.accountId;
          state.reload = {
            ...state.reload,
            state: "failed",
            accountId: state.session.accountId,
            targetAccountId: body.targetAccountId || null,
            accountTargets: [{ id: "local-codex", name: "Original account" }],
          };
          state.session.reload = { ...state.reload };
        }
        if (state.holdPost) {
          state.reload.state = "reloading";
          state.session.reload = { ...state.reload };
          await state.holdPost;
        }
      } else if (request.method() === "DELETE") {
        state.deletes++;
        state.reload = { ...state.reload, state: "idle" };
        state.session.reload = { ...state.reload };
      } else state.gets++;
      return route.fulfill({ json: state.reload });
    }
    if (path.endsWith("/tool-access")) {
      const tools = request.postDataJSON().tools;
      state.toolPuts.push(tools);
      if (state.holdTools) await state.holdTools;
      if (state.refuseTools)
        return route.fulfill({ status: 409, json: { error: "Grant refused" } });
      state.reload = {
        ...state.reload,
        tools: { ...state.reload.tools, granted: tools },
      };
      return route.fulfill({ json: { tools } });
    }
    if (path.endsWith("/ssh-accesses")) {
      if (request.method() === "PUT")
        state.assignedIds = request.postDataJSON().accessIds;
      return route.fulfill({
        json: {
          tools: state.tools,
          ...(state.agent ? { agent: state.agent } : {}),
          assignedIds: state.assignedIds,
          accesses: [
            {
              id: "ssh-one",
              name: "Build server",
              host: "build.example.test",
              username: "deploy",
              port: 22,
            },
          ],
          commands: state.assignedIds.map((id) => ({
            id,
            command: "fixture-helper --access ssh-one",
          })),
        },
      });
    }
    if (path.endsWith("/chat"))
      return route.fulfill({
        json: {
          availability: "ready",
          messages: [{ id: "prior", role: "assistant", text: "Existing answer" }],
          tasks: [],
        },
      });
    if (path.endsWith("/input")) state.inputs.push(request.postDataJSON());
    return route.fulfill({ json: {} });
  });
  await page.routeWebSocket("**/terminal", (socket) => {
    state.sockets++;
    socket.send(JSON.stringify({ type: "status", status: "running" }));
    socket.onMessage((message) => {
      const value = JSON.parse(message);
      if (value.type === "input") state.terminalInputs.push(value.data);
    });
  });
  await page.goto(baseURL + "/sessions/reload/chat");
  return state;
}
const dialog = (page) => page.getByRole("dialog");
const open = (page) => sessionAction(page, "Reload & resume");

test("pending reload lets users open the terminal and approve hooks", async ({
  page,
}) => {
  const state = await fixture(page);
  state.reload.activity = { state: "idle" };
  let finish;
  state.holdPost = new Promise((resolve) => {
    finish = resolve;
  });
  try {
    await open(page);
    await dialog(page).getByRole("button", { name: "Reload now", exact: true }).click();
    await expect(dialog(page)).toContainText("Sending reload request");
    await dialog(page)
      .getByRole("button", { name: "Open terminal", exact: true })
      .click();
    await expect(dialog(page)).not.toBeVisible();
    await expect.poll(() => state.sockets).toBeGreaterThan(0);
    await page.getByRole("button", { name: "Send Enter", exact: true }).click();
    await expect.poll(() => state.terminalInputs).toContain("\r");
    expect(state.posts).toHaveLength(1);
    expect(state.inputs).toEqual([]);
  } finally {
    finish();
  }
});

test("busy reload requires acknowledgement and preserves chat draft and history", async ({
  page,
}) => {
  await page.setViewportSize({ width: 390, height: 844 });
  const state = await fixture(page);
  const input = page.getByLabel("Message", { exact: true });
  await input.fill("Keep my draft");
  await open(page);
  const now = dialog(page).getByRole("button", { name: "Reload now", exact: true });
  await expect(now).toBeDisabled();
  await dialog(page).getByRole("checkbox").check();
  await page.screenshot({
    path: docScreenshot("docs/screenshots/session-reload-mobile.png"),
  });
  await now.click();
  // A reload that needs nothing more closes its dialog by itself.
  await expect(dialog(page)).not.toBeVisible();
  expect(state.posts).toHaveLength(1);
  expect(state.posts[0]).toMatchObject({ mode: "now", interrupt: true });
  await expect(input).toHaveValue("Keep my draft");
  await expect(page.getByText("Existing answer", { exact: true })).toBeVisible();
  expect(state.inputs).toEqual([]);
  expect(
    await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth),
  ).toBe(true);
});

test("a reload that could not keep the model says which model the session continues with", async ({
  page,
}) => {
  const state = await fixture(page);
  state.reload.activity = { state: "idle" };
  state.modelFallback = { displayed: "Mythos Preview", modelId: "claude-fable-5-2" };
  await open(page);
  await expect(dialog(page)).not.toContainText("could not be carried over");
  await dialog(page).getByRole("button", { name: "Reload now", exact: true }).click();
  await expect(dialog(page)).toContainText(
    'The model "Mythos Preview" could not be carried over. The session continues with claude-fable-5-2, the model it was started with.',
  );
  // The note keeps the dialog open; Close ends it.
  await dialog(page).getByRole("button", { name: "Close", exact: true }).click();
  await expect(dialog(page)).not.toBeVisible();
  state.modelFallback = { displayed: "Mythos Preview", modelId: null };
  state.reload.state = "idle";
  await open(page);
  await dialog(page).getByRole("button", { name: "Reload now", exact: true }).click();
  await expect(dialog(page)).toContainText(
    "The session continues with the CLI's default model.",
  );
});

test("queued reload remains visible after closing and can be cancelled", async ({
  page,
}) => {
  const state = await fixture(page);
  await open(page);
  await dialog(page)
    .getByRole("button", { name: "Wait until idle", exact: true })
    .click();
  await expect(dialog(page)).toContainText("Reload queued · waiting until idle");
  await dialog(page).getByRole("button", { name: "Close dialog", exact: true }).click();
  await expect(
    page.getByRole("button", { name: "Reload queued · waiting until idle", exact: true }),
  ).toBeVisible();
  await open(page);
  await dialog(page)
    .getByRole("button", { name: "Cancel queued reload", exact: true })
    .click();
  await expect(
    dialog(page).getByRole("button", { name: "Wait until idle", exact: true }),
  ).toBeVisible();
  expect(state.deletes).toBe(1);
  expect(state.posts[0]).toMatchObject({ mode: "when-idle", interrupt: false });
});

test("ambiguous POST retries the same request after closing the dialog", async ({
  page,
}) => {
  await page.addInitScript(() => {
    crypto.randomUUID = undefined;
  });
  const state = await fixture(page);
  state.reload.activity = { state: "idle" };
  state.abortPost = true;
  await open(page);
  await dialog(page).getByRole("button", { name: "Reload now", exact: true }).click();
  await expect(dialog(page).getByRole("alert")).toContainText("could not be confirmed");
  await dialog(page).getByRole("button", { name: "Close dialog", exact: true }).click();
  await open(page);
  state.abortPost = false;
  await dialog(page).getByRole("button", { name: "Retry request", exact: true }).click();
  await expect(dialog(page)).not.toBeVisible();
  expect(state.posts).toHaveLength(2);
  expect(state.posts[1]).toEqual(state.posts[0]);
  expect(state.posts[0].requestId).toMatch(
    /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/,
  );
});

test("SSH reload requires saved assignments and advanced commands stay collapsed", async ({
  page,
}) => {
  const state = await fixture(page);
  await sessionAction(page, "SSH accesses");
  await dialog(page)
    .getByRole("checkbox", { name: /Build server/ })
    .check();
  await expect(dialog(page)).toContainText("Save your host selection before reloading.");
  await expect(
    dialog(page).getByRole("button", { name: "Reload & resume", exact: true }),
  ).toBeDisabled();
  await dialog(page).getByRole("button", { name: "Save", exact: true }).click();
  await expect(
    dialog(page).getByText("fixture-helper --access ssh-one", { exact: true }),
  ).not.toBeVisible();
  await dialog(page)
    .getByRole("button", { name: "Reload & resume", exact: true })
    .click();
  await expect(
    dialog(page).getByRole("heading", { name: "Reload & resume", exact: true }),
  ).toBeVisible();
  expect(state.assignedIds).toEqual(["ssh-one"]);
  expect(state.posts).toEqual([]);
});

// AGENTPIER-547: a sandboxed session without SSH tools says why it needs a reload.
for (const [language, reload, plain] of [
  [
    "en",
    "This session runs in a sandbox, which gets SSH tools only if it can reach an SSH access when it starts.",
    "Plain ssh is not available in this session: a sandboxed session gets it with its SSH tools",
  ],
  [
    "de",
    "Diese Session läuft in einer Sandbox und erhält SSH-Tools nur, wenn sie beim Start einen SSH-Zugang erreichen kann.",
    "Direktes ssh ist in dieser Session nicht verfügbar: Eine Session in einer Sandbox erhält es mit ihren SSH-Tools",
  ],
]) {
  test(`a sandboxed session without SSH tools names the reason (${language})`, async ({
    page,
  }) => {
    await fixture(page, language, (initial) => {
      initial.session.sandbox = { profile: "default" };
      initial.agent = { state: "unavailable", reason: "not-eligible", aliases: {} };
    });
    await sessionAction(page, language === "en" ? "SSH accesses" : "SSH-Zugänge");
    await expect(dialog(page)).toContainText(reload);
    await expect(dialog(page)).toContainText(plain);
  });
}

test("an unsandboxed session keeps the short reload line", async ({ page }) => {
  await fixture(page, "en", (initial) => {
    initial.agent = { state: "unavailable", reason: "not-eligible", aliases: {} };
  });
  await sessionAction(page, "SSH accesses");
  await expect(dialog(page)).toContainText(
    "Reload this conversation to enable SSH tools.",
  );
  await expect(dialog(page)).toContainText("Plain ssh is not available in this session.");
  await expect(dialog(page)).not.toContainText("sandbox");
});

test("SSH readiness updates without losing unsaved choices", async ({
  page,
  liveStub,
}) => {
  const state = await fixture(page, "de");
  await page.setViewportSize({ width: 390, height: 844 });
  state.tools.state = "starting";
  const requests = recordApiRequests(page);
  await sessionAction(page, "SSH-Zugänge");
  await expect(dialog(page)).toContainText("Warte auf die Verbindung der CLI");
  // On a phone the dialog is one checklist.
  const choice = dialog(page).getByRole("checkbox", { name: "Build server" });
  await choice.check();
  // Starting tools follow the sampled job.ssh-tools topic; the page reads them once.
  await liveStub.waitForSubscribe("job.ssh-tools:reload");
  state.tools.state = "ready";
  await expect(dialog(page)).toContainText("SSH-Tools sind für diese Session bereit.");
  await expect.poll(() => liveStub.subscriptions()).not.toContain("job.ssh-tools:reload");
  expect(
    requests.list().filter((request) => request.path.endsWith("/ssh-accesses")),
  ).toHaveLength(1);
  await expect(choice).toBeChecked();
  await page.screenshot({ path: docScreenshot("docs/screenshots/ssh-tools-mobile.png") });
  expect(state.assignedIds).toEqual([]);
});

test("unverified native conversation disables reload and German copy is available", async ({
  page,
}) => {
  const state = await fixture(page, "de");
  state.reload.eligible = false;
  state.reload.reason = "native-session-unverified";
  await page.getByRole("button", { name: "Neu laden & fortsetzen", exact: true }).click();
  await expect(dialog(page)).toContainText(
    "Die native Unterhaltung ist noch nicht verifiziert.",
  );
  await expect(
    dialog(page).getByRole("button", { name: "Jetzt neu laden", exact: true }),
  ).toHaveCount(0);
  expect(state.posts).toEqual([]);
});

test("an ended session that cannot resume offers a new session in its folder", async ({
  page,
}) => {
  const state = await fixture(page, "en", (state) => {
    state.session.status = "stopped";
    state.reload.eligible = false;
    state.reload.reason = "native-session-unverified";
  });
  await open(page);
  await expect(dialog(page)).toContainText("This session has ended");
  await expect(dialog(page)).not.toContainText("running process");
  await expect(
    dialog(page).getByRole("button", { name: "Remove session", exact: true }),
  ).toBeVisible();
  await dialog(page)
    .getByRole("button", { name: "New session in this folder", exact: true })
    .click();
  await expect(dialog(page)).toHaveAccessibleName("New session");
  await expect(page.getByLabel("Working directory", { exact: true })).toHaveValue(
    "/fixture",
  );
  await expect(page.getByLabel("CLI", { exact: true })).toHaveValue("codex");
  expect(state.posts).toEqual([]);
});

test("confirmed validation rejection allows a corrected new request and stays visible during polling", async ({
  page,
}) => {
  const state = await fixture(page);
  state.reload.activity = { state: "idle" };
  state.rejectPost = true;
  await open(page);
  await dialog(page).getByRole("button", { name: "Reload now", exact: true }).click();
  await expect(dialog(page).getByRole("alert")).toContainText("Activity changed");
  const gets = state.gets;
  await expect.poll(() => state.gets).toBeGreaterThan(gets);
  await expect(dialog(page).getByRole("alert")).toContainText("Activity changed");
  await expect(
    dialog(page).getByRole("button", { name: "Retry request", exact: true }),
  ).toHaveCount(0);
  state.rejectPost = false;
  await dialog(page)
    .getByRole("button", { name: "Wait until idle", exact: true })
    .click();
  await expect(dialog(page)).toContainText("Reload queued");
  expect(state.posts).toHaveLength(2);
  expect(state.posts[1].requestId).not.toBe(state.posts[0].requestId);
});

// The persisted state of an earlier reload is `completed`: a refused request must not
// close the dialog on it and hide the error.
test("a refused request after an earlier completed reload keeps the dialog open", async ({
  page,
}) => {
  const state = await fixture(page);
  state.reload = {
    ...state.reload,
    activity: { state: "idle" },
    state: "completed",
    requestId: "earlier",
  };
  state.rejectPost = true;
  await open(page);
  await dialog(page).getByRole("button", { name: "Reload now", exact: true }).click();
  await expect(dialog(page).getByRole("alert")).toContainText("Activity changed");
  expect(state.posts).toHaveLength(1);
  // Long enough for a close to have happened.
  await page.waitForTimeout(500);
  await expect(dialog(page)).toBeVisible();
  await expect(dialog(page).getByRole("alert")).toContainText("Activity changed");
  // The next request that succeeds closes it.
  state.rejectPost = false;
  await dialog(page).getByRole("button", { name: "Reload now", exact: true }).click();
  await expect(dialog(page)).not.toBeVisible();
  expect(state.posts).toHaveLength(2);
});

test("successful reload reconnects the terminal using its public restart generation", async ({
  page,
}) => {
  const state = await fixture(page);
  state.reload.activity = { state: "idle" };
  await page.getByRole("button", { name: "Terminal", exact: true }).click();
  await expect.poll(() => state.sockets).toBe(1);
  await open(page);
  await dialog(page).getByRole("button", { name: "Reload now", exact: true }).click();
  await expect(dialog(page)).not.toBeVisible();
  await expect.poll(() => state.sockets).toBe(2);
  expect(state.session.restartGeneration).toBe(1);
  expect(state.inputs).toEqual([]);
});

for (const tool of ["codex", "claude"]) {
  test(`${tool} account switch sends selected target and retains the draft`, async ({
    page,
  }) => {
    await page.setViewportSize({ width: 390, height: 844 });
    const state = await fixture(page, "en", (initial) => {
      initial.session.tool = tool;
      initial.reload.activity = { state: "idle" };
      initial.reload.accountTargets = [{ id: "second-account", name: "Second account" }];
    });
    const input = page.getByLabel("Message", { exact: true });
    await input.fill("Keep this draft across accounts");
    await sessionAction(page, "Continue with another account");
    const now = dialog(page).getByRole("button", {
      name: "Switch account & resume",
      exact: true,
    });
    await expect(now).toBeDisabled();
    await dialog(page)
      .getByLabel("Target account", { exact: true })
      .selectOption("second-account");
    await page.screenshot({ path: `.cache/session-account-switch-${tool}.png` });
    await now.click();
    expect(state.posts[0]).toMatchObject({
      mode: "now",
      targetAccountId: "second-account",
    });
    state.session.deliveryAccountId = state.session.accountId;
    state.session.accountId = "second-account";
    await page.reload();
    await expect(input).toHaveValue("Keep this draft across accounts");
    expect(state.inputs).toEqual([]);
  });
}

test("a failed account startup can retry the current target without switching again", async ({
  page,
}) => {
  const state = await fixture(page);
  state.reload.activity = { state: "idle" };
  state.reload.accountTargets = [{ id: "second-account", name: "Second account" }];
  state.failSwitch = true;
  await sessionAction(page, "Continue with another account");
  await dialog(page)
    .getByLabel("Target account", { exact: true })
    .selectOption("second-account");
  await dialog(page)
    .getByRole("button", { name: "Switch account & resume", exact: true })
    .click();
  const retry = dialog(page).getByRole("button", {
    name: "Retry with current account",
    exact: true,
  });
  await expect(retry).toBeEnabled();
  await retry.click();
  await expect(retry).toBeEnabled();
  state.failSwitch = false;
  await retry.click();
  expect(state.posts).toHaveLength(3);
  expect(state.posts[1].targetAccountId).toBeUndefined();
  await expect(dialog(page)).not.toBeVisible();
});

const refusals = {
  de: "nono hat ihr Sandbox-Profil nicht bestätigt",
  en: "nono did not confirm its sandbox profile",
};
for (const [language, text] of Object.entries(refusals))
  test(`a failed reload says why the sandbox refused it (${language})`, async ({
    page,
  }) => {
    await fixture(page, language, (state) => {
      Object.assign(state.reload, {
        state: "failed",
        cause: serverMessages.sessions.sandboxProfileUnverified,
      });
      state.session.reload = { state: "failed" };
    });
    await page.locator(".session-reload-notice button").click();
    await expect(dialog(page).getByRole("alert")).toHaveCount(2);
    await expect(dialog(page).getByRole("alert").last()).toContainText(text);
  });

// A reload passes through "reloading" for a moment even when nothing needs approval:
// the view the user was in stays, and only a reload that keeps running opens the terminal.
test("a reload that keeps running opens the terminal for delayed hook approval", async ({
  page,
}) => {
  const state = await fixture(page);
  state.reload.activity = { state: "idle" };
  state.awaitingHooks = true;
  await page.clock.install();
  await open(page);
  await dialog(page).getByRole("button", { name: "Reload now", exact: true }).click();
  await expect(dialog(page)).toContainText("Waiting for the resumed conversation");
  await page.clock.fastForward(9_000);
  await expect(dialog(page)).toBeVisible();
  await expect(page).toHaveURL(/\/sessions\/reload\/chat$/);
  expect(state.sockets).toBe(0);
  await page.clock.fastForward(1_500);
  await expect(dialog(page)).not.toBeVisible();
  await expect.poll(() => state.sockets).toBeGreaterThan(0);
  await page.getByRole("button", { name: "Send Enter", exact: true }).click();
  await expect.poll(() => state.terminalInputs).toContain("\r");
  expect(state.posts).toHaveLength(1);
});

test("a reload that completes closes its dialog and keeps the chat view open", async ({
  page,
  liveStub,
}) => {
  const state = await fixture(page);
  state.reload.activity = { state: "idle" };
  state.awaitingHooks = true;
  await page.clock.install();
  await open(page);
  await liveStub.waitForSubscribe("session.reload:reload");
  await dialog(page).getByRole("button", { name: "Reload now", exact: true }).click();
  await expect(dialog(page)).toContainText("Waiting for the resumed conversation");
  await page.clock.fastForward(5_000);
  state.reload = { ...state.reload, state: "completed" };
  state.session.reload = { ...state.reload };
  await expect(dialog(page)).not.toBeVisible();
  await page.clock.fastForward(30_000);
  await expect(page).toHaveURL(/\/sessions\/reload\/chat$/);
  await expect(page.getByText("Existing answer")).toBeVisible();
  expect(state.sockets).toBe(0);
});

// The dialog follows the live session.reload topic (answered here from the REST mock):
// a reload queued elsewhere shows without a read of its own.
test("the reload dialog follows the pushed state and reads nothing itself", async ({
  page,
  liveStub,
}) => {
  const state = await fixture(page);
  const requests = recordApiRequests(page);
  await open(page);
  await expect(
    dialog(page).getByRole("button", { name: "Wait until idle", exact: true }),
  ).toBeVisible();
  await liveStub.waitForSubscribe("session.reload:reload");
  state.reload = { ...state.reload, state: "waiting", requestId: "elsewhere" };
  await expect(dialog(page)).toContainText("Reload queued · waiting until idle");
  expect(requests.list().filter((request) => request.path.endsWith("/reload"))).toEqual(
    [],
  );
});

// A push that arrives while the request is sent is dropped; when it was newer than
// the request's answer, the dialog reads the reload once more afterwards.
test("a newer state pushed during the request is shown after its answer", async ({
  page,
  liveStub,
}) => {
  const state = await fixture(page);
  await page.route("**/api/sessions/reload/reload", async (route) => {
    if (route.request().method() !== "POST") return route.fallback();
    const { requestId } = route.request().postDataJSON();
    // The queued reload already ran: the stub pushes `completed` during the request.
    state.reload = { ...state.reload, state: "completed", requestId };
    await new Promise((resolve) => setTimeout(resolve, 3000));
    await route.fulfill({ json: { ...state.reload, state: "waiting" } });
  });
  await open(page);
  await liveStub.waitForSubscribe("session.reload:reload");
  await dialog(page)
    .getByRole("button", { name: "Wait until idle", exact: true })
    .click();
  // The completed reload read afterwards closes the dialog.
  await expect(dialog(page)).not.toBeVisible({ timeout: 8000 });
});

test("a reload held by a hook review names it and warns about the model only once back", async ({
  page,
  liveStub,
}) => {
  const state = await fixture(page);
  state.reload.activity = { state: "idle" };
  state.awaitingHooks = true;
  state.modelFallback = { displayed: "~openai/gpt-sol-latest", modelId: null };
  await page.clock.install();
  await open(page);
  await liveStub.waitForSubscribe("session.reload:reload");
  await dialog(page).getByRole("button", { name: "Reload now", exact: true }).click();
  await expect(dialog(page)).toContainText("Waiting for the resumed conversation");
  state.reload = { ...state.reload, prompt: { kind: "hook-review" } };
  await expect(dialog(page)).toContainText(
    "Codex asks to review a new or changed hook: choose “Trust all and continue” in the terminal.",
  );
  await expect(dialog(page)).not.toContainText("could not be carried over");
  // A named prompt keeps the dialog instead of switching to the terminal.
  await page.clock.fastForward(15_000);
  await expect(dialog(page)).toBeVisible();
  expect(state.sockets).toBe(0);
  // Back at its prompt, the CLI showed its model: no note, the dialog closes.
  state.reload = {
    ...state.reload,
    state: "completed",
    prompt: null,
    modelFallback: null,
  };
  await expect(dialog(page)).not.toBeVisible();
});

test("a model note checked after the reload keeps the dialog open with Close", async ({
  page,
  liveStub,
}) => {
  const state = await fixture(page);
  state.reload.activity = { state: "idle" };
  state.awaitingHooks = true;
  state.modelFallback = { displayed: "Mythos Preview", modelId: null };
  await open(page);
  await liveStub.waitForSubscribe("session.reload:reload");
  await dialog(page).getByRole("button", { name: "Reload now", exact: true }).click();
  await expect(dialog(page)).toContainText("Waiting for the resumed conversation");
  await expect(dialog(page)).not.toContainText("could not be carried over");
  state.reload = { ...state.reload, state: "completed" };
  await expect(dialog(page)).toContainText(
    "The session continues with the CLI's default model.",
  );
  await dialog(page).getByRole("button", { name: "Close", exact: true }).click();
  await expect(dialog(page)).not.toBeVisible();
});

test("REA and Craft Anything are switched per session and saved at once", async ({
  page,
}) => {
  const state = await fixture(page, "en", (state) => {
    state.reload.activity = { state: "idle" };
    state.reload.tools = { available: ["rea", "craft-anything"], granted: [] };
  });
  await open(page);
  const craft = dialog(page).getByRole("switch", { name: "Craft Anything", exact: true });
  const rea = dialog(page).getByRole("switch", { name: "REA", exact: true });
  await expect(craft).not.toBeChecked();
  await expect(rea).not.toBeChecked();
  await expect(craft).toHaveAccessibleDescription(/Saved at once/);
  await craft.check();
  await expect.poll(() => state.toolPuts).toEqual([["craft-anything"]]);
  await expect(craft).toBeChecked();
  await dialog(page).getByRole("button", { name: "Reload now", exact: true }).click();
  await expect.poll(() => state.posts.length).toBe(1);
});

test("a refused grant change returns the switch and shows the error", async ({
  page,
}) => {
  const state = await fixture(page, "en", (state) => {
    state.reload.activity = { state: "idle" };
    state.reload.tools = { available: ["rea"], granted: ["rea", "craft-anything"] };
    state.refuseTools = true;
  });
  await open(page);
  const rea = dialog(page).getByRole("switch", { name: "REA", exact: true });
  // Granted but no longer installed: kept, with a note.
  await expect(
    dialog(page).getByText("Not installed: the grant applies once the tool is back."),
  ).toBeVisible();
  // A click, not uncheck(): that one fails when the refusal has returned the switch
  // before it reads the state back.
  await rea.click();
  await expect(dialog(page).getByRole("alert")).toContainText("Grant refused");
  await expect(rea).toBeChecked();
  expect(state.toolPuts).toEqual([["craft-anything"]]);
});

test("reload waits until a switched grant is saved", async ({ page }) => {
  let release;
  const state = await fixture(page, "en", (state) => {
    state.reload.activity = { state: "idle" };
    state.reload.tools = { available: ["rea"], granted: [] };
    state.holdTools = new Promise((resolve) => (release = resolve));
  });
  await open(page);
  const now = dialog(page).getByRole("button", { name: "Reload now", exact: true });
  const queue = dialog(page).getByRole("button", {
    name: "Wait until idle",
    exact: true,
  });
  await expect(now).toBeEnabled();
  await dialog(page).getByRole("switch", { name: "REA", exact: true }).check();
  await expect.poll(() => state.toolPuts).toEqual([["rea"]]);
  // The reload would start with the grant saved before the switch.
  await expect(now).toBeDisabled();
  await expect(queue).toBeDisabled();
  release();
  await expect(now).toBeEnabled();
  await now.click();
  await expect.poll(() => state.posts.length).toBe(1);
});
