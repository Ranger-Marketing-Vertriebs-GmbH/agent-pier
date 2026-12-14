import fs from "node:fs";
import { MOD_API_VERSION } from "./mod-manifest.js";

const CLIENT = new URL("./client/agentpier-mod.mjs", import.meta.url);

const SERVER = `import { connect } from "./agentpier-mod.mjs";

// stdout is AgentPier's protocol channel: never write to it. console.log goes to the
// mod log (mod_logs).
const host = connect({
  tools: {
    // Exposed to sessions as mod__<id>__hello. The input was checked against the
    // inputSchema in mod.json; the result must be JSON-serializable.
    async hello(input, session) {
      return {
        greeting: \`Hello, \${input.name}!\`,
        session, // { id, cli, projectId } of the calling session
      };
    },
  },
  async onStart() {
    console.log(\`Mod \${host.modId} started.\`);
  },
});
`;

const readme = (id, name) => `# ${name}

An AgentPier mod (id \`${id}\`). Read the mod guide (MCP tool \`mod_guide\`) first.

- \`mod.json\`: the manifest: permissions and tools.
- \`server.mjs\`: the mod's process; one handler per tool.
- \`agentpier-mod.mjs\`: the AgentPier client library. Do not edit it.

Check with \`mod_check\`, submit with \`mod_install\` (the owner approves it in
AgentPier), resubmit changes with \`mod_reload\`, debug with \`mod_logs\`.
`;

/** The files of a new mod: a manifest with one example tool, its server, the client. */
export function scaffoldFiles({ id, name }) {
  const manifest = {
    id,
    name,
    version: "0.1.0",
    description: "",
    apiVersion: MOD_API_VERSION,
    appliesTo: "all",
    permissions: ["tools"],
    server: "server.mjs",
    tools: [
      {
        name: "hello",
        description: "Greets someone by name and tells which session asked.",
        inputSchema: {
          type: "object",
          properties: { name: { type: "string", minLength: 1, maxLength: 100 } },
          required: ["name"],
        },
        readOnly: true,
      },
    ],
  };
  return new Map([
    ["mod.json", `${JSON.stringify(manifest, null, 2)}\n`],
    ["server.mjs", SERVER],
    ["agentpier-mod.mjs", fs.readFileSync(CLIENT, "utf8")],
    ["README.md", readme(id, name)],
  ]);
}
