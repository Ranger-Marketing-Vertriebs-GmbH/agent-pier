import net from "node:net";
import { portAvailable } from "../../server/features/pipelines/run-ports.js";

// Below the ephemeral ports of Linux (from 32768) and macOS (from 49152), together
// with the listeners a range gets with Tailscale (slot + 1000): the test's own server
// listens on an ephemeral port, and a preview range that holds AgentPier's port, or
// whose listeners would, is invalid and falls back to the default range.
const listenerOffset = 1000;
// Slots come from every other thousand, so the Tailscale listeners of one range are
// never the slots of another.
const bands = [22000, 24000, 26000, 28000, 30000];
const regionSize = 100;
export const regions = bands.flatMap((band) =>
  Array.from({ length: 1000 / regionSize }, (_, index) => band + index * regionSize),
);

/** Binds `port` on loopback for as long as this process lives; null when it is taken. */
function hold(port) {
  return new Promise((resolve) => {
    const server = net.createServer((socket) => socket.destroy());
    server.unref();
    server.once("error", () => resolve(null));
    server.listen({ port, host: "127.0.0.1", exclusive: true }, () => resolve(server));
  });
}

/**
 * The region of ports this test process alone picks its ranges from. Test files run
 * side by side, and a preview service binds every slot of its range: with ranges picked
 * anywhere, two files could pick overlapping ones while both were still free, and the
 * file that bound second found its range full. A process holds its region by listening
 * on the region's first port, which the system frees when the process ends, however
 * it ends.
 */
async function claimRegion() {
  const first = Math.floor(Math.random() * regions.length);
  for (let index = 0; index < regions.length; index++) {
    const start = regions[(first + index) % regions.length];
    if (await hold(start)) return start;
  }
  throw new Error("No free port region found");
}

let region = null;
let cursor = 0;

/**
 * A range of `count` consecutive free ports whose Tailscale listeners are free too,
 * kept clear of the default preview range (47100-47109), the pipeline range
 * (20100-20999) and every port the system hands out by itself, so AgentPier's own
 * port in a test never lies in it. No other test process gets a port of it
 * (claimRegion); within a process ranges follow one another, so a test never gets
 * the range the one before it is still closing.
 */
export async function freePortRange(count) {
  region ??= claimRegion();
  // The region's first port holds the claim.
  const base = (await region) + 1;
  const usable = regionSize - 1;
  for (let attempt = 0; attempt < usable; attempt++) {
    if (cursor + count > usable) cursor = 0;
    const start = base + cursor;
    let free = true;
    for (let port = start; port < start + count && free; port++)
      free = (await portAvailable(port)) && (await portAvailable(port + listenerOffset));
    cursor += free ? count : 1;
    if (free) return { start, end: start + count - 1 };
  }
  throw new Error("No free port range found");
}
