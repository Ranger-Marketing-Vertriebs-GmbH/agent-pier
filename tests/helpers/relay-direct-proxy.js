// A ProxyCommand for tests that talk to the vault daemon's relay directly, without the
// server's relay door: `node relay-direct-proxy.js <relay socket> [<login> <key>]` writes
// the relay's first line `<login> <key>` when given, then joins ssh's stdin and stdout to
// the socket. Sessions reach the relay through vault-relay-proxy.js and the door instead.
import net from "node:net";

const relay = net.connect(process.argv[2]);
const [login, key] = process.argv.slice(3);
relay.on("connect", () => {
  if (login && key) relay.write(`${login} ${key}\n`);
  process.stdin.pipe(relay);
  relay.pipe(process.stdout, { end: false });
});
relay.on("error", () => process.exit(1));
relay.on("close", () => process.stdout.write("", () => process.exit(0)));
process.stdout.on("error", () => process.exit(0));
process.stdin.on("error", () => relay.end());
