// The session tools of mods (agentpier_session): the authoring tools through which a
// session with the mods:author scope writes, checks, submits and debugs a mod, and the
// tools that enabled mods offer (`mod__<id>__<tool>`) to the owner's interactive
// sessions. Texts are English: AI sessions read them. With AGENTPIER_MODS=off none of
// them is offered.
import fs from "node:fs";
import path from "node:path";
import { execFile } from "node:child_process";
import { z } from "zod";
import { readJSON } from "../../lib/storage.js";
import { exposedToolName, parseManifest, reservedIdIssue } from "./mod-manifest.js";
import { modSessionProjectId } from "./mod-host-api.js";
import { isOwnerInteractiveSession } from "./owner-sessions.js";
import { scaffoldFiles } from "./mod-scaffold.js";
import { checkWebPart } from "./mod-web-check.js";
import { outdatedHooks } from "./hook-points.js";
import { createGuideTopics } from "./mod-guide-topics.js";
import { createGuideChapters } from "./mod-guide-chapters.js";

const SCOPE = "mods:author";
const CHECK_TIMEOUT_MS = 10_000;
const PREFIX = "mod__";
const guideTopics = createGuideTopics();
const guideChapters = createGuideChapters();

const dir = z.string().min(1).max(500);
const modId = z
  .string()
  .regex(/^[a-z][a-z0-9-]{1,30}$/)
  .refine((id) => !id.includes("--"), "must not contain --");
// How a session gets a mod tool list that changed: the tool list of a running session
// is fixed when it starts; the owner's Reload & resume restarts the CLI with this
// conversation and the current tools. AgentPier offers sessions no tool to reload
// themselves.
const RELOAD =
  "Mod tools appear in new sessions, and in a running session (this one too) after the owner reloads it with Reload & resume in AgentPier; the conversation continues. Once the owner has approved and enabled the mod, ask the owner to reload this session instead of falling back to another scheduler or tool.";
const APPROVAL =
  "The owner approves a new mod, and every new permission or tool, in AgentPier (Mods page); while the mod's development mode is on, a change that adds no permission or tool (code, descriptions, schemas, appliesTo) publishes without approval.";

