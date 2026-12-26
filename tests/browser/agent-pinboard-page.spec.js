import fs from "node:fs";
import path from "node:path";
import { test, expect } from "../helpers/browser-test.js";
import { baseURL } from "../helpers/browser.js";
import { chatFixture } from "../helpers/assistant-chat-fixture.js";
import { png } from "../helpers/craft-pictures.js";
import { heldRendering } from "../helpers/held-rendering.js";
import { PAGE_CSP } from "../../server/features/assistants/agent-pinboard-pages.js";

// A pinned HTML page in the pinboard reader: shown in a frame sandboxed without
// scripts, its files served below a grant with the page policy, as the server does
// (agent-pinboard-pages.js, routes/assistant-pinboard.js).
const grant = "g".repeat(43);
const pictures = [
  ["01.png", [244, 154, 88], [255, 214, 170]],
  ["02.png", [90, 140, 220], [180, 210, 250]],
  ["03.png", [70, 160, 110], [170, 225, 190]],
  ["04.png", [200, 90, 140], [240, 190, 215]],
];
const gallery = `<!doctype html>
<html lang="de"><head><meta charset="utf-8"><title>Galerie</title>
<link rel="stylesheet" href="style/site.css"></head>
<body>
<h1>Galerie Abnahme v1</h1>
<p><a href="szenen.html">Szenen</a> · <a href="https://example.test/out">Extern</a></p>
<div class="grid">
${pictures
  .map(
    ([name], i) =>
      `<figure><a href="bilder/${name}"><img src="bilder/${name}" alt="Bild ${i + 1}"></a><figcaption>Bild ${i + 1}</figcaption></figure>`,
  )
  .join("\n")}
</div>
<img src="missing.png" onerror="new Image().src='/script-ran/onerror'" alt="">
<script>document.title = "pwned"; document.body.dataset.ran = "1";
new Image().src = "/script-ran/inline";</script>
<script src="app.js"></script>
</body></html>`;
const files = {
  "index.html": ["text/html; charset=utf-8", gallery],
  "szenen.html": [
    "text/html; charset=utf-8",
    "<!doctype html><title>Szenen</title><h1>Szenen</h1>",
  ],
  "style/site.css": [
    "text/css; charset=utf-8",
    `@font-face { font-family: Pin; src: url(../fonts/dm.woff2) format("woff2"); }
body { font-family: Pin, sans-serif; margin: 24px; }
.grid { display: grid; grid-template-columns: repeat(2, 1fr); gap: 16px; }
figure { margin: 0; } img { width: 100%; display: block; border-radius: 8px; }`,
  ],
  // A real font, as the server sends it to the frame's opaque origin.
  "fonts/dm.woff2": [
    "font/woff2",
    fs.readFileSync(
      path.resolve(
        import.meta.dirname,
        "../../node_modules/@fontsource/dm-sans/files/dm-sans-latin-400-normal.woff2",
      ),
    ),
    { "access-control-allow-origin": "null" },
  ],
  ...Object.fromEntries(
    pictures.map(([name, top, rest]) => [
      `bilder/${name}`,
      ["image/png", png(320, 200, [top, rest, rest])],
    ]),
  ),
};

async function open(page) {
  const state = { seen: [], pages: [], escaped: [] };
  await chatFixture(page, { language: "en" });
  await page.route(/\/api\/assistants\/home\/pinboard$/, (route) =>
    route.fulfill({
      json: {
        lists: [
          {
            id: "galleries",
            title: "Galleries",
            description: "",
            origin: null,
            archived: false,
            updatedAt: "2026-11-13T10:00:00.000Z",
            entries: [
              {
                id: "gallery",
                name: "index.html",
                note: "",
                version: 1,
                kind: "page",
                type: "text/html",
                size: gallery.length,
                state: "ok",
                fresh: state.seen.length === 0,
              },
            ],
          },
        ],
        fresh: state.seen.length === 0 ? 1 : 0,
      },
    }),
  );
  await page.route(/\/pinboard\/entries\/gallery\/seen$/, (route) => {
    state.seen.push("gallery");
    return route.fulfill({ status: 204 });
  });
  await page.route(/\/pinboard\/entries\/gallery\/page$/, (route) => {
    state.pages.push(route.request().method());
    return route.fulfill({ json: { url: `/api/pinboard-pages/${grant}/index.html` } });
  });
  await page.route(/\/api\/pinboard-pages\//, (route) => {
    const relative = new URL(route.request().url()).pathname.split(`/${grant}/`)[1];
    const file = files[relative];
    const headers = {
      "content-security-policy": PAGE_CSP,
      "x-content-type-options": "nosniff",
      "referrer-policy": "no-referrer",
    };
    if (!file) return route.fulfill({ status: 404, headers, json: {} });
    return route.fulfill({
      headers: { ...headers, ...file[2], "content-type": file[0] },
      body: file[1],
    });
  });
  page.on("request", (request) => {
    const url = new URL(request.url());
    if (url.pathname.startsWith("/script-ran") || url.hostname.endsWith("example.test"))
      state.escaped.push(request.url());
  });
  await page.goto(baseURL + "/agents/home/chats/dinner");
  await page.getByRole("button", { name: /^Pinboard/ }).click();
  await page.getByRole("button", { name: /index\.html/ }).click();
  return state;
}

const pageFrame = (page) =>
  page.frames().find((frame) => frame.url().includes("/api/pinboard-pages/"));

