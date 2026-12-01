import { test, expect } from "../helpers/browser-test.js";
import fs from "node:fs/promises";
import path from "node:path";
import { applicationFixture } from "../helpers/application.js";
import { chooseLanguage } from "../helpers/settings.js";

const fixture = (name) =>
  fs.readFile(new URL(`../fixtures/media/${name}`, import.meta.url));
// An EBML header and nothing else: recognised as Matroska, playable by no browser.
const brokenMkv = Buffer.from([
  0x1a,
  0x45,
  0xdf,
  0xa3,
  0x8b,
  0x42,
  0x82,
  0x88,
  ...Buffer.from("matroska"),
]);

// Both explorers: the standalone Files page and a session's Files tab, each with its
// own download route (/api/files/... and /api/sessions/:id/files/explorer/...).
const places = {
  "Files page": {
    open: (f, project) => `/files?path=${encodeURIComponent(project)}`,
    route: "/api/files/download?",
  },
  "session Files tab": {
    open: () => "/sessions/media-project/files",
    route: "/api/sessions/media-project/files/explorer/download?",
  },
};

for (const [label, viewport] of [
  ["desktop", { width: 1280, height: 800 }],
  ["phone", { width: 390, height: 844 }],
]) {
  for (const [place, { open, route }] of Object.entries(places))
    test(`${label}, ${place}: audio and video play inline from byte ranges`, async ({
      browser,
    }) => {
      test.setTimeout(90000);
      const cleanups = [];
      try {
        const f = await applicationFixture({
          after: (cleanup) => cleanups.push(cleanup),
        });
        const project = path.join(f.home, "project");
        await fs.mkdir(project);
        await fs.writeFile(path.join(project, "tone.mp3"), await fixture("tone.mp3"));
        await fs.writeFile(path.join(project, "clip.mp4"), await fixture("clip.mp4"));
        await fs.writeFile(path.join(project, "broken.mkv"), brokenMkv);
        await f.application.sessions.save({
          id: "media-project",
          name: "media-project",
          tool: "shell",
          status: "exited",
          cwd: project,
        });
        // Real live channel: the page runs against its own applicationFixture server.
        const context = await browser.newContext({ viewport });
        cleanups.push(() => context.close());
        await context.addCookies([
          {
            name: "agentpier_session",
            value: f.cookie.slice(f.cookie.indexOf("=") + 1),
            url: f.url,
            httpOnly: true,
            sameSite: "Strict",
          },
        ]);
        const page = await context.newPage();
        const consoleErrors = [];
        page.on("console", (message) => {
          if (message.type() === "error") consoleErrors.push(message.text());
        });
        const ranges = [];
        page.on("response", (response) => {
          const url = response.url();
          if (
            url.includes(route) &&
            url.includes("inline=1") &&
            response.status() === 206
          )
            ranges.push(response.headers()["content-range"]);
        });
        await page.goto(`${f.url}/settings`);
        await chooseLanguage(page, "en");
        await page.goto(f.url + open(f, project));

        for (const [name, tag, playerLabel] of [
          ["tone.mp3", "audio", "Audio tone.mp3"],
          ["clip.mp4", "video", "Video clip.mp4"],
        ]) {
          await page.getByRole("button", { name, exact: true }).click();
          const player = page.locator(`.file-media-preview ${tag}`);
          await expect(player).toHaveAttribute("aria-label", playerLabel);
          await expect(player).toHaveAttribute("controls", "");
          await expect(player).toHaveAttribute("preload", "metadata");
          await expect(page.getByText("This file type cannot be previewed.")).toHaveCount(
            0,
          );
          await expect(
            page.getByRole("link", { name: "Download file", exact: true }),
          ).toBeVisible();
          await expect
            .poll(() => player.evaluate((m) => m.readyState))
            .toBeGreaterThan(0);
          expect(await player.evaluate((m) => m.seekable.length)).toBeGreaterThan(0);
          expect(await player.evaluate((m) => m.seekable.end(0))).toBeGreaterThan(1.5);
          await player.evaluate((m) => (m.currentTime = 1.2));
          await expect
            .poll(() => player.evaluate((m) => !m.seeking && m.currentTime))
            .toBeGreaterThan(1);
          // The player fits the pane, also on a phone.
          const box = await player.boundingBox();
          expect(box.x).toBeGreaterThanOrEqual(0);
          expect(box.x + box.width).toBeLessThanOrEqual(viewport.width);
          // A phone shows the preview instead of the list.
          if (label === "phone")
            await page.getByRole("button", { name: "Back to file list" }).click();
        }
        expect(ranges.length).toBeGreaterThan(0);

        // A format the browser cannot play shows a note and keeps the download.
        await page.getByRole("button", { name: "broken.mkv", exact: true }).click();
        await expect(
          page.getByText("This browser cannot play this file's format.", {
            exact: false,
          }),
        ).toBeVisible();
        await expect(page.locator(".file-media-preview video")).toHaveCount(0);
        await expect(
          page.getByRole("link", { name: "Download file", exact: true }),
        ).toBeVisible();
        expect(
          consoleErrors.filter((text) => /Content Security Policy/i.test(text)),
        ).toEqual([]);
        expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBe(
          viewport.width,
        );
      } finally {
        for (const cleanup of cleanups.reverse()) await cleanup();
      }
    });
}

test("a player whose file fails to load offers a retry, not the format note", async ({
  browser,
}) => {
  test.setTimeout(90000);
  const cleanups = [];
  try {
    const f = await applicationFixture({ after: (cleanup) => cleanups.push(cleanup) });
    await fs.writeFile(path.join(f.home, "clip.mp4"), await fixture("clip.mp4"));
    // Real live channel: the page runs against its own applicationFixture server.
    const context = await browser.newContext({ viewport: { width: 1280, height: 800 } });
    cleanups.push(() => context.close());
    await context.addCookies([
      {
        name: "agentpier_session",
        value: f.cookie.slice(f.cookie.indexOf("=") + 1),
        url: f.url,
        httpOnly: true,
        sameSite: "Strict",
      },
    ]);
    const page = await context.newPage();
    await page.goto(`${f.url}/settings`);
    await chooseLanguage(page, "en");
    // The connection drops for every request of the file until it is back.
    let offline = true;
    await page.route(
      (url) =>
        url.pathname.endsWith("/download") && url.searchParams.get("inline") === "1",
      (route) => (offline ? route.abort("failed") : route.continue()),
    );
    await page.goto(`${f.url}/files?path=${encodeURIComponent(f.home)}`);
    await page.getByRole("button", { name: "clip.mp4", exact: true }).click();
    await expect(page.getByRole("alert")).toHaveText("The file could not be loaded.");
    await expect(
      page.getByText("This browser cannot play", { exact: false }),
    ).toHaveCount(0);
    await expect(
      page.getByRole("link", { name: "Download file", exact: true }),
    ).toBeVisible();
    offline = false;
    await page.getByRole("button", { name: "Try again", exact: true }).click();
    const player = page.locator(".file-media-preview video");
    await expect.poll(() => player.evaluate((m) => m.readyState)).toBeGreaterThan(0);
    await expect(page.getByRole("alert")).toHaveCount(0);
  } finally {
    for (const cleanup of cleanups.reverse()) await cleanup();
  }
});
