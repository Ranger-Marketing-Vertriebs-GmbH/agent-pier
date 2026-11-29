import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import http from "node:http";
import net from "node:net";
import os from "node:os";
import path from "node:path";
import express from "express";
import { bridgeEndpoint } from "../../server/http/bridge-endpoint.js";
import { authorizeRequest } from "../../server/http/security.js";
import { BridgeStore } from "../../server/features/device-bridges/bridge-store.js";
import { BridgePairing } from "../../server/features/device-bridges/bridge-pairing.js";

const remoteHost = "agentpier.tail1234.ts.net";
const networkHost = "192.168.1.20:4380";

// The middleware inside a real HTTP server in front of the app's own request check,
// with a real store and pairing, and `post` for requests from loopback with any
// Host and headers.
async function endpoint(t, { network = false, requestLimit, bodyTimeoutMs } = {}) {
  const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), "bridge-endpoint-"));
  t.after(() => fs.rmSync(dataDir, { recursive: true, force: true }));
  const store = new BridgeStore({ dataDir });
  const pairing = new BridgePairing({ store });
  t.after(() => pairing.close());
  const unpaired = [];
  const claims = [];
  const deviceBridges = {
    store,
    pairing,
    claim: (args) => {
      claims.push(args);
      return pairing.claim(args);
    },
    unpair: (id, how) => {
      if (deviceBridges.failUnpair)
        throw Object.assign(new Error("EIO"), { code: "EIO" });
      store.remove(id);
      unpaired.push({ id, ...how });
    },
  };
  const config = {
    port: 0,
    remoteUrl: `https://${remoteHost}`,
    network: { enabled: network },
    networkHosts: new Set([networkHost]),
  };
  const app = express();
  app.use(
    bridgeEndpoint({ deviceBridges }, () => config, { requestLimit, bodyTimeoutMs }),
  );
  app.use((req, res, next) => {
    try {
      authorizeRequest(req, config);
      next();
    } catch (error) {
      res.status(error.status || 403).json({ error: error.message });
    }
  });
  app.use((req, res) => res.status(418).json({ next: true }));
  const server = http.createServer(app);
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  config.port = server.address().port;
  t.after(() => new Promise((resolve) => server.close(resolve)));
  const local = `127.0.0.1:${config.port}`;
  const post = (body, options = {}) => {
    const {
      path: target = "/bridge/claim",
      method = "POST",
      headers = {},
      host = local,
      type = "application/json",
    } = options;
    const payload = Buffer.from(typeof body === "string" ? body : JSON.stringify(body));
    const all = {
      host,
      "content-type": type,
      "content-length": payload.length,
      ...headers,
    };
    return new Promise((resolve, reject) => {
      const req = http.request(
        { host: "127.0.0.1", port: config.port, path: target, method, headers: all },
        (res) => {
          const chunks = [];
          res.on("data", (chunk) => chunks.push(chunk));
          res.on("end", () => {
            const text = Buffer.concat(chunks).toString();
            let json = null;
            try {
              json = JSON.parse(text);
            } catch {}
            resolve({ status: res.statusCode, headers: res.headers, body: json, text });
          });
        },
      );
      req.on("error", reject);
      req.end(method === "GET" ? undefined : payload);
    });
  };
  return { store, pairing, post, config, local, unpaired, claims, deviceBridges };
}

test("claim over loopback answers a token once", async (t) => {
  const { store, pairing, post, config, claims } = await endpoint(t);
  const { code } = pairing.createCode();
  const r = await post({ code, name: "Studio Mac" });
  assert.equal(r.status, 200);
  assert.deepEqual(Object.keys(r.body).sort(), ["bridgeId", "token"]);
  assert.match(r.body.token, /^[A-Za-z0-9_-]{43}$/);
  assert.equal(store.get(r.body.bridgeId).name, "Studio Mac");
  assert.equal(store.get(r.body.bridgeId).origin, `http://127.0.0.1:${config.port}`);
  assert.equal(claims[0].source, "local");
  const again = await post({ code, name: "Studio Mac" });
  assert.deepEqual(
    [again.status, again.body],
    [400, { error: "DEVICE_BRIDGE_CODE_INVALID" }],
  );
});

test("claim through Funnel is refused with 403", async (t) => {
  const { pairing, post } = await endpoint(t);
  const { code } = pairing.createCode();
  for (const host of [undefined, remoteHost]) {
    const r = await post(
      { code, name: "x" },
      {
        host,
        headers: { "tailscale-funnel-request": "?1", "x-forwarded-for": "1.2.3.4" },
      },
    );
    assert.deepEqual([r.status, r.body], [403, { error: "DEVICE_BRIDGE_FORBIDDEN" }]);
  }
  assert.equal(pairing.openCodes()[0].claimedBy, null);
});