export const modAuthorTools = {
  mod_guide: {
    description:
      "Read this before writing an AgentPier mod (a program AgentPier runs, not a plugin or mod for the coding CLI itself). Without topic it returns the start page: what mods are and cannot do, the workflow from mod_create to approval, the manifest and permissions, and a table of the further chapters. With topic it returns one chapter: server (client library, tool handlers, host API, process rules, limits), hooks (server hooks: events for finished turns and runs, the notification filter, timeouts, an example), web (the web part and its api reference; read it before writing web code), web-example, parts (replacing or wrapping built-in parts such as chat.composer; also read web), routes-live, checking (mod_check, updates, failures, mistakes), or all (the whole guide, large). Three more topics return names a web part may use: tokens (design token names and value rules), icons (icon names), texts (UI texts whose key, German or English text contains query, as { key, de, en }, at most 30). An unknown topic answers with the list of topics.",
    schema: z
      .strictObject({
        topic: z.string().trim().min(1).max(40).optional(),
        query: z.string().trim().min(1).max(100).optional(),
      })
      .refine((input) => (input.topic === "texts") === (input.query !== undefined), {
        message: "query is required with topic texts and allowed only there",
        path: ["query"],
      }),
    readOnly: true,
  },
  mod_create: {
    description:
      "Create a new AgentPier mod folder from the template (not a CLI plugin): mod.json with one example tool, server.mjs, the client library agentpier-mod.mjs and README.md; with web: true also web/main.mjs, a web part that adds a page and a menu entry to the owner's app. With web: true and server: false (default true) the mod has only a web part: no server.mjs, no client library, no tools and no permissions, just mod.json, README.md and web/main.mjs. `dir` is relative to this session's working folder and must not exist or be empty. The folder is only the draft mod_install copies into AgentPier: do not commit it to the project unless the owner wants the mod's source there (ask when unsure). Nothing is installed yet. Next: edit the files, then call mod_check.",
    schema: z
      .strictObject({
        id: modId,
        name: z.string().min(1).max(60),
        dir,
        web: z.boolean().optional(),
        server: z.boolean().optional(),
      })
      .refine((input) => input.server !== false || input.web === true, {
        message:
          "server: false needs web: true (a mod needs a server part or a web part)",
        path: ["server"],
      }),
    readOnly: false,
    destructive: false,
  },
  mod_check: {
    description:
      "Check an AgentPier mod folder without running it: parses mod.json, lets Node check the syntax of the server entry and, for a web part, of every script under web/, its imports (relative and inside web/ only), the entry's activate export and the file types served. It also reports a hook written for another version of its point than this AgentPier offers (the hook would never run). Returns { ok, issues }. Next: fix the issues, then submit with mod_install (new mod) or mod_reload (installed mod).",
    schema: z.strictObject({ dir }),
    readOnly: true,
  },
  mod_install: {
    description: `Submit a new AgentPier mod folder (relative to this session's working folder) to AgentPier. ${APPROVAL} The answer says whether the request waits for the owner. After approval the owner enables the mod; its tools are named mod__<id>__<tool>. ${RELOAD}`,
    schema: z.strictObject({ dir }),
    readOnly: false,
    destructive: false,
  },
  mod_reload: {
    description: `Submit the changed folder of an installed AgentPier mod again. It republishes the mod's files and does not reload this session; Reload & resume is the owner's action on a session in AgentPier. ${APPROVAL} A running mod restarts on the new code once it is published. Check the result with mod_logs. Changed tools (names, descriptions, schemas) reach a running session only after its Reload & resume.`,
    schema: z.strictObject({ dir }),
    readOnly: false,
    destructive: false,
  },
  mods_list: {
    description:
      "List the mods in AgentPier: id, name, version, status (the process: running, starting, restarting, failed, stopped; app for an enabled mod without a server part, which has no process and is fine), enabled, whether a request waits for the owner, the tool names they expose, and the hooks they declare (hookNotes names a hook written for another version of its point, which is not delivered).",
    schema: z.strictObject({}),
    readOnly: true,
  },
  mod_logs: {
    description:
      "Read the last lines of a mod's log: its stderr and console output and the problems AgentPier found (crashes, failed starts). `tail` 1-500, default 100. Use it to debug a mod that is not running or whose tool fails.",
    schema: z.strictObject({
      id: modId,
      tail: z.number().int().min(1).max(500).optional(),
    }),
    readOnly: true,
  },
  mod_disable: {
    description:
      "Stop and disable a mod whose active version this session submitted, for example when it misbehaves. Only the owner can enable it again in AgentPier.",
    schema: z.strictObject({ id: modId }),
    readOnly: false,
    destructive: false,
  },
};

const fail = (code, status, message) =>
  Object.assign(new Error(message), { code, status });
const unavailable = () =>
  fail("MOD_UNAVAILABLE", 403, "AgentPier access revoked or session unavailable.");

const modsOn = (services) => Boolean(services.mods?.enabledGlobally);

// The stored record of a session, read synchronously (the tool list is synchronous).
function storedSession(services, id) {
  try {
    return readJSON(services.sessions.file(id), null);
  } catch {
    return null;
  }
}

// Converted input schemas by tool and schema; a schema zod cannot read is logged once.
const schemas = new Map();
function toolSchema(services, { exposedName, modId: id, tool }) {
  const key = `${exposedName}\n${JSON.stringify(tool.inputSchema)}`;
  if (schemas.has(key)) return schemas.get(key);
  let schema = null;
  try {
    schema = z.fromJSONSchema(tool.inputSchema);
  } catch (error) {
    try {
      services.mods.log(
        id,
        `Tool ${tool.name} is not offered: its inputSchema is not supported (${error.message}).`,
      );
    } catch {
      // The mod may be gone.
    }
  }
  if (schemas.size > 500) schemas.clear();
  schemas.set(key, schema);
  return schema;
}

