#!/usr/bin/env node
// Writes dist/mod-names.json: the names a mod's web part may use, for mod_guide's topics
// (server/features/mods/mod-guide-topics.js). An installed AgentPier ships dist/ but
// not web/, so the server reads this file instead of the web sources:
//   tokens  the design tokens of web/lib/mods/token-names.js (api.tokens.set)
//   icons   the icon names of web/components/icon-paths.js (api.sidebar.add, api.icons.replace)
//   texts   every plain-text UI message as { key, de, en }, key `<exportName>.<path>`
//           as api.messages.override expects it
// `npm run build` runs it after the web build.
import fs from "node:fs";
import path from "node:path";
import { pathToFileURL } from "node:url";

const root = path.resolve(import.meta.dirname, "..");
const web = (relative) => pathToFileURL(path.join(root, "web", relative)).href;

// The key shape api.messages.override accepts (web/lib/mods/messages.js).
const OVERRIDABLE = /^[A-Za-z_$][\w$]*(?:\.[\w$-]+)+$/;

/**
 * The texts of the named copies: plain strings in both languages whose key
 * api.messages.override accepts, sorted by key.
 */
export function plainTexts(catalogs) {
  const rows = [];
  const walk = (de, en, key) => {
    if (typeof de === "string" && typeof en === "string") {
      if (OVERRIDABLE.test(key)) rows.push({ key, de, en });
    } else if (de && en && typeof de === "object" && typeof en === "object")
      for (const part of Object.keys(en))
        if (Object.hasOwn(de, part)) walk(de[part], en[part], `${key}.${part}`);
  };
  for (const [name, catalog] of catalogs)
    for (const part of Object.keys(catalog.en ?? {}))
      walk(catalog.de?.[part], catalog.en[part], `${name}.${part}`);
  return rows.sort((a, b) => (a.key < b.key ? -1 : a.key > b.key ? 1 : 0));
}

/** `{ tokens, icons, texts }` read from the web sources. */
export async function modNames() {
  const { tokenNames } = await import(web("lib/mods/token-names.js"));
  const { iconPaths } = await import(web("components/icon-paths.js"));
  const { namedCatalog } = await import(web("lib/i18n/index.js"));
  const folder = path.join(root, "web/lib/i18n/messages");
  const names = new Set();
  for (const file of fs
    .readdirSync(folder)
    .filter((name) => name.endsWith(".js"))
    .sort())
    for (const name of Object.keys(await import(web(`lib/i18n/messages/${file}`))))
      names.add(name);
  const catalogs = [...names]
    .map((name) => [name, namedCatalog(name)])
    .filter(([, catalog]) => catalog);
  return {
    tokens: [...tokenNames],
    icons: Object.keys(iconPaths),
    texts: plainTexts(catalogs),
  };
}

if (import.meta.url === pathToFileURL(process.argv[1]).href) {
  const target = path.join(root, "dist", "mod-names.json");
  fs.mkdirSync(path.dirname(target), { recursive: true });
  fs.writeFileSync(target, JSON.stringify(await modNames()));
  console.log(`Wrote ${path.relative(root, target)}`);
}