test("claim from a tagged tailnet device without login succeeds", async (t) => {
  const { store, pairing, post, claims } = await endpoint(t);
  const { code } = pairing.createCode();
  const r = await post(
    { code, name: "CI runner" },
    { host: remoteHost, headers: { "x-forwarded-for": "100.64.0.9" } },
  );
  assert.equal(r.status, 200);
  assert.equal(claims[0].source, "tailscale:100.64.0.9");
  assert.equal(store.get(r.body.bridgeId).origin, `https://${remoteHost}`);
});

test("claim on a configured network host names that host as the origin", async (t) => {
  const { store, pairing, post } = await endpoint(t, { network: true });
  const r = await post(
    { code: pairing.createCode().code, name: "Lab" },
    { host: networkHost },
  );
  assert.equal(r.status, 200);
  assert.equal(store.get(r.body.bridgeId).origin, `http://${networkHost}`);
  const refused = await post(
    { code: pairing.createCode().code, name: "Lab" },
    { host: "evil.example:4380" },
  );
  assert.deepEqual(
    [refused.status, refused.body],
    [403, { error: "DEVICE_BRIDGE_FORBIDDEN" }],
  );
});

test("claim from a browser is refused", async (t) => {
  const { pairing, post, local } = await endpoint(t);
  const { code } = pairing.createCode();
  for (const headers of [
    { origin: `http://${local}` },
    { "sec-fetch-site": "same-origin" },
    { "x-forwarded-for": "100.64.0.9" },
  ]) {
    const r = await post({ code, name: "x" }, { headers });
    assert.deepEqual(
      [r.status, r.body],
      [403, { error: "DEVICE_BRIDGE_FORBIDDEN" }],
      JSON.stringify(headers),
    );
  }
  const query = await post({ code, name: "x" }, { path: "/bridge/claim?token=abc" });
  assert.equal(query.status, 403);
  assert.equal(pairing.openCodes()[0].claimedBy, null);
});

test("a claim needs a JSON body of at most 4 KiB, and only POST", async (t) => {
  const { pairing, post } = await endpoint(t);
  const { code } = pairing.createCode();
  const cases = [
    [{ code, name: "x".repeat(5000) }, {}, 413, "DEVICE_BRIDGE_TOO_LARGE"],
    ["{not json", {}, 400, "DEVICE_BRIDGE_INVALID_BODY"],
    [
      `code=${code}`,
      { type: "application/x-www-form-urlencoded" },
      400,
      "DEVICE_BRIDGE_INVALID_BODY",
    ],
    ["[1]", {}, 400, "DEVICE_BRIDGE_INVALID_BODY"],
    [{ code, name: "" }, {}, 400, "DEVICE_BRIDGE_NAME_INVALID"],
  ];
  for (const [body, options, status, error] of cases) {
    const r = await post(body, options);
    assert.deepEqual(
      [r.status, r.body],
      [status, { error }],
      JSON.stringify(body).slice(0, 40),
    );
  }
  const get = await post("", { method: "GET" });
  assert.deepEqual([get.status, get.headers.allow], [405, "POST"]);
  // Nothing above spent the code.
  assert.equal((await post({ code, name: "Laptop" })).status, 200);
});

test("ten wrong codes from a source answer 429 with Retry-After", async (t) => {
  const { pairing, post } = await endpoint(t);
  const { code } = pairing.createCode();
  for (let n = 0; n < 10; n++)
    assert.equal((await post({ code: "AAAAAAAA", name: "x" })).status, 400);
  const r = await post({ code, name: "x" });
  assert.deepEqual([r.status, r.body], [429, { error: "DEVICE_BRIDGE_RATE_LIMITED" }]);
  assert.equal(Number(r.headers["retry-after"]) > 0, true);
  // Another tailnet device still claims the same code.
  const other = await post(
    { code, name: "x" },
    { host: remoteHost, headers: { "x-forwarded-for": "100.64.0.10" } },
  );
  assert.equal(other.status, 200);
});

test("the request ceiling per source answers 429 before the pairing", async (t) => {
  const { post } = await endpoint(t, { requestLimit: 3 });
  for (let n = 0; n < 3; n++)
    assert.equal((await post({ code: "x", name: "x" })).status, 400);
  const r = await post({ code: "x", name: "x" });
  assert.deepEqual([r.status, r.body], [429, { error: "DEVICE_BRIDGE_RATE_LIMITED" }]);
});

