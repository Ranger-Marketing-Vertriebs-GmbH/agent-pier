import { expect } from "@playwright/test";

/**
 * The start page has taken what moves its tiles after the first paint: the workspace
 * state (it can add the notifications notice above them and sizes the sessions card
 * beside the system tile) and the system status (the tile's figures replace its
 * skeletons). A click is a press and a release; a tile that moves in between gets the
 * press and no click, so a spec waits for this before it clicks a tile. A fixture
 * whose Inbox holds something waits for its "Needs you" section as well, which
 * appears above the tiles.
 */
export async function startPageLoaded(page) {
  await expect(page.locator(".start-sessions")).not.toHaveAttribute("aria-busy");
  await expect(page.locator(".start-system")).not.toHaveAttribute("aria-busy");
}