// The session's record when it is an owner interactive session (owner-sessions.js):
// only those get mod tools, the authoring tools included.
function ownerSession(services, sessionId) {
  const session = storedSession(services, sessionId);
  try {
    return isOwnerInteractiveSession(session, services) ? session : null;
  } catch {
    return null;
  }
}

// Every session lists its tools through here: a mods failure (an unreadable index)
// costs only the mod tools, logged once per process; the authoring tools stay and
// answer with the store's error when called.
let listFailureLogged = false;
function modTools(services, session) {
  try {
    const projectId = modSessionProjectId(services, session.id);
    return services.mods.toolsFor({ cli: session.tool, projectId });
  } catch (error) {
    if (!listFailureLogged) {
      listFailureLogged = true;
      console.error(
        `AgentPier offers no mod tools: ${error?.code || error?.message || "unknown error"}`,
      );
    }
    return [];
  }
}

export function modToolEntries(grant, context, services) {
  if (!context?.sessionId || !modsOn(services)) return [];
  const session = ownerSession(services, context.sessionId);
  if (!session) return [];
  const entries = grant.scopes.includes(SCOPE) ? Object.entries(modAuthorTools) : [];
  for (const item of modTools(services, session)) {
    const schema = toolSchema(services, item);
    if (!schema) continue;
    entries.push([
      item.exposedName,
      {
        description:
          item.tool.description || `Tool ${item.tool.name} of mod ${item.modId}.`,
        schema,
        readOnly: item.tool.readOnly,
        destructive: false,
      },
    ]);
  }
  return entries;
}

export const isModTool = (name) =>
  Object.hasOwn(modAuthorTools, name) || String(name).startsWith(PREFIX);

async function callerSession(services, context, { author }) {
  const grant = context?.sessionId && services.sessionMcp?.grantFor(context.sessionId);
  if (!grant || !modsOn(services)) throw unavailable();
  if (author && !grant.scopes?.includes(SCOPE)) throw unavailable();
  try {
    (context.revalidateSession ?? context.revalidate)?.();
  } catch {
    throw unavailable();
  }
  let session = null;
  try {
    session = (await services.sessions.get(context.sessionId)) ?? null;
  } catch (error) {
    if (error?.status !== 404) throw error;
  }
  if (!isOwnerInteractiveSession(session, services)) throw unavailable();
  return session;
}

const inside = (root, target) => {
  const relative = path.relative(root, target);
  return relative === "" || (!relative.startsWith("..") && !path.isAbsolute(relative));
};

// `dir` inside the session's working folder, symbolic links resolved.
function folderOf(session, relative) {
  const outside = () =>
    fail("MOD_DIR_OUTSIDE", 400, "dir must stay inside this session's working folder.");
  let root;
  try {
    root = fs.realpathSync(session.cwd);
  } catch {
    throw outside();
  }
  const target = path.resolve(root, relative);
  let existing = target;
  while (!fs.existsSync(existing)) existing = path.dirname(existing);
  const real = path.join(fs.realpathSync(existing), path.relative(existing, target));
  if (!inside(root, real)) throw outside();
  return real;
}

function readManifest(folder) {
  let raw;
  try {
    raw = JSON.parse(fs.readFileSync(path.join(folder, "mod.json"), "utf8"));
  } catch (error) {
    throw Object.assign(fail("MOD_MANIFEST_INVALID", 400, "mod.json is unreadable."), {
      issues: [
        error.code === "ENOENT" ? "mod.json is missing" : "mod.json is not valid JSON",
      ],
    });
  }
  return parseManifest(raw);
}

function syntaxCheck(file) {
  return new Promise((resolve) => {
    execFile(
      process.execPath,
      ["--check", file],
      { timeout: CHECK_TIMEOUT_MS, shell: false, maxBuffer: 256 * 1024 },
      (error, _stdout, stderr) =>
        resolve(
          error
            ? error.killed
              ? "the syntax check timed out"
              : String(stderr || error.message)
                  .trim()
                  .slice(0, 2000)
            : null,
        ),
    );
  });
}

