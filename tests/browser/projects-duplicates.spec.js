import { test, expect } from "../helpers/browser-test.js";
import { baseURL as base } from "../helpers/browser.js";
import { hubFixture } from "./projects-fixture.js";

test.use({ locale: "en-GB" });

const older = { id: "m9", name: "notes", entries: 3, createdAt: "2026-01-02T10:00:00Z" };

test("an older entry of a folder stays hidden and merges only after confirmation", async ({
  page,
}) => {
  let merged = false;
  const posts = [];
  await hubFixture(page, {
    async intercept(route, url, method) {
      if (url.pathname === "/api/memory/projects" && method === "GET") {
        const notes = { id: "m2", name: "notes", cwd: "/work/notes", entryCount: 0 };
        await route.fulfill({
          json: {
            projects: [
              { id: "m1", name: "agent-pier", cwd: "/work/agent-pier", entryCount: 4 },
              merged
                ? { ...notes, entryCount: 3 }
                : { ...notes, olderDuplicates: [older] },
              ...(merged
                ? []
                : [{ ...notes, id: "m9", entryCount: 3, duplicateOf: "m2" }]),
            ],
          },
        });
        return true;
      }
      if (url.pathname === "/api/memory/projects/m2/merge" && method === "GET") {
        expect(url.searchParams.get("olderId")).toBe("m9");
        await route.fulfill({
          json: {
            olderId: "m9",
            entries: 3,
            capabilities: 1,
            sshAccess: 2,
            artifacts: 4,
            verification: 1,
            sessions: 2,
            archivedEntries: 1,
            fingerprint: "f1",
          },
        });
        return true;
      }
      if (url.pathname === "/api/memory/projects/m2/merge" && method === "POST") {
        posts.push(route.request().postDataJSON());
        if (posts.length === 1) {
          await route.fulfill({
            status: 409,
            json: {
              error: "The older project entry changed. Reload the project and try again.",
            },
          });
          return true;
        }
        merged = true;
        await route.fulfill({ json: { id: "m2", name: "notes", cwd: "/work/notes" } });
        return true;
      }
      return false;
    },
  });
  await page.goto(base + "/projects/m2");
  const list = page.getByRole("navigation", { name: "Projects", exact: true });
  await expect(list.getByRole("button", { name: /^Actions for / })).toHaveCount(2);
  await expect(list.getByRole("button", { name: /^notes/ })).toHaveCount(1);
  const action = page.getByRole("button", { name: "Merge older entry" });
  await action.click();
  let dialog = page.getByRole("dialog", { name: "Merge older entry" });
  await expect(
    dialog.getByRole("list", { name: "What moves" }).getByRole("listitem"),
  ).toHaveText([
    "Memory entries: 3",
    "Archived memory entries: 1",
    "Memory accesses of sessions: 1",
    "SSH keys and hosts: 2",
    "Artifacts: 4",
    "Verification steps: 1",
    "Sessions: 2",
  ]);
  await expect(
    dialog.getByText(/SSH access and the permissions of sessions/),
  ).toBeVisible();
  await page.keyboard.press("Escape");
  await expect(dialog).toBeHidden();
  await expect(action).toBeFocused();
  expect(posts).toEqual([]);
  await action.click();
  dialog = page.getByRole("dialog", { name: "Merge older entry" });
  const confirm = dialog.getByRole("button", { name: "Merge", exact: true });
  await confirm.click();
  // A refusal is shown in the dialog, which stays open.
  await expect(
    dialog.getByText("The older project entry changed.", { exact: false }),
  ).toBeVisible();
  await expect(dialog).toBeVisible();
  await confirm.click();
  await expect(dialog).toBeHidden();
  expect(posts).toEqual([
    { olderId: "m9", fingerprint: "f1" },
    { olderId: "m9", fingerprint: "f1" },
  ]);
  await expect(page.getByRole("button", { name: "Merge older entry" })).toHaveCount(0);
  await expect(list.getByRole("button", { name: /^Actions for / })).toHaveCount(2);
});

test("a project without older entries offers no merge", async ({ page }) => {
  await hubFixture(page);
  await page.goto(base + "/projects/m2");
  await expect(page.getByRole("heading", { name: "notes", level: 2 })).toBeVisible();
  await expect(page.getByRole("button", { name: "Merge older entry" })).toHaveCount(0);
});

