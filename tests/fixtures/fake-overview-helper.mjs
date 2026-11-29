// The overview helper of the fake device (fake-android-device.mjs): what AgentPier's
// own helper on a real device answers (android-helper/, overview-helper.js), made of
// the uiautomator dump the fake device shows, so both paths show the same screen.
// It knows the wire format on its own account: nothing of the server is imported.
const entities = { lt: "<", gt: ">", amp: "&", quot: '"', apos: "'" };
const plain = (value) =>
  value.replace(/&(?:#(\d+)|(\w+));/g, (whole, code, name) =>
    code ? String.fromCodePoint(Number(code)) : (entities[name] ?? whole),
  );
const texts = ["text", "resource-id", "class", "package", "content-desc", "hint"];
const flags = [
  "checkable",
  "checked",
  "clickable",
  "focused",
  "scrollable",
  "long-clickable",
  "password",
  "selected",
];

/** The nodes of the uiautomator dump `xml` as the helper prints them. */
export function helperNodes(xml) {
  const nodes = [];
  for (const [, body] of xml.matchAll(/<node\b([^>]*)>/g)) {
    const read = {};
    for (const [, name, double, single] of body.matchAll(
      /([\w:-]+)=(?:"([^"]*)"|'([^']*)')/g,
    ))
      read[name] = plain(double ?? single);
    const node = { bounds: (read.bounds.match(/-?\d+/g) ?? []).map(Number) };
    for (const name of texts) if (read[name]) node[name] = read[name];
    for (const name of flags) if (read[name] === "true") node[name] = true;
    if (read.enabled === "false") node.enabled = false;
    nodes.push(node);
  }
  return nodes;
}

/**
 * The helper's standard output for the screen of the dump `xml`, called with the
 * arguments `protocol`, `quietMs` and `maxWaitMs`: the header line and the JSON.
 */
export function helperOutput(xml, [protocol, quietMs, maxWaitMs]) {
  if (protocol !== "1" || !/^\d+$/.test(quietMs) || !/^\d+$/.test(maxWaitMs))
    return Buffer.from("agentpier-overview: usage: 1 <quietMs> <maxWaitMs>\n");
  const body = Buffer.from(
    JSON.stringify({
      settled: true,
      waitedMs: Math.min(Number(quietMs), Number(maxWaitMs)),
      nodes: helperNodes(xml),
      truncated: false,
    }),
  );
  return Buffer.concat([Buffer.from(`agentpier-overview 1 ${body.length}\n`), body]);
}