async function checkFolder(folder, installed = () => false) {
  let manifest;
  try {
    manifest = readManifest(folder);
  } catch (error) {
    if (error.code === "MOD_MANIFEST_INVALID") return { ok: false, issues: error.issues };
    throw error;
  }
  const issues = [];
  if (manifest.server) {
    const entry = path.join(folder, ...manifest.server.split("/"));
    let real = null;
    try {
      real = fs.realpathSync(entry);
    } catch {
      issues.push(`server: ${manifest.server} does not exist`);
    }
    if (real && !inside(fs.realpathSync(folder), real))
      issues.push(`server: ${manifest.server} is outside the mod folder`);
    else if (real) {
      const problem = await syntaxCheck(real);
      if (problem) issues.push(`server: ${problem}`);
    }
  }
  // Only a new mod is refused the id, as on submit.
  const reserved = !installed(manifest.id) && reservedIdIssue(manifest.id);
  if (reserved) issues.push(reserved);
  // A hook written for another version of its point is never called.
  for (const { point, wanted, offered } of outdatedHooks(manifest))
    issues.push(
      `hooks: ${point} is written for version ${wanted}, but this AgentPier offers version ${offered}; the hook would never run`,
    );
  issues.push(...(await checkWebPart(folder, manifest)));
  return { id: manifest.id, ok: !issues.length, issues };
}

// mod_guide: the start page, a chapter, or a name lookup; an unknown topic lists them.
function guideAnswer(services, { topic, query }) {
  if (!topic) return { guide: guideChapters.start() };
  if (["tokens", "icons", "texts"].includes(topic))
    return (services.modGuideTopics ?? guideTopics).topic(topic, { query });
  const guide = guideChapters.chapter(topic);
  if (guide === null)
    return {
      error: `Unknown topic ${topic}.`,
      topics: guideChapters.topics(),
    };
  return { topic, guide };
}

function createMod(session, { id, name, dir: relative, web = false, server = true }) {
  const folder = folderOf(session, relative);
  if (fs.existsSync(folder) && fs.readdirSync(folder).length)
    throw fail("MOD_DIR_NOT_EMPTY", 409, `${relative} exists and is not empty.`);
  fs.mkdirSync(folder, { recursive: true });
  const files = scaffoldFiles({ id, name, web, server });
  for (const [file, content] of files) {
    const target = path.join(folder, ...file.split("/"));
    fs.mkdirSync(path.dirname(target), { recursive: true });
    fs.writeFileSync(target, content, { flag: "wx" });
  }
  return {
    dir: relative,
    files: [...files.keys()],
    next: !server
      ? "Read mod_guide with topic web (and checking), edit mod.json and web/main.mjs, then call mod_check and mod_install. This mod has no server part."
      : web
        ? "Read mod_guide with topic web, edit mod.json, server.mjs and web/main.mjs, then call mod_check and mod_install."
        : "Read mod_guide, edit mod.json and server.mjs, then call mod_check and mod_install.",
  };
}

async function submit(services, session, input, { reload }) {
  const folder = folderOf(session, input.dir);
  if (reload) {
    const { id } = readManifest(folder);
    try {
      services.mods.get(id);
    } catch (error) {
      if (error?.code !== "MOD_UNKNOWN") throw error;
      throw fail(
        "MOD_NOT_INSTALLED",
        404,
        `The mod ${id} is not installed. Submit it with mod_install first.`,
      );
    }
  }
  const answer = await services.mods.submit({
    sessionId: session.id,
    path: path.relative(fs.realpathSync(session.cwd), folder) || ".",
  });
  return {
    ...answer,
    next:
      answer.outcome === "pending"
        ? `The owner must approve this request in AgentPier (Mods page) before it takes effect; tell the user. ${RELOAD}`
        : `Published without approval; a running mod restarts on the new code. Check it with mod_logs. ${RELOAD}`,
  };
}

function listMods(services) {
  return services.mods.list().map((record) => {
    // A mod never approved has only its request's manifest.
    const manifest = record.manifest ?? record.pending?.manifest;
    return {
      id: record.id,
      name: manifest?.name ?? record.id,
      version: manifest?.version ?? null,
      status: record.status,
      enabled: record.enabled,
      pending: Boolean(record.pending),
      tools: record.revision
        ? (record.manifest?.tools ?? []).map((tool) =>
            exposedToolName(record.id, tool.name),
          )
        : [],
      hooks: record.revision
        ? (record.manifest?.hooks ?? []).map(({ point, version }) => ({ point, version }))
        : [],
      hookNotes: record.hookNotes ?? [],
    };
  });
}

