// ProxyCommand of a session's ssh_config for an access whose password the key vault
// holds: `node vault-relay-proxy.js <relay socket>` joins ssh's stdin and stdout to the
// vault's relay socket. Node builtins only and no sibling imports, so a sandbox needs to
// grant read on this one file. Exit 0 when the relay closes, 1 with one line when it
// does not answer, 2 on a missing or overlong socket path.
import net from "node:net";

// The longest Unix socket path both macOS and Linux take (vault-relay-wire.js).
const maxSocketPathBytes = 103;

const socketPath = process.argv[2];
if (!socketPath || Buffer.byteLength(socketPath) > maxSocketPathBytes) {
  process.stderr.write("agentpier: usage: vault-relay-proxy.js <relay socket>\n");
  process.exit(2);
}

let connected = false;
const relay = net.connect(socketPath);
// Waits for the bytes already written to stdout before leaving.
const leave = (code) => process.stdout.write("", () => process.exit(code));

relay.on("connect", () => {
  connected = true;
  process.stdin.pipe(relay);
  relay.pipe(process.stdout, { end: false });
});
relay.on("error", (error) => {
  if (connected) return process.exit(1);
  process.stderr.write(
    `agentpier: the key vault relay does not answer (${error.code ?? "error"})\n`,
  );
  process.exit(1);
});
relay.on("close", () => leave(0));
// ssh closed its end: nothing more can be delivered.
process.stdout.on("error", () => process.exit(0));
process.stdin.on("error", () => relay.end());
