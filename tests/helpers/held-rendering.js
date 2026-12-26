// React renders an update that no user event caused (a fetch that resolved, an
// effect) in a task its scheduler posts through a MessagePort. On a busy page other
// work gets in first: a second update that is then applied together with the first,
// or an animation frame that still sees the old screen. `heldRendering(page)`, called
// before the page loads, lets a spec produce that order on purpose:
//   const rendering = await heldRendering(page);
//   await rendering.hold();      // from now on such renders wait
//   ...                          // what has to happen first
//   await rendering.release();   // they run, in their order
// Updates of a user event (a click, a key) render at once and are not held.
export async function heldRendering(page) {
  await page.addInitScript(() => {
    const held = [];
    const post = MessagePort.prototype.postMessage;
    MessagePort.prototype.postMessage = function (...args) {
      if (window.__holdPosts) held.push(() => post.apply(this, args));
      else post.apply(this, args);
    };
    window.__releasePosts = () => {
      window.__holdPosts = false;
      for (const send of held.splice(0)) send();
    };
  });
  return {
    hold: () =>
      page.evaluate(() => {
        window.__holdPosts = true;
      }),
    release: () => page.evaluate(() => window.__releasePosts()),
  };
}
