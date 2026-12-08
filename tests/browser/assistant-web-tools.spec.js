import { test, expect } from "../helpers/browser-test.js";
import { baseURL } from "../helpers/browser.js";
import { wizardFinish, wizardToIdentity } from "../helpers/agent-wizard-browser.js";
import { settingsPath } from "../helpers/agent-settings-page.js";
import { save, setup } from "./assistant-web-tools-fixture.js";
import { openAccountItem } from "../helpers/accounts-browser.js";

for (const [label, use] of [
  ["desktop", {}],
  ["phone", { viewport: { width: 390, height: 844 }, hasTouch: true, isMobile: true }],
]) {
  test.describe(label, () => {
    test.use(use);

    test("capability switches send the full capabilities object", async ({ page }) => {
      const state = await setup(page);
      await page.goto(baseURL + settingsPath("capabilities"));
      await expect(page.getByText("Memory & reminders")).toBeVisible();
      await expect(page.getByText("Web & documents")).toBeVisible();
      await page.getByLabel("Search the web").check();
      await page.getByLabel("Read web pages").check();
      await page.getByLabel("Read images").check();
      await page.getByLabel("Remember information").check();
      await expect(page.getByLabel("Use a browser")).toBeEnabled();
      if (label === "phone") {
        const box = await page
          .locator("#agent-settings-tabpanel-capabilities")
          .boundingBox();
        expect(box.width).toBeLessThanOrEqual(390);
        expect(
          await page.evaluate(
            () => document.documentElement.scrollWidth <= window.innerWidth,
          ),
        ).toBe(true);
      }
      await save(page).click();
      await expect.poll(() => state.patches.length).toBe(1);
      expect(state.patches[0].capabilities).toEqual({
        memory: true,
        reminders: false,
        webSearch: true,
        webFetch: true,
        browser: false,
        documents: true,
        readPdfs: false,
        createImages: false,
      });
      expect(state.patches[0].confirmRestart).toBeUndefined();
    });

    test("the wizard switches web tools on right after creating the agent", async ({
      page,
    }) => {
      const state = await setup(page);
      const patched = [];
      await page.route("**/api/assistants/fresh", (route) => {
        patched.push(route.request().postDataJSON());
        return route.fulfill({ json: { id: "fresh", revision: 2 } });
      });
      await page.goto(baseURL + "/agents");
      await page.getByRole("main").getByRole("link", { name: "New agent" }).click();
      await wizardToIdentity(page);
      await page.getByLabel("Name", { exact: true }).fill("Fresh");
      await page.getByLabel("Model connection").selectOption("router");
      await page.getByRole("textbox", { name: "Model ID" }).fill("model");
      // The Researcher profile (preselected) switches the web tools on; they stay editable.
      await wizardFinish(page, { keepProfile: true });
      await expect.poll(() => state.creates.length).toBe(1);
      // A new agent starts with web tools off; they follow with the capabilities step.
      expect(state.creates[0].capabilities).toMatchObject({
        memory: true,
        webSearch: false,
        webFetch: false,
        browser: false,
        documents: false,
      });
      // The capabilities, then the default check-ins every 30 minutes.
      await expect.poll(() => patched.length).toBe(2);
      expect(patched[1].heartbeat).toMatchObject({ enabled: true, interval: "30m" });
      expect(patched[0].capabilities).toMatchObject({
        memory: true,
        reminders: true,
        webSearch: true,
        webFetch: true,
        documents: true,
        readPdfs: true,
        browser: false,
        createImages: false,
      });
    });

    test("creating images needs a signed-in ChatGPT account", async ({ page }) => {
      await setup(page);
      await page.goto(baseURL + settingsPath("capabilities"));
      const images = page.getByLabel("Create images");
      await expect(images).toBeDisabled();
      await expect(
        page.getByText(
          "Connect a ChatGPT account under Connections › Model access to create images.",
        ),
      ).toBeVisible();
    });

    test("with a ChatGPT account the image switch saves like the web tools", async ({
      page,
    }) => {
      const state = await setup(page, {
        models: [
          {
            id: "openclaw:abc",
            name: "ChatGPT",
            providerId: "openai-chatgpt",
            available: true,
          },
        ],
      });
      await page.goto(baseURL + settingsPath("capabilities"));
      await expect(
        page.getByText(
          "Creates and edits images with your ChatGPT account (gpt-image-2) and hands them to you in the chat.",
        ),
      ).toBeVisible();
      await page.getByLabel("Create images").check();
      await save(page).click();
      await expect.poll(() => state.patches.length).toBe(1);
      expect(state.patches[0].capabilities).toMatchObject({ createImages: true });
    });

    test("a signed-in account counts while the agent service is away", async ({
      page,
    }) => {
      await setup(page, {
        models: [
          {
            id: "openclaw:abc",
            name: "ChatGPT",
            providerId: "openai-chatgpt",
            available: false,
            signedIn: true,
          },
        ],
      });
      await page.goto(baseURL + settingsPath("capabilities"));
      await expect(page.getByLabel("Create images")).toBeEnabled();
    });

    test("the browser switch is disabled and explained without a browser", async ({
      page,
    }) => {
      await setup(page, { browser: { available: false } });
      await page.goto(baseURL + settingsPath("capabilities"));
      const browser = page.getByLabel("Use a browser");
      await expect(browser).toBeDisabled();
      await expect(page.getByText("No supported browser found")).toBeVisible();
      await expect(page.getByLabel("Read web pages")).toBeEnabled();
    });

    test("the agent's browser gets a visible window, a running badge and a reset", async ({
      page,
    }) => {
      const state = await setup(page, {
        assistant: { capabilities: { browser: true }, browserRunning: true },
        browser: { available: true, name: "Brave", visible: { available: true } },
      });
      await page.goto(baseURL + settingsPath("capabilities"));
      await expect(page.getByText("Agent browser", { exact: true })).toBeVisible();
      await expect(page.locator(".assistant-shell-chip.browser")).toHaveText(
        "Browser running",
      );
      const visible = page.getByLabel("Visible browser");
      await expect(visible).toBeEnabled();
      await visible.check();
      await save(page).click();
      await expect.poll(() => state.patches.length).toBe(1);
      expect(state.patches[0]).toMatchObject({ browserVisible: true });
      expect(state.patches[0].capabilities).toBeUndefined();
      await page.getByRole("button", { name: /Reset browser profile/ }).click();
      await page.getByRole("button", { name: "Reset profile" }).click();
      await expect.poll(() => state.resets).toBe(1);
      await expect(page.getByText("The browser profile was deleted.")).toBeVisible();
    });

    test("an archived agent offers the reset only for a stored profile", async ({
      page,
    }) => {
      const archived = {
        capabilities: { browser: true },
        archivedAt: "2026-10-01T00:00:00Z",
      };
      await setup(page, { assistant: archived });
      await page.goto(baseURL + settingsPath("capabilities"));
      await expect(page.getByText("Memory & reminders")).toBeVisible();
      await expect(
        page.getByRole("button", { name: /Reset browser profile/ }),
      ).toHaveCount(0);
      await page.unrouteAll({ behavior: "ignoreErrors" });
      const state = await setup(page, { assistant: archived, stored: true });
      await page.reload();
      await page.getByRole("button", { name: /Reset browser profile/ }).click();
      await page.getByRole("button", { name: "Reset profile" }).click();
      await expect.poll(() => state.resets).toBe(1);
      await expect(page.getByLabel("Visible browser")).toHaveCount(0);
    });

    test("the agent browser installs with one click and asks to restart", async ({
      page,
    }) => {
      const state = await setup(page, {
        assistant: { capabilities: { browser: true } },
        browser: {
          available: true,
          name: "Chrome",
          visible: { available: false, reason: "noApp" },
          installable: true,
        },
        installedBrowser: {
          available: true,
          name: "Chrome for Testing",
          visible: { available: true },
          managed: true,
          installable: true,
          restartNeeded: true,
        },
      });
      let polls = 0;
      const job = (status, message) => ({
        tool: "chromium",
        status,
        message,
        installer: "chrome-for-testing",
      });
      await page.route(/\/api\/tool/, (route) => {
        const path = new URL(route.request().url()).pathname;
        if (path === "/api/tools/chromium/install")
          return route.fulfill({
            status: 202,
            json: job("running", "Browser wird entpackt …"),
          });
        // Two progress answers, then the finished installation.
        const done = ++polls > 2;
        if (done) state.installed = true;
        return route.fulfill({
          json: {
            busy: !done,
            installations: [
              done
                ? job("succeeded", "Browser installiert und geprüft.")
                : job(
                    "running",
                    `Chrome for Testing wird geladen und per SHA-256 geprüft … ${polls * 40} %`,
                  ),
            ],
          },
        });
      });
      await page.goto(baseURL + settingsPath("capabilities"));
      await expect(page.getByLabel("Visible browser")).toBeDisabled();
      await page.getByRole("button", { name: /Install browser/ }).click();
      await expect(
        page.getByText(/Downloading Chrome for Testing and checking its SHA-256 … \d+ %/),
      ).toBeVisible();
      await expect(page.getByLabel("Visible browser")).toBeEnabled({ timeout: 15000 });
      await page.getByRole("button", { name: /Restart agent service/ }).click();
      await page.getByRole("button", { name: "Restart", exact: true }).click();
      await expect.poll(() => state.restarts).toBe(1);
    });

    // The row follows job.tool:chromium only while its install runs; switched on again,
    // the topic still holds the failed first job, which must not end the second one.
    test("a second browser install shows its own progress, not the failed first one", async ({
      page,
    }) => {
      await setup(page, {
        assistant: { capabilities: { browser: true } },
        browser: {
          available: true,
          name: "Chrome",
          visible: { available: false, reason: "noApp" },
          installable: true,
        },
      });
      let installs = 0;
      const job = (status, message) => ({
        tool: "chromium",
        status,
        message,
        installer: "chrome-for-testing",
        startedAt: `2026-10-28T10:00:0${installs}Z`,
      });
      await page.route(/\/api\/tool/, (route) => {
        const path = new URL(route.request().url()).pathname;
        if (path === "/api/tools/chromium/install") {
          installs += 1;
          return route.fulfill({
            status: 202,
            json: job("running", "Browser wird entpackt …"),
          });
        }
        return route.fulfill({
          json: {
            busy: installs === 2,
            installations: [
              installs === 2
                ? job(
                    "running",
                    "Chrome for Testing wird geladen und per SHA-256 geprüft … 40 %",
                  )
                : job("failed", "Second install fixture failure"),
            ],
          },
        });
      });
      await page.goto(baseURL + settingsPath("capabilities"));
      const install = page.getByRole("button", { name: /Install browser/ });
      await install.click();
      await expect(page.getByText("Second install fixture failure")).toBeVisible();
      await install.click();
      await expect(
        page.getByText(/Downloading Chrome for Testing and checking its SHA-256 … 40 %/),
      ).toBeVisible();
      await expect(page.getByText("Second install fixture failure")).toHaveCount(0);
    });

    test("a visible window explains the missing agent browser app", async ({ page }) => {
      await setup(page, {
        assistant: { capabilities: { browser: true } },
        browser: {
          available: true,
          name: "Chrome",
          visible: { available: false, reason: "noApp" },
        },
      });
      await page.goto(baseURL + settingsPath("capabilities"));
      await expect(page.getByLabel("Visible browser")).toBeDisabled();
      await expect(page.getByText("install Brave or Chromium yourself")).toBeVisible();
      await expect(page.locator(".assistant-shell-chip.browser")).toHaveCount(0);
    });

    test("a browser app that cannot start names the cause and what helps", async ({
      page,
    }) => {
      await setup(page, {
        assistant: { capabilities: { browser: true } },
        browser: {
          available: true,
          name: "Chrome",
          visible: { available: false, reason: "noApp" },
          launch: { name: "Chromium", problem: "sandbox", usable: true },
        },
      });
      await page.goto(baseURL + settingsPath("capabilities"));
      await expect(page.getByText("Chromium does not start")).toBeVisible();
      const hint = page.getByText("The system blocks the browser's sandbox");
      await expect(hint).toBeVisible();
      await expect(hint).toContainText("Install Google Chrome");
      await expect(hint).toContainText("docs/linux.md");
      await expect(hint).toContainText("The agents use Chrome instead.");
    });

    test("web search is explained while the provider is not configured", async ({
      page,
    }) => {
      await setup(page, { search: { provider: "brave", ready: false } });
      await page.goto(baseURL + settingsPath("capabilities"));
      await expect(page.getByLabel("Search the web")).toBeDisabled();
      await expect(page.getByText("Web search is not set up")).toBeVisible();
    });

    test("a restart-required answer asks first and resubmits once confirmed", async ({
      page,
    }) => {
      const state = await setup(page, { restartFirst: true });
      await page.goto(baseURL + settingsPath("capabilities"));
      await page.getByLabel("Read web pages").check();
      await save(page).click();
      const dialog = page.getByRole("dialog", {
        name: "Restart the agent service?",
      });
      await expect(dialog).toBeVisible();
      await expect(dialog).toContainText("Running work is not interrupted");
      await expect(dialog).toContainText("Home");
      expect(state.patches).toHaveLength(1);
      await dialog.getByRole("button", { name: "Save and restart" }).click();
      await expect.poll(() => state.patches.length).toBe(2);
      expect(state.patches[1].confirmRestart).toBe(true);
      expect(state.patches[1].capabilities.webFetch).toBe(true);
      await expect(dialog).toHaveCount(0);
    });

    test("web search settings store a Brave key without showing it", async ({ page }) => {
      const state = await setup(page);
      await page.goto(baseURL + "/accounts");
      const panel = await openAccountItem(page, "Web search");
      await expect(panel.getByRole("radio", { name: /DuckDuckGo/ })).toBeChecked();
      await panel.getByRole("radio", { name: /Brave/ }).check();
      await expect(panel.getByText("No key stored")).toBeVisible();
      await panel.getByLabel("Brave API key").fill("BSA-secret-fixture-key");
      await panel.getByRole("button", { name: "Save search settings" }).click();
      await expect(panel.getByText("Key stored")).toBeVisible();
      await expect(panel.getByLabel("Brave API key")).toHaveValue("");
      expect(state.puts[0]).toEqual({
        revision: 0,
        provider: "brave",
        braveKey: "BSA-secret-fixture-key",
      });
      expect(await page.content()).not.toContain("BSA-secret-fixture-key");
      await panel.getByRole("button", { name: "Remove Brave key" }).click();
      await expect(panel.getByText("No key stored")).toBeVisible();
      expect(state.puts[1].braveKey).toBeNull();
      await expect(panel.getByText("Not configured")).toBeVisible();
    });

    test("Perplexity uses one of the OpenRouter connections", async ({ page }) => {
      const state = await setup(page, {
        connections: [
          {
            id: "or1",
            name: "My OpenRouter",
            providerId: "openrouter",
            hasSecret: true,
            launchable: true,
            tools: ["codex"],
          },
          {
            id: "oa1",
            name: "Other",
            providerId: "openai",
            hasSecret: true,
            launchable: true,
            tools: ["codex"],
          },
        ],
      });
      await page.goto(baseURL + "/accounts");
      const panel = await openAccountItem(page, "Web search");
      await panel.getByRole("radio", { name: /Perplexity/ }).check();
      await expect(panel.getByRole("option", { name: "Other" })).toHaveCount(0);
      await panel.locator("select").selectOption("or1");
      await panel.getByRole("button", { name: "Save search settings" }).click();
      await expect.poll(() => state.puts.length).toBe(1);
      expect(state.puts[0]).toEqual({
        revision: 0,
        provider: "perplexity",
        connectionId: "or1",
      });
    });

    for (const [language, texts] of [
      [
        "en",
        {
          label: "OpenRouter key for web search",
          note: "This connection's key is in the key vault",
          save: "Save search settings",
        },
      ],
      [
        "de",
        {
          label: "OpenRouter-Schlüssel für die Websuche",
          note: "Der Schlüssel dieser Verbindung liegt im Schlüsseltresor",
          save: "Sucheinstellungen speichern",
        },
      ],
    ])
      test(`Perplexity on a vault connection asks for the key once (${language})`, async ({
        page,
      }) => {
        const connection = (id, name, keyStorage) => ({
          id,
          name,
          providerId: "openrouter",
          hasSecret: true,
          launchable: true,
          tools: ["codex"],
          keyStorage,
        });
        const state = await setup(page, {
          language,
          connections: [
            connection("or1", "Vault OpenRouter", "vault"),
            connection("or2", "File OpenRouter", "file"),
          ],
          vaultConnections: ["or1"],
          search: {
            provider: "perplexity",
            connectionId: "or1",
            ready: false,
            perplexityKeyNeeded: true,
          },
        });
        await page.goto(baseURL + "/accounts");
        const panel = await openAccountItem(
          page,
          language === "en" ? "Web search" : "Websuche",
        );
        await expect(panel.getByText(texts.note)).toBeVisible();
        // A connection whose key is a file needs no copy.
        await panel.locator("select").selectOption("or2");
        await expect(panel.getByLabel(texts.label)).toHaveCount(0);
        await panel.locator("select").selectOption("or1");
        await panel.getByLabel(texts.label).fill("sk-or-copy-fixture-key");
        await panel.getByRole("button", { name: texts.save }).click();
        await expect.poll(() => state.puts.length).toBe(1);
        expect(state.puts[0]).toEqual({
          revision: 0,
          provider: "perplexity",
          connectionId: "or1",
          perplexityKey: "sk-or-copy-fixture-key",
        });
        await expect(panel.getByLabel(texts.label)).toHaveCount(0);
        await expect(panel.getByText(texts.note)).toHaveCount(0);
        expect(await page.content()).not.toContain("sk-or-copy-fixture-key");
      });

    test("a search provider change asks before restarting the service", async ({
      page,
    }) => {
      const state = await setup(page, { restartFirst: true });
      await page.goto(baseURL + "/accounts");
      const panel = await openAccountItem(page, "Web search");
      await panel.getByRole("radio", { name: /Perplexity/ }).check();
      await panel.getByRole("button", { name: "Save search settings" }).click();
      const dialog = panel.getByRole("alertdialog");
      await expect(dialog).toBeVisible();
      await dialog.getByRole("button", { name: "Save and restart" }).click();
      await expect.poll(() => state.puts.length).toBe(2);
      expect(state.puts[1].confirmRestart).toBe(true);
      expect(state.puts[1].provider).toBe("perplexity");
    });
  });
}
