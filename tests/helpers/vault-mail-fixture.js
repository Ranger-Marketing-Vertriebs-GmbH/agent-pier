import { randomBytes, randomUUID } from "node:crypto";
import fs from "node:fs";
import net from "node:net";
import path from "node:path";
import { accessDigest } from "../../server/features/ssh/vault-access-wire.js";
import { MailFiles } from "../../vault/mail-files.mjs";
import { serveMailRelay } from "../../vault/mail-relay.mjs";

// The mail relay of the vault daemon served in-process on a Unix socket under /tmp/apv-,
// with scripted mail servers, a plain loopback transport and a line client.

/** The test password: plain words, a quote, a literal marker, a backslash, non-ASCII. */
export const word = `pw "mail" {5} \\ ü ${randomUUID()}`;

// The audit and log lines of every relay a test file started, kept when its folder
// goes, and the readers of the relays still running.
const output = [];
const live = [];

/** Every audit and log line of the relays started so far (the live ones included). */
export const relayOutput = () => [...output, ...live.flatMap((read) => read())];

function readLines(file) {
  try {
    return fs.readFileSync(file, "utf8").split("\n").filter(Boolean);
  } catch {
    return [];
  }
}

/**
 * Serves a mail relay with its own record folder, audit log and access key (`accessKey`;
 * the relay knows its digest, or `digest` when given). `limits` and `transport` reach serveMailRelay unchanged
 * (undefined: its defaults).
 */
export async function startMailRelay(t, { limits, transport, digest } = {}) {
  const dir = fs.mkdtempSync("/tmp/apv-");
  const accessKey = randomBytes(32).toString("base64url");
  const socket = path.join(dir, "m.sock");
  const auditFile = path.join(dir, "audit.log");
  const records = new MailFiles({ root: path.join(dir, "mail") });
  const logLines = [];
  const server = net.createServer();
  const clients = new Set();
  server.on("connection", (client) => {
    clients.add(client);
    client.on("close", () => clients.delete(client));
  });
  const relay = serveMailRelay({
    server,
    records,
    auditFile,
    uid: 501,
    instanceId: "a",
    log: (line) => logLines.push(line),
    limits,
    transport,
    accessDigest: digest === undefined ? accessDigest(accessKey) : digest,
  });
  await new Promise((resolve) => server.listen(socket, resolve));
  const read = () => [...readLines(auditFile), ...logLines];
  live.push(read);
  t.after(async () => {
    for (const client of clients) client.destroy();
    await new Promise((resolve) => server.close(resolve));
    live.splice(live.indexOf(read), 1);
    output.push(...read());
    fs.rmSync(dir, { recursive: true, force: true });
  });
  return {
    socket,
    records,
    relay,
    logLines,
    accessKey,
    // What a request line starts with: the access key and a space.
    keyWord: `${accessKey} `,
    auditLines: () => readLines(auditFile).map((line) => JSON.parse(line)),
  };
}

/**
 * A transport without TLS, in the shape of mail-transport.mjs (`{ socket, ready }`):
 * `secure` hands the socket back and counts the calls; `sockets` lists every socket
 * `open` made.
 */
export function plainTransport() {
  const transport = {
    secured: 0,
    sockets: [],
    open: ({ host, port }) => {
      const socket = net.connect(port, host);
      transport.sockets.push(socket);
      const ready = new Promise((resolve, reject) => {
        socket.on("error", reject);
        socket.once("close", () => reject(new Error("closed")));
        socket.once("connect", resolve);
      });
      return { socket, ready };
    },
    secure: (socket) => {
      transport.secured += 1;
      return { socket, ready: Promise.resolve() };
    },
  };
  return transport;
}

/** A TCP server on 127.0.0.1 that hands each connection to `onConnection`. */
export async function scriptedServer(t, onConnection) {
  const sockets = new Set();
  const server = net.createServer((socket) => {
    sockets.add(socket);
    socket.on("error", () => {});
    socket.on("close", () => sockets.delete(socket));
    onConnection(socket);
  });
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  t.after(() => {
    for (const socket of sockets) socket.destroy();
    return new Promise((resolve) => server.close(resolve));
  });
  return { port: server.address().port };
}

/** Calls `handler(text)` for every line (without its line end) the socket receives. */
export function onLines(socket, handler) {
  let buffer = "";
  socket.on("data", (chunk) => {
    buffer += chunk.toString("latin1");
    for (let end = buffer.indexOf("\n"); end !== -1; end = buffer.indexOf("\n")) {
      const line = buffer.slice(0, end).replace(/\r$/, "");
      buffer = buffer.slice(end + 1);
      handler(line);
    }
  });
}

/** A port nothing listens on (taken from a listener that was closed again). */
export async function closedPort() {
  const server = net.createServer();
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  const { port } = server.address();
  await new Promise((resolve) => server.close(resolve));
  return port;
}

/**
 * A client of the relay socket that wrote `requestLine`. `read(pattern)` resolves the
 * text received since the last read once it matches (rejects after `timeoutMs`);
 * `closed` resolves with the text received since the last read when the socket closes.
 */
export async function ask(socket, requestLine, { timeoutMs = 5000 } = {}) {
  const client = net.connect(socket);
  client.on("error", () => {});
  await new Promise((resolve, reject) => {
    client.once("connect", resolve);
    client.once("error", reject);
  });
  let text = "";
  let waiter = null;
  const check = () => {
    if (!waiter || !waiter.pattern.test(text)) return;
    const { resolve, timer } = waiter;
    waiter = null;
    clearTimeout(timer);
    const seen = text;
    text = "";
    resolve(seen);
  };
  client.on("data", (chunk) => {
    text += chunk.toString("latin1");
    check();
  });
  const closed = new Promise((resolve) =>
    client.once("close", () => {
      if (waiter) {
        clearTimeout(waiter.timer);
        waiter.reject(new Error(`closed before ${waiter.pattern}; got ${text}`));
        waiter = null;
      }
      resolve(text);
    }),
  );
  if (requestLine !== undefined) client.write(requestLine);
  return {
    socket: client,
    closed,
    read: (pattern) =>
      new Promise((resolve, reject) => {
        const timer = setTimeout(() => {
          waiter = null;
          reject(new Error(`no ${pattern} within ${timeoutMs} ms; got ${text}`));
        }, timeoutMs);
        waiter = { pattern, resolve, reject, timer };
        check();
      }),
    write: (data) => client.write(data),
    destroy: () => client.destroy(),
  };
}

/** A mail record for the relay's tests; both servers on 127.0.0.1. */
export const mailRecord = (over = {}) => ({
  accountId: randomUUID(),
  revision: randomUUID(),
  imap: { host: "127.0.0.1", port: 993, security: "tls" },
  smtp: { host: "127.0.0.1", port: 587, security: "starttls" },
  imapUser: "owner@example.com",
  smtpUser: "owner@example.com",
  password: word,
  ...over,
});

/** Resolves once `condition()` holds; rejects after `timeoutMs`. */
export async function until(condition, { timeoutMs = 5000 } = {}) {
  const started = Date.now();
  while (!condition()) {
    if (Date.now() - started > timeoutMs) throw new Error("condition not met in time");
    await new Promise((resolve) => setTimeout(resolve, 10));
  }
}
