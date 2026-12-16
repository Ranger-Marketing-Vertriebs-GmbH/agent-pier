import { z } from "zod";
import { serverMessages } from "../../lib/i18n/de.js";
import { HOOK_POINTS, MAX_HOOKS } from "./hook-points.js";
import { problem } from "../../lib/storage.js";

export const MOD_API_VERSION = 1;
export const MOD_PERMISSIONS = [
  "notify",
  "sessions.read",
  "sessions.send",
  "sessions.start",
  "storage",
  "tools",
  "routes",
  "live",
];

const MAX_LIVE_TOPICS = 10;

const MAX_TOOLS = 50;
const MAX_SCHEMA_BYTES = 16 * 1024;

// "--" in an id and "__" in a tool name are refused: both become "__" in the exposed
// name, so "foo--bar" + "baz" and "foo" + "bar__baz" would clash.
const modId = z
  .string()
  .regex(/^[a-z][a-z0-9-]{1,30}$/)
  .refine((id) => !id.includes("--"), "must not contain --");

// Ids no new mod may take: "docs" is the Mods page's documentation (/mods/docs). Only a
// first submission is refused (mod-store.js intake, mod_check); a mod that already has
// the id keeps working, so stored revisions still parse.
export const RESERVED_MOD_IDS = Object.freeze(["docs"]);
export const reservedIdIssue = (id) =>
  RESERVED_MOD_IDS.includes(id) ? "id: is reserved" : null;
const toolName = z
  .string()
  .regex(/^[a-z][a-z0-9_]{0,40}$/)
  .refine((name) => !name.includes("__"), "must not contain __");
const version = z.string().regex(/^\d+\.\d+\.\d+$/);

function serverPath(value) {
  if (value.startsWith("/") || value.includes("\\") || value.includes("\0")) return false;
  if (!/\.m?js$/.test(value)) return false;
  return value.split("/").every((part) => part && part !== "." && part !== "..");
}

function webPath(value) {
  if (!/^web\/[A-Za-z0-9._/-]+\.(?:mjs|js)$/.test(value)) return false;
  return value.split("/").every((part) => part && part !== "." && part !== "..");
}

// Sessions receive a tool's input as an object schema with top-level properties;
// these keywords at the top level would reach them as an empty object schema.
const TOP_LEVEL_REFUSED = [
  "anyOf",
  "oneOf",
  "allOf",
  "patternProperties",
  "propertyNames",
];

const inputSchema = z
  .record(z.string(), z.unknown())
  .refine((schema) => schema.type === "object", "must have type object")
  .superRefine((schema, ctx) => {
    for (const keyword of TOP_LEVEL_REFUSED)
      if (Object.hasOwn(schema, keyword))
        ctx.addIssue({
          code: "custom",
          message: `${keyword} is not supported at the top level: use type object with top-level properties`,
        });
  })
  .refine(
    (schema) => Buffer.byteLength(JSON.stringify(schema)) <= MAX_SCHEMA_BYTES,
    "must be at most 16 KiB",
  );

const tool = z.strictObject({
  name: toolName,
  description: z.string().max(500),
  inputSchema,
  readOnly: z.boolean().default(false),
});

const manifestSchema = z
  .strictObject({
    id: modId,
    name: z.string().min(1).max(60),
    version,
    description: z.string().max(500).default(""),
    author: z.string().max(100).default(""),
    apiVersion: z.literal(MOD_API_VERSION),
    appliesTo: z
      .union([z.literal("all"), z.array(z.string().min(1)).min(1)])
      .default("all"),
    permissions: z.array(z.enum(MOD_PERMISSIONS)).default([]),
    server: z
      .string()
      .refine(serverPath, "must be a relative .js or .mjs path without ..")
      .nullable()
      .default(null),
    web: z
      .string()
      .refine(webPath, "must be a .mjs or .js path inside web/ without ..")
      .nullable()
      .default(null),
    live: z
      .array(z.string().regex(/^[a-z][a-zA-Z0-9]{0,30}$/))
      .max(MAX_LIVE_TOPICS)
      .default([]),
    tools: z.array(tool).max(MAX_TOOLS).default([]),
    hooks: z
      .array(
        z.strictObject({
          point: z
            .string()
            .refine(
              (name) => Object.hasOwn(HOOK_POINTS, name),
              `unknown hook point (known: ${Object.keys(HOOK_POINTS).join(", ")})`,
            ),
          version: z.number().int().positive(),
        }),
      )
      .max(MAX_HOOKS)
      .default([]),
  })
  .superRefine((manifest, ctx) => {
    for (const name of ["routes", "live"])
      if (manifest.permissions.includes(name) && !manifest.server)
        ctx.addIssue({
          code: "custom",
          path: ["permissions"],
          message: `the ${name} permission requires a server entry`,
        });
    if (manifest.live.length && !manifest.permissions.includes("live"))
      ctx.addIssue({
        code: "custom",
        path: ["permissions"],
        message: "live topics require the live permission",
      });
    manifest.live.forEach((name, index) => {
      if (manifest.live.indexOf(name) !== index)
        ctx.addIssue({
          code: "custom",
          path: ["live", index],
          message: "duplicate live topic",
        });
    });
    if (manifest.hooks.length && !manifest.server)
      ctx.addIssue({
        code: "custom",
        path: ["hooks"],
        message: "hooks need a server entry",
      });
    manifest.hooks.forEach((item, index) => {
      if (manifest.hooks.findIndex((other) => other.point === item.point) !== index)
        ctx.addIssue({
          code: "custom",
          path: ["hooks", index, "point"],
          message: "duplicate hook point",
        });
    });
    if (!manifest.tools.length) return;
    if (!manifest.permissions.includes("tools"))
      ctx.addIssue({
        code: "custom",
        path: ["permissions"],
        message: "tools require the tools permission",
      });
    if (!manifest.server)
      ctx.addIssue({
        code: "custom",
        path: ["server"],
        message: "tools require a server entry",
      });
    const seen = new Set();
    manifest.tools.forEach((item, index) => {
      if (seen.has(item.name))
        ctx.addIssue({
          code: "custom",
          path: ["tools", index, "name"],
          message: "duplicate tool name",
        });
      seen.add(item.name);
    });
  });

export function parseManifest(raw) {
  const result = manifestSchema.safeParse(raw);
  if (result.success) return result.data;
  const issues = result.error.issues.map((issue) => {
    const path = issue.path.join(".");
    return path ? `${path}: ${issue.message}` : issue.message;
  });
  throw Object.assign(problem(serverMessages.mods.manifestInvalid(issues[0]), 400), {
    code: "MOD_MANIFEST_INVALID",
    issues,
  });
}

export function manifestWidening(previous, next) {
  if (!previous) return ["new"];
  const permissions = new Set(previous.permissions);
  const tools = new Set(previous.tools.map((item) => item.name));
  const hooks = new Set((previous.hooks ?? []).map((item) => item.point));
  return [
    ...next.permissions
      .filter((name) => !permissions.has(name))
      .map((n) => `permission:${n}`),
    ...next.tools
      .filter((item) => !tools.has(item.name))
      .map((item) => `tool:${item.name}`),
    ...(next.hooks ?? [])
      .filter((item) => !hooks.has(item.point))
      .map((item) => `hook:${item.point}`),
    ...(next.web && !previous.web ? ["web:new"] : []),
  ];
}

// The folder of a mod that the host may serve to the browser, or null without a web part.
export function webRootOf(manifest) {
  return manifest.web ? "web" : null;
}

export function exposedToolName(modId, tool) {
  return `mod__${modId.replaceAll("-", "_")}__${tool}`;
}