// The pinned page itself has loaded in the frame. The reader counts the frame's
// loads to know that it left the page; a link followed before the page's own load
// (its heading shows earlier) replaces that load, so one load is counted where the
// spec expects two, and "Back to the page" stays off.
const pinnedPageLoaded = (page) =>
  expect
    .poll(async () => {
      const frame = pageFrame(page);
      if (!frame?.url().endsWith("/index.html")) return null;
      return frame.evaluate(() => document.readyState).catch(() => null);
    })
    .toBe("complete");

// A click on something in the pinned page. Chromium shows a new frame before it
// sends pointer input into it: until then the press and the click end on the
// reader's <iframe> element in the outer page and the pinned page sees nothing, so
// no link opens. A click that the outer page received has not reached the frame and
// is made again; one that reached the frame leaves the outer page without an event.
async function clickInPage(page, target) {
  await page.evaluate(() => {
    if (window.__frameClicks !== undefined) return;
    window.__frameClicks = 0;
    window.addEventListener(
      "click",
      (event) => {
        if (event.target instanceof HTMLIFrameElement) window.__frameClicks += 1;
      },
      true,
    );
  });
  await expect(async () => {
    const before = await page.evaluate(() => window.__frameClicks);
    await target.click();
    expect(await page.evaluate(() => window.__frameClicks)).toBe(before);
  }).toPass();
}

test("a pinned HTML page shows its images without running its scripts", async ({
  page,
}, testInfo) => {
  const state = await open(page);
  const reader = page.locator(".pinboard-reader");
  const iframe = reader.locator("iframe.pinboard-reader-page");
  await expect(iframe).toHaveAttribute("sandbox", "");
  await expect(iframe).toHaveAttribute("title", "Page index.html");
  const frame = page.frameLocator("iframe.pinboard-reader-page");
  await expect(frame.getByRole("heading", { name: "Galerie Abnahme v1" })).toBeVisible();
  const first = frame.getByRole("img", { name: "Bild 1" });
  await expect(first).toBeVisible();
  await expect.poll(() => first.evaluate((img) => img.naturalWidth)).toBe(320);
  // The style sheet from the page's folder applies.
  await expect
    .poll(() => first.evaluate((img) => getComputedStyle(img).borderRadius))
    .toBe("8px");
  // A font from the folder loads under the page policy (fulfilled routes skip CORS:
  // the integration tests pin its `null` origin header).
  await expect
    .poll(() =>
      pageFrame(page).evaluate(
        async () => (await document.fonts.load("16px Pin")).length,
      ),
    )
    .toBe(1);
  // Loaded with the frame: the NEW mark goes.
  await expect.poll(() => state.seen).toEqual(["gallery"]);
  await page.screenshot({ path: testInfo.outputPath("pinboard-page.png") });

  // No script ran: neither inline, nor a handler, nor a file.
  const content = pageFrame(page);
  expect(await content.evaluate(() => document.title)).toBe("Galerie");
  expect(await content.evaluate(() => document.body.dataset.ran ?? null)).toBe(null);
  const back = reader.getByRole("button", { name: "Back to the page" });
  await expect(back).toBeDisabled();

  // An image link shows the image itself in the frame.
  await clickInPage(page, first);
  await expect.poll(() => pageFrame(page)?.url()).toMatch(/\/bilder\/01\.png$/);
  await expect(back).toBeEnabled();
  await back.click();
  await expect(frame.getByRole("heading", { name: "Galerie Abnahme v1" })).toBeVisible();
  await expect(back).toBeDisabled();
  // Each opening asks for a grant.
  expect(state.pages).toEqual(["GET", "GET"]);

  // A sibling page opens in the frame; an external link goes nowhere.
  await pinnedPageLoaded(page);
  await clickInPage(page, frame.getByRole("link", { name: "Szenen" }));
  await expect(frame.getByRole("heading", { name: "Szenen" })).toBeVisible();
  await back.click();
  await pinnedPageLoaded(page);
  await clickInPage(page, frame.getByRole("link", { name: "Extern" }));
  await expect(back).toBeEnabled();
  expect(page.url()).toBe(baseURL + "/agents/home/chats/dinner");
  expect(state.escaped).toEqual([]);
});

// "Back to the page" asks for a new grant and shows a loading line meanwhile. When
// the grant arrives before React has rendered that line (a busy page), both updates
// are applied at once; with an unchanged address the old frame then stayed, on the
// page the reader had left, and the button stayed off.
test("Back to the page opens a new frame even when the grant arrives first", async ({
  page,
}) => {
  const rendering = await heldRendering(page);
  const state = await open(page);
  const reader = page.locator(".pinboard-reader");
  const frame = page.frameLocator("iframe.pinboard-reader-page");
  const back = reader.getByRole("button", { name: "Back to the page" });
  await pinnedPageLoaded(page);
  await clickInPage(page, frame.getByRole("link", { name: "Szenen" }));
  await expect(frame.getByRole("heading", { name: "Szenen" })).toBeVisible();
  await expect(back).toBeEnabled();
  const grants = () =>
    page.evaluate(
      () =>
        performance
          .getEntriesByType("resource")
          .filter((entry) => entry.name.endsWith("/pinboard/entries/gallery/page"))
          .length,
    );
  const before = await grants();
  await rendering.hold();
  await back.click();
  // The page has received the new grant while its rendering is still held.
  await expect.poll(grants).toBe(before + 1);
  await rendering.release();
  await expect(frame.getByRole("heading", { name: "Galerie Abnahme v1" })).toBeVisible();
  await expect(back).toBeDisabled();
  expect(state.pages).toEqual(["GET", "GET"]);
});