test("unpair with the bridge's token answers 204, and 401 without one", async (t) => {
  const { store, pairing, post, unpaired } = await endpoint(t);
  const claimed = await post({ code: pairing.createCode().code, name: "Laptop" });
  const { token, bridgeId } = claimed.body;
  for (const authorization of [
    undefined,
    "Bearer wrong-token-0123456789",
    `Basic ${token}`,
  ]) {
    const r = await post("", {
      path: "/bridge/unpair",
      headers: authorization ? { authorization } : {},
    });
    assert.deepEqual([r.status, r.body], [401, { error: "DEVICE_BRIDGE_UNAUTHORIZED" }]);
  }
  const r = await post("", {
    path: "/bridge/unpair",
    headers: { authorization: `Bearer ${token}` },
  });
  assert.deepEqual([r.status, r.text], [204, ""]);
  assert.deepEqual(unpaired, [{ id: bridgeId, by: "bridge" }]);
  assert.deepEqual(store.list(), []);
  // The token is dead now.
  const again = await post("", {
    path: "/bridge/unpair",
    headers: { authorization: `Bearer ${token}` },
  });
  assert.equal(again.status, 401);
});

test("a request with Authorization elsewhere is still refused", async (t) => {
  const { post, local } = await endpoint(t);
  for (const target of ["/api/health", "/bridgework"]) {
    const r = await post("", {
      method: "GET",
      path: target,
      headers: {
        authorization: "Bearer abcdefghijklmnopqrstuvwxyz",
        origin: `http://${local}`,
      },
    });
    assert.equal(r.status, 403, target);
    assert.equal(
      r.body.error,
      "Machine tokens are accepted only at the MCP, hook and device bridge endpoints.",
    );
  }
  // Without it, other paths pass on to the app.
  assert.equal((await post("", { method: "GET", path: "/bridgework" })).status, 418);
});

test("a bridge path that does not exist answers 404, a wrong method 405", async (t) => {
  const { post } = await endpoint(t);
  for (const target of ["/bridge/other", "/bridge", "/bridge/install.sh.in"]) {
    const r = await post("", { method: "GET", path: target });
    assert.deepEqual([r.status, r.body], [404, { error: "DEVICE_BRIDGE_PATH_UNKNOWN" }]);
  }
  const posted = await post("", { method: "POST", path: "/bridge/install.sh" });
  assert.deepEqual([posted.status, posted.headers.allow], [405, "GET, HEAD"]);
  const got = await post("", { method: "GET", path: "/bridge/claim" });
  assert.deepEqual([got.status, got.headers.allow], [405, "POST"]);
});

test("GET /bridge/connect tells a client whether its token is known", async (t) => {
  const { pairing, post } = await endpoint(t);
  const { code } = pairing.createCode();
  const { token } = (await post({ code, name: "Mac" })).body;
  const check = (headers, options = {}) =>
    post("", { method: "GET", path: "/bridge/connect", headers, ...options });
  const known = await check({ authorization: `Bearer ${token}` });
  assert.deepEqual(
    [known.status, known.body, known.headers.upgrade],
    [426, { error: "DEVICE_BRIDGE_UPGRADE_REQUIRED" }, "websocket"],
  );
  for (const headers of [{}, { authorization: `Bearer ${"x".repeat(43)}` }]) {
    const unknown = await check(headers);
    assert.deepEqual(
      [unknown.status, unknown.body],
      [401, { error: "DEVICE_BRIDGE_UNAUTHORIZED" }],
    );
  }
  // The transport rule holds here too: no browser, no Funnel.
  const browser = await check({ authorization: `Bearer ${token}`, origin: "http://x" });
  assert.equal(browser.status, 403);
  const funnel = await check({
    authorization: `Bearer ${token}`,
    "tailscale-funnel-request": "?1",
  });
  assert.equal(funnel.status, 403);
});

test("an unpair that fails answers 503 and leaves the bridge", async (t) => {
  const { store, pairing, post, deviceBridges } = await endpoint(t);
  const { token, bridgeId } = (await post({ code: pairing.createCode().code, name: "x" }))
    .body;
  deviceBridges.failUnpair = true;
  const r = await post("", {
    path: "/bridge/unpair",
    headers: { authorization: `Bearer ${token}` },
  });
  assert.deepEqual([r.status, r.body], [503, { error: "DEVICE_BRIDGE_UNAVAILABLE" }]);
  assert.equal(store.get(bridgeId).id, bridgeId);
});

test("a claim whose body never arrives is cut off after the body timeout", async (t) => {
  const { config } = await endpoint(t, { bodyTimeoutMs: 100 });
  const started = Date.now();
  const closed = await new Promise((resolve, reject) => {
    const socket = net.connect(config.port, "127.0.0.1", () =>
      socket.write(
        `POST /bridge/claim HTTP/1.1\r\nHost: 127.0.0.1:${config.port}\r\n` +
          "Content-Type: application/json\r\nContent-Length: 100\r\n\r\n{",
      ),
    );
    socket.on("data", () => {});
    socket.on("error", () => {});
    socket.on("close", () => resolve(Date.now() - started));
    setTimeout(() => reject(new Error("the claim was not cut off")), 3000).unref();
  });
  assert.ok(closed < 2000, `${closed} ms`);
});
