// ProxyCommand of a session's ssh_config for an access whose password the key vault
// holds: `node vault-relay-proxy.js <door socket> <capability file> <accessId>` reads the
// session's SSH tools capability file, connects to the server's relay door
// (ssh-relay-door.js), writes the door's first line and then joins ssh's stdin and
// stdout to it; the door joins it to the vault's relay. Node builtins only and no
// sibling imports, so a sandbox needs to grant read on this one file. Exit 0 when the
// door closes, 1 with one line when it does not answer, 2 on bad arguments or a bad
// capability file.
import fs from "node:fs";
import net from "node:net";

// The longest Unix socket path both macOS and Linux take (vault-relay-wire.js).
const maxSocketPathBytes = 103;
const maxCapabilityBytes = 4096;
// The line format of ssh-relay-door-wire.js (doorLine, parseDoorLine), kept here so the
// helper imports no sibling module.
const sessionIdPattern = /^[A-Za-z0-9][A-Za-z0-9_-]{0,79}$/;
const tokenPattern = /^[a-f0-9]{64}$/;
const accessIdPattern = /^[0-9a-f-]{36}$/;
const doorLine = ({ sessionId, token }, accessId) =>
  `${sessionId}.${token} ${accessId}\n`;

const usage = () => {
  process.stderr.write(
    "agentpier: usage: vault-relay-proxy.js <door socket> <capability file> <access id>\n",
  );
  process.exit(2);
};

const [socketPath, capabilityFile, accessId] = process.argv.slice(2);
if (
  process.argv.length !== 5 ||
  !socketPath ||
  Buffer.byteLength(socketPath) > maxSocketPathBytes ||
  !capabilityFile ||
  !accessIdPattern.test(accessId ?? "")
)
  usage();

// The capability file: a regular file of at most 4096 bytes, never through a link.
function readCapability(file) {
  let fd;
  try {
    fd = fs.openSync(file, fs.constants.O_RDONLY | fs.constants.O_NOFOLLOW);
    const stat = fs.fstatSync(fd);
    if (!stat.isFile() || stat.size > maxCapabilityBytes) return null;
    const buffer = Buffer.alloc(maxCapabilityBytes + 1);
    const size = fs.readSync(fd, buffer, 0, buffer.length, 0);
    if (size > maxCapabilityBytes) return null;
    const value = JSON.parse(buffer.subarray(0, size).toString("utf8"));
    if (
      typeof value?.sessionId !== "string" ||
      !sessionIdPattern.test(value.sessionId) ||
      typeof value.token !== "string" ||
      !tokenPattern.test(value.token)
    )
      return null;
    return { sessionId: value.sessionId, token: value.token };
  } catch {
    return null;
  } finally {
    if (fd !== undefined) fs.closeSync(fd);
  }
}

const capability = readCapability(capabilityFile);
if (!capability) {
  process.stderr.write("agentpier: the SSH tools' capability file is unusable\n");
  process.exit(2);
}

let connected = false;
const door = net.connect(socketPath);
// Waits for the bytes already written to stdout before leaving.
const leave = (code) => process.stdout.write("", () => process.exit(code));

door.on("connect", () => {
  connected = true;
  door.write(doorLine(capability, accessId));
  process.stdin.pipe(door);
  door.pipe(process.stdout, { end: false });
});
door.on("error", (error) => {
  if (connected) return process.exit(1);
  process.stderr.write(
    `agentpier: the SFTP relay does not answer (${error.code ?? "error"})\n`,
  );
  process.exit(1);
});
door.on("close", () => leave(0));
// ssh closed its end: nothing more can be delivered.
process.stdout.on("error", () => process.exit(0));
process.stdin.on("error", () => door.end());
