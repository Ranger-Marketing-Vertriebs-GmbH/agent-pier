// A stand-in for the key vault's forwarder socket in model door tests: an HTTP server on
// a temporary Unix socket that records every request it gets. `answer(req, res, entry)`
// answers it (default 200 JSON); `hold: true` keeps each request open until `release()`.
// Socket paths stay under /tmp/apm- for the 104-byte limit of macOS.
import fs from "node:fs";
import http from "node:http";
import path from "node:path";

export async function startStubForwarder(t, { answer, hold = false } = {}) {
  const folder = fs.mkdtempSync("/tmp/apm-");
  const socket = path.join(folder, "f.sock");
  const requests = [];
  const held = [];
  const sockets = new Set();
  const reply = (req, res, entry) => {
    if (answer) return answer(req, res, entry);
    res.writeHead(200, { "content-type": "application/json" });
    res.end('{"ok":true}\n');
  };
  const server = http.createServer((req, res) => {
    const chunks = [];
    const entry = { method: req.method, url: req.url, headers: req.headers, body: "" };
    requests.push(entry);
    req.on("data", (chunk) => chunks.push(chunk));
    req.on("end", () => {
      entry.body = Buffer.concat(chunks).toString("utf8");
      if (hold) held.push(() => reply(req, res, entry));
      else reply(req, res, entry);
    });
  });
  server.on("connection", (client) => {
    sockets.add(client);
    client.once("close", () => sockets.delete(client));
  });
  await new Promise((resolve) => server.listen(socket, resolve));
  t.after(async () => {
    for (const client of sockets) client.destroy();
    await new Promise((resolve) => server.close(() => resolve()));
    fs.rmSync(folder, { recursive: true, force: true });
  });
  return {
    socket,
    requests,
    held,
    release() {
      for (const answerHeld of held.splice(0)) answerHeld();
    },
  };
}

/** One request to `port` on 127.0.0.1: `{ status, headers, body }`. */
export function send(port, { method = "GET", path: target, headers = {}, body } = {}) {
  return new Promise((resolve, reject) => {
    const req = http.request(
      { host: "127.0.0.1", port, method, path: target, headers, agent: false },
      (res) => {
        const chunks = [];
        res.on("data", (chunk) => chunks.push(chunk));
        res.on("end", () =>
          resolve({
            status: res.statusCode,
            headers: res.headers,
            body: Buffer.concat(chunks).toString("utf8"),
          }),
        );
      },
    );
    req.on("error", reject);
    req.end(body);
  });
}

/** Resolves once `check()` is true, polling every 5 ms for up to 5 s. */
export async function until(check) {
  for (let waited = 0; waited < 5000; waited += 5) {
    if (check()) return;
    await new Promise((resolve) => setTimeout(resolve, 5));
  }
  throw new Error("condition not met in time");
}
