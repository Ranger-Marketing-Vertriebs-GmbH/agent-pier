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

// The web part: a plain ES module the owner's app loads. It imports nothing; React and
// the host's components come in through `api`.
const web = (
  name,
) => `// The web part of this mod: it runs in the owner's AgentPier tab, with the owner's
// rights. Plain ES module: no JSX and no package imports (React is api.React,
// elements are made with api.h); relative imports of files inside web/ work.
export function activate(api) {
  const { h, React, ui } = api;
  const title = ${JSON.stringify(name)};

  // A React component: hooks come from api.React.
  function HomePage() {
    const [count, setCount] = React.useState(0);
    return h(
      "div",
      null,
      h("p", null, \`Hello from the mod \${api.mod.id}.\`),
      h(ui.Button, { onClick: () => setCount(count + 1) }, \`Clicked \${count} times\`),
    );
  }

  // The page at /m/<id>; the menu entry in the sidebar opens it.
  api.routes.add({ path: "", component: HomePage, title });
  api.sidebar.add({ id: "home", label: title, icon: "star", path: "" });

  // Optional: return a function that stops what activate started (timers, listeners).
  return () => {};
}
`;

const readme = (id, name, withWeb) => `# ${name}

An AgentPier mod (id \`${id}\`). Read the mod guide (MCP tool \`mod_guide\`) first.

- \`mod.json\`: the manifest: permissions and tools.
- \`server.mjs\`: the mod's process; one handler per tool.
- \`agentpier-mod.mjs\`: the AgentPier client library. Do not edit it.
${
  withWeb
    ? "- \`web/main.mjs\`: the web part: a page and a menu entry in the owner's app.\n"
    : ""
}
Check with \`mod_check\`, submit with \`mod_install\` (the owner approves it in
AgentPier), resubmit changes with \`mod_reload\`, debug with \`mod_logs\`.
`;

/**
 * The files of a new mod: a manifest with one example tool, its server, the client;
 * with `web` also a web part (web/main.mjs) with one page and one menu entry.
 */
export function scaffoldFiles({ id, name, web: withWeb = false }) {
  const manifest = {
    id,
    name,
    version: "0.1.0",
    description: "",
    apiVersion: MOD_API_VERSION,
    appliesTo: "all",
    permissions: ["tools"],
    server: "server.mjs",
    ...(withWeb ? { web: "web/main.mjs" } : {}),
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
  const files = new Map([
    ["mod.json", `${JSON.stringify(manifest, null, 2)}\n`],
    ["server.mjs", SERVER],
    ["agentpier-mod.mjs", fs.readFileSync(CLIENT, "utf8")],
    ["README.md", readme(id, name, withWeb)],
  ]);
  if (withWeb) files.set("web/main.mjs", web(name));
  return files;
}
