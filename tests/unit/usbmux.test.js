import test from "node:test";
import assert from "node:assert/strict";
import net from "node:net";
import { usbmux } from "../../server/features/device-bridges/client/ios/usbmux.js";
import { IPHONE_UDID, fakeUsbmuxd, fakeXcode } from "../helpers/fake-xcode.js";
import { until } from "../helpers/live-hub-subscriber.js";

// The bridge's usbmuxd client (client/ios/usbmux.js) against the fake usbmuxd
// (tests/fixtures/fake-usbmuxd.mjs) over the fake Xcode's phones; nothing here
// reaches the Mac's usbmuxd or a phone.
const timeout = 30_000;
const OTHER = "00008150-001234560A38801C";

// A TCP echo server on loopback standing in for a port on the phone.
async function echo(t) {
  const sockets = new Set();
  const server = net.createServer((socket) => {
    sockets.add(socket);
    socket.on("error", () => {});
    socket.pipe(socket);
  });
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  t.after(() => {
    for (const socket of sockets) socket.destroy();
    server.close();
  });
  return server.address().port;
}

async function setup(t, iphones = [{ udid: IPHONE_UDID }]) {
  const fake = fakeXcode(t, { iphones });
  const muxd = await fakeUsbmuxd(t, fake);
  const client = usbmux({ env: muxd.env, answerMs: 2000 });
  return { fake, muxd, client };
}

const roundTrip = (socket, text) =>
  new Promise((resolve, reject) => {
    socket.once("data", (data) => resolve(data.toString()));
    socket.once("error", reject);
    // connect() hands its socket over paused.
    socket.resume();
    socket.write(text);
  });

test("listDevices names the udid and connection only", { timeout }, async (t) => {
  const { client } = await setup(t, [
    { udid: IPHONE_UDID },
    { udid: OTHER, transport: "localNetwork" },
    { udid: "00008150-00000000000000FF", transport: null },
  ]);
  assert.deepEqual(await client.listDevices(), [
    { deviceId: 1, udid: IPHONE_UDID, connection: "USB" },
    { deviceId: 2, udid: OTHER, connection: "Network" },
  ]);
});

test(
  "connect writes the port in network byte order and pipes bytes both ways",
  { timeout },
  async (t) => {
    const { muxd, client } = await setup(t);
    muxd.route(IPHONE_UDID, 47701, await echo(t));
    const socket = await client.connect(IPHONE_UDID, 47701);
    t.after(() => socket.destroy());
    assert.equal(await roundTrip(socket, "hello phone"), "hello phone");
    const connect = muxd.log().find((entry) => entry.MessageType === "Connect");
    // 47701 is 0xBA55; usbmuxd wants its bytes swapped.
    assert.equal(connect.PortNumber, 0x55ba);
    assert.equal(connect.DeviceID, 1);
    assert.equal(connect.ClientVersionString, "agentpier-device-bridge");
    // A port nobody listens on is refused, not hung.
    await assert.rejects(client.connect(IPHONE_UDID, 47702), {
      code: "DEVICE_IPHONE_DRIVER_NOT_READY",
    });
    assert.equal(await client.listening(IPHONE_UDID, 47702), false);
    assert.equal(await client.listening(IPHONE_UDID, 47701), true);
  },
);

test(
  "a device unplugged in the fake closes the forwarded socket and the next connect rejects DEVICE_IPHONE_DISCONNECTED",
  { timeout },
  async (t) => {
    const { fake, muxd, client } = await setup(t);
    muxd.route(IPHONE_UDID, 47701, await echo(t));
    const forward = await client.forward(IPHONE_UDID, 47701, { ports: [47000, 47999] });
    t.after(() => forward.close());
    const socket = net.connect(forward.port, "127.0.0.1");
    socket.on("error", () => {});
    assert.equal(await roundTrip(socket, "ping"), "ping");
    let closed = false;
    socket.once("close", () => (closed = true));
    fake.unplug(IPHONE_UDID);
    await until(() => closed, 2000);
    await assert.rejects(client.connect(IPHONE_UDID, 47701), {
      code: "DEVICE_IPHONE_DISCONNECTED",
    });
    // The forward itself takes a connection and ends it at once.
    const again = net.connect(forward.port, "127.0.0.1");
    again.on("error", () => {});
    await new Promise((resolve) => again.once("close", resolve));
  },
);

test("the forward listens on 127.0.0.1 only", { timeout }, async (t) => {
  const { muxd, client } = await setup(t);
  muxd.route(IPHONE_UDID, 47702, await echo(t));
  const forward = await client.forward(IPHONE_UDID, 47702, { ports: [47000, 47999] });
  assert.ok(forward.port >= 47000 && forward.port <= 47999);
  // From the top of the range down: the simulators' runners take the bottom.
  const second = await client.forward(IPHONE_UDID, 47702, { ports: [47000, 47999] });
  assert.ok(second.port < forward.port);
  const servers = [forward, second];
  t.after(() => servers.forEach((entry) => entry.close()));
  // Nothing answers on the forward's port at another address of this machine.
  const lan = Object.values((await import("node:os")).networkInterfaces())
    .flat()
    .find((entry) => entry?.family === "IPv4" && !entry.internal)?.address;
  if (lan)
    await assert.rejects(
      new Promise((resolve, reject) => {
        const socket = net.connect(forward.port, lan, () => {
          socket.destroy();
          resolve();
        });
        socket.once("error", reject);
      }),
    );
  const socket = net.connect(forward.port, "127.0.0.1");
  t.after(() => socket.destroy());
  assert.equal(await roundTrip(socket, "frame"), "frame");
  // Closed, its connections end and its port is free again.
  let ended = false;
  socket.once("close", () => (ended = true));
  forward.close();
  await until(() => ended, 2000);
});

test("a Network device is not forwarded unless allowed", { timeout }, async (t) => {
  const { muxd, client } = await setup(t, [
    { udid: IPHONE_UDID, transport: "localNetwork" },
  ]);
  muxd.route(IPHONE_UDID, 47701, await echo(t));
  await assert.rejects(client.connect(IPHONE_UDID, 47701), {
    code: "DEVICE_IPHONE_SCREEN_NEEDS_USB",
  });
  const socket = await client.connect(IPHONE_UDID, 47701, { network: true });
  socket.destroy();
  await assert.rejects(client.connect(OTHER, 47701), {
    code: "DEVICE_IPHONE_DISCONNECTED",
  });
});

test(
  "a usbmuxd that is not there fails as DEVICE_IPHONE_FAILED",
  { timeout },
  async () => {
    const client = usbmux({ socketPath: "/nonexistent/usbmuxd", answerMs: 500 });
    await assert.rejects(client.listDevices(), { code: "DEVICE_IPHONE_FAILED" });
  },
);

test(
  "a connection that ends before its usbmux connect is not kept",
  { timeout },
  async (t) => {
    const { muxd, client } = await setup(t);
    muxd.route(IPHONE_UDID, 47701, await echo(t));
    const forward = await client.forward(IPHONE_UDID, 47701, { ports: [47000, 47999] });
    t.after(() => forward.close());
    for (let i = 0; i < 5; i++) {
      const socket = net.connect(forward.port, "127.0.0.1");
      socket.on("error", () => {});
      socket.once("connect", () => socket.destroy());
    }
    await until(() => forward.connections() === 0, 2000);
    await new Promise((resolve) => setTimeout(resolve, 200));
    assert.equal(forward.connections(), 0);
  },
);