async function disableMod(services, session, { id }) {
  // Only the session that submitted the ACTIVE revision: a pending request proves
  // nothing, since any authoring session may submit one under any mod's id.
  const record = services.mods.get(id);
  if (!record.revision || record.submittedBy !== session.id)
    throw fail(
      "MOD_NOT_YOURS",
      403,
      "This session can only disable a mod whose active version it submitted; ask the owner to disable it in AgentPier.",
    );
  const after = await services.mods.setEnabled(id, false);
  return { id, enabled: after.enabled, status: after.status };
}

async function authorCall(services, name, input, context) {
  const parsed = modAuthorTools[name].schema.safeParse(input ?? {});
  if (!parsed.success)
    throw fail(
      "MOD_INVALID",
      400,
      `Invalid ${name} arguments: ${parsed.error.issues
        .map((issue) => `${issue.path.join(".") || "input"} ${issue.message}`)
        .join("; ")}`,
    );
  const args = parsed.data;
  const session = await callerSession(services, context, { author: true });
  switch (name) {
    case "mod_guide":
      return guideAnswer(services, args);
    case "mod_create":
      return createMod(session, args);
    case "mod_check": {
      const { ok, issues } = await checkFolder(folderOf(session, args.dir), (id) => {
        try {
          return !!services.mods.get(id);
        } catch {
          return false;
        }
      });
      return { ok, issues };
    }
    case "mod_install":
      return submit(services, session, args, { reload: false });
    case "mod_reload":
      return submit(services, session, args, { reload: true });
    case "mods_list":
      return { mods: listMods(services) };
    case "mod_logs":
      return {
        id: args.id,
        // "<time> agentpier: <text>" or "<time> mod: <text>"; the field before the
        // colon says who wrote the line, whatever its text says.
        lines: services.mods
          .logs(args.id, { tail: args.tail ?? 100 })
          .map(({ time, source, text }) => `${time ?? "-"} ${source}: ${text}`),
      };
    default:
      return disableMod(services, session, args);
  }
}

async function modCall(services, name, input, context) {
  const session = await callerSession(services, context, { author: false });
  const cli = session.tool;
  const projectId = modSessionProjectId(services, session.id);
  const item = services.mods
    .toolsFor({ cli, projectId })
    .find((entry) => entry.exposedName === name);
  const schema = item && toolSchema(services, item);
  if (!schema) throw fail("MOD_TOOL_UNKNOWN", 404, "This mod tool is not available.");
  const parsed = schema.safeParse(input ?? {});
  if (!parsed.success)
    throw fail(
      "MOD_INVALID",
      400,
      `Invalid arguments for ${name}. Check the tool input schema.`,
    );
  try {
    return await services.mods.callTool(name, parsed.data, {
      sessionId: session.id,
      cli,
      projectId,
    });
  } catch (error) {
    // A failure inside the mod: its message, under a code the session can read.
    if (typeof error?.code === "string" && error.code.startsWith("MOD_")) throw error;
    throw fail("MOD_TOOL_FAILED", 502, error?.message || "The mod tool failed.");
  }
}

// Every refusal carries a status, so the session sees its code and message.
function toolError(error) {
  if (Array.isArray(error?.issues) && error.code === "MOD_MANIFEST_INVALID")
    error.message = `Invalid mod manifest: ${error.issues.join("; ")}`;
  if (typeof error?.code !== "string" || !error.code.startsWith("MOD_")) return error;
  if (!error.status) error.status = error.code === "MOD_TIMEOUT" ? 504 : 502;
  return error;
}

export async function callModTool(services, name, input, context) {
  try {
    return Object.hasOwn(modAuthorTools, name)
      ? await authorCall(services, name, input, context)
      : await modCall(services, name, input, context);
  } catch (error) {
    throw toolError(error);
  }
}
