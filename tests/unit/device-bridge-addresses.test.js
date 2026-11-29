import test from "node:test";
import assert from "node:assert/strict";
import { pairingAddresses } from "../../server/http/routes/device-bridges.js";

// Every address a bridge computer could use for AgentPier right now, and which one
// the pairing dialog offers first.
const config = ({ remoteUrl = null, hosts = null } = {}) => ({
  port: 4380,
  remoteUrl,
  network: { enabled: hosts !== null },
  networkHosts: new Set(hosts ?? []),
});
const request = (host = "127.0.0.1:4380") => ({ headers: { host } });
const install = (url, code, extra = "") =>
  `curl -fsSL ${url}/bridge/install.sh | sh -s -- --pair ${code}${extra}`;

test("network mode with two hosts and the owner on loopback offers a network host", () => {
  const answer = pairingAddresses(
    "local",
    request(),
    config({ hosts: ["192.168.1.20:4380", "studio.local:4380"] }),
    "ABCDEFGH",
  );
  assert.deepEqual(answer.addresses, [
    {
      url: "http://192.168.1.20:4380",
      via: "network",
      command: install("http://192.168.1.20:4380", "ABCDEFGH", " --accept-plain-http"),
    },
    {
      url: "http://studio.local:4380",
      via: "network",
      command: install("http://studio.local:4380", "ABCDEFGH", " --accept-plain-http"),
    },
    {
      url: "http://127.0.0.1:4380",
      via: "local",
      command: install("http://127.0.0.1:4380", "ABCDEFGH"),
    },
  ]);
  assert.equal(answer.url, "http://192.168.1.20:4380");
  assert.equal(answer.command, answer.addresses[0].command);
});

test("the owner's own network host comes first when the browser came in on it", () => {
  const answer = pairingAddresses(
    "network",
    request("studio.local:4380"),
    config({ hosts: ["192.168.1.20:4380", "studio.local:4380"] }),
    "ABCDEFGH",
  );
  assert.equal(answer.url, "http://studio.local:4380");
  assert.equal(answer.addresses.length, 3);
});

test("Tailscale and the network are both listed, Tailscale first", () => {
  const both = config({
    remoteUrl: "https://agentpier.tail1234.ts.net/",
    hosts: ["192.168.1.20:4380"],
  });
  const answer = pairingAddresses("local", request(), both, "ABCDEFGH");
  assert.deepEqual(
    answer.addresses.map(({ url, via }) => [via, url]),
    [
      ["tailscale", "https://agentpier.tail1234.ts.net"],
      ["network", "http://192.168.1.20:4380"],
      ["local", "http://127.0.0.1:4380"],
    ],
  );
  assert.equal(answer.url, "https://agentpier.tail1234.ts.net");
  assert.equal(answer.addresses[0].command.includes("--accept-plain-http"), false);
  // An owner on the network branch gets the network host although Tailscale is set.
  const network = pairingAddresses("network", request("192.168.1.20:4380"), both, "X");
  assert.equal(network.url, "http://192.168.1.20:4380");
  const tailnet = pairingAddresses(
    "tailscale",
    request("agentpier.tail1234.ts.net"),
    both,
    "X",
  );
  assert.equal(tailnet.url, "https://agentpier.tail1234.ts.net");
});

test("without Tailscale and network mode only the local address is offered", () => {
  const answer = pairingAddresses("local", request(), config(), "ABCDEFGH");
  assert.deepEqual(answer.addresses, [
    {
      url: "http://127.0.0.1:4380",
      via: "local",
      command: install("http://127.0.0.1:4380", "ABCDEFGH"),
    },
  ]);
  assert.equal(answer.url, "http://127.0.0.1:4380");
  // Hosts listed while network mode is off are not offered.
  const off = {
    ...config({ hosts: ["192.168.1.20:4380"] }),
    network: { enabled: false },
  };
  assert.equal(pairingAddresses("local", request(), off, "X").addresses.length, 1);
});