test("phones merge from the ⋯ sheet; the launch bar leaves the content uncovered", async ({
  page,
}) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await hubFixture(page, {
    async intercept(route, url, method) {
      if (url.pathname === "/api/memory/projects/m2/merge" && method === "GET") {
        await route.fulfill({ json: { olderId: "m9", entries: 3, fingerprint: "f1" } });
        return true;
      }
      if (url.pathname !== "/api/memory/projects" || method !== "GET") return false;
      const notes = { id: "m2", name: "notes", cwd: "/work/notes", entryCount: 0 };
      await route.fulfill({
        json: {
          projects: [
            { ...notes, olderDuplicates: [older] },
            { ...notes, id: "m9", entryCount: 3, duplicateOf: "m2" },
          ],
        },
      });
      return true;
    },
  });
  await page.goto(base + "/projects/m2");
  const bar = page.locator(".project-launch-bar");
  // The merge action moved from the bar into the sheet.
  await expect(bar.getByRole("button")).toHaveText(["Start session"]);
  await expect(page.getByRole("button", { name: "Merge older entry" })).toHaveCount(0);
  const { padding, height } = await bar.evaluate((node) => ({
    padding: parseFloat(
      getComputedStyle(
        node.closest(".project-detail-shell").querySelector(".settings-shell-body"),
      ).paddingBottom,
    ),
    height: node.getBoundingClientRect().height,
  }));
  expect(padding).toBeGreaterThanOrEqual(height);

  const more = page.getByRole("button", { name: "Actions for notes" });
  await more.click();
  const sheet = page.getByRole("dialog", { name: "notes" });
  await sheet.getByRole("menuitem", { name: "Merge older entry" }).click();
  await expect(sheet).toHaveCount(0);
  const dialog = page.getByRole("dialog", { name: "Merge older entry" });
  await expect(dialog.getByText("Memory entries: 3")).toBeVisible();
  await page.keyboard.press("Escape");
  await expect(dialog).toBeHidden();
  await expect(more).toBeFocused();
});

test("the merge dialog opens the older entry's knowledge before merging", async ({
  page,
}) => {
  const reads = [];
  await hubFixture(page, {
    async intercept(route, url, method) {
      if (url.pathname === "/api/memory/projects" && method === "GET") {
        reads.push(url.searchParams.get("all"));
        const notes = { id: "m2", name: "notes", cwd: "/work/notes", entryCount: 0 };
        await route.fulfill({
          json: {
            projects: [
              { id: "m1", name: "agent-pier", cwd: "/work/agent-pier", entryCount: 4 },
              { ...notes, olderDuplicates: [older] },
              { ...notes, id: "m9", entryCount: 3, duplicateOf: "m2" },
            ],
          },
        });
        return true;
      }
      if (url.pathname === "/api/memory/projects/m2/merge" && method === "GET") {
        await route.fulfill({
          json: {
            olderId: "m9",
            entries: 3,
            capabilities: 0,
            sshAccess: 0,
            artifacts: 0,
            verification: 0,
            sessions: 0,
            archivedEntries: 0,
            fingerprint: "f1",
          },
        });
        return true;
      }
      if (url.pathname === "/api/memory/projects/m9/entries") {
        await route.fulfill({
          json: {
            projectId: "m9",
            items: [
              {
                id: "e1",
                projectId: "m9",
                title: "Older wiring note",
                content: "Kept in the older entry",
                revision: 1,
                archived: false,
                createdAt: "2026-01-02T10:00:00Z",
                updatedAt: "2026-01-02T10:00:00Z",
                provenance: { kind: "owner" },
              },
            ],
            total: 1,
            page: 1,
            pageSize: 20,
          },
        });
        return true;
      }
      return false;
    },
  });
  await page.goto(base + "/projects/m2");
  await page.getByRole("button", { name: "Merge older entry" }).click();
  const dialog = page.getByRole("dialog", { name: "Merge older entry" });
  await dialog.getByRole("button", { name: "Show its knowledge" }).click();
  await expect(dialog).toBeHidden();
  await expect(page).toHaveURL(/\/projects\/m9/);
  const list = page.getByRole("navigation", { name: "Projects", exact: true });
  await expect(list.getByRole("button", { name: /^notes/ })).toHaveCount(2);
  await expect(list.getByRole("button", { name: /^notes \(older entry\)/ })).toHaveCount(
    1,
  );
  await expect(page.getByText("Older wiring note")).toBeVisible();
  expect(reads.every((all) => all === "1")).toBe(true);
});
