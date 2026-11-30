import test from "node:test";
import assert from "node:assert/strict";
import http from "node:http";
import net from "node:net";
import { IphoneRunner } from "../../server/features/device-bridges/client/ios/iphone-driver.js";
import { iosManifest } from "../../server/features/devices/ios-manifest.js";

// An iPhone's runner as the bridge reaches it (client/ios/iphone-driver.js): WDA
// serves one route at a time, so a /status that waits is no gone runner.
const runnerOn = (port) =>
  new IphoneRunner({ udid: "u", pid: 1, port, mjpegPort: port, manifest: iosManifest });

test("a /status that times out counts as alive; a refused one as gone", async (t) => {
  const held = [];
  const server = http.createServer((request, response) => held.push(response));
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  t.after(() => {
    for (const response of held) response.destroy();
    server.close();
  });
  const busy = runnerOn(server.address().port);
  assert.equal(await busy.alive(), true);
  // A start waits for a ready WDA.
  assert.equal(await busy.alive({ strict: true }), false);
  // Nothing listens: gone.
  const closed = net.createServer();
  await new Promise((resolve) => closed.listen(0, "127.0.0.1", resolve));
  const port = closed.address().port;
  await new Promise((resolve) => closed.close(resolve));
  assert.equal(await runnerOn(port).alive(), false);
});
