// The `api` object a mod's web entry receives in `activate(api)`. Every registering
// call checks its arguments and throws a TypeError naming the call and the field; the
// items go into `registry` (shapes in registry.js) under ids `mod:<modId>:<own id>`.
// No JSX and no browser globals here: the host's parts come in through the arguments.

import { checkIcon } from "./icons.js";
import { checkMessages } from "./messages.js";
import { PARTS, partVersion } from "./parts.js";
import { checkTokens } from "./tokens.js";

const OWN_ID = /^[a-z][a-z0-9-]{0,40}$/;
const SEGMENT = /^[a-z0-9-]{1,40}$/;
const TOPIC_NAME = /^[a-z][a-zA-Z0-9]{0,30}$/;
const AREAS = ["session.header", "composer.toolbar", "sidebar", "settings"];
const PART_ID = /^[a-z][a-z0-9]*(\.[a-z][a-z0-9]*)+$/;
const METHODS = ["GET", "POST", "PUT", "PATCH", "DELETE"];

const refuse = (call, field, problem) => {
  throw new TypeError(`${call}: ${field} ${problem}`);
};
const isObject = (value) =>
  Boolean(value) && typeof value === "object" && !Array.isArray(value);

/** A page path: "" or up to three segments of [a-z0-9-]{1,40}. */
export function isPagePath(path) {
  if (path === "") return true;
  if (typeof path !== "string") return false;
  const segments = path.split("/");
  return segments.length <= 3 && segments.every((segment) => SEGMENT.test(segment));
}

function pagePath(call, path) {
  if (!isPagePath(path))
    refuse(call, "path", 'must be "" or up to three segments of [a-z0-9-]{1,40}');
  return path;
}

function ownId(call, id) {
  if (typeof id !== "string" || !OWN_ID.test(id))
    refuse(call, "id", "must match ^[a-z][a-z0-9-]{0,40}$");
  return id;
}

function text(call, field, value, optional = false) {
  if (optional && value == null) return null;
  if (typeof value === "string" && value) return { de: value, en: value };
  if (
    isObject(value) &&
    typeof value.de === "string" &&
    value.de &&
    typeof value.en === "string" &&
    value.en
  )
    return { de: value.de, en: value.en };
  return refuse(call, field, "must be a non-empty string or { de, en }");
}

function aliases(call, value) {
  if (value == null) return { de: [], en: [] };
  const list = (entry) => {
    const items = typeof entry === "string" ? [entry] : entry;
    if (!Array.isArray(items) || !items.every((item) => typeof item === "string"))
      refuse(call, "aliases", "must be strings, a list of strings or { de, en }");
    return [...items];
  };
  if (isObject(value)) return { de: list(value.de ?? []), en: list(value.en ?? []) };
  const shared = list(value);
  return { de: shared, en: [...shared] };
}

/**
 * A mod route path below /api/mods/<id>/x/: segments without ".", "..", backslashes or
 * encoded slashes, no "#", no scheme or "//host"; an optional query after "?". One
 * leading and one trailing "/" are dropped. Returns the path to append, else throws a TypeError.
 */
export function routePath(path) {
  const call = "api.request";
  if (typeof path !== "string") refuse(call, "path", "must be a string");
  const cut = path.indexOf("?");
  const route = (cut < 0 ? path : path.slice(0, cut))
    .replace(/^\//, "")
    .replace(/\/$/, "");
  const query = cut < 0 ? "" : path.slice(cut);
  if (/[\u0000-\u0020\u007f]/.test(route))
    refuse(call, "path", "must not contain control characters or spaces");
  if (path.includes("#") || route.includes("\\"))
    refuse(call, "path", "must not contain # or backslashes");
  if (/^[a-z][a-z0-9+.-]*:/i.test(route)) refuse(call, "path", "must be relative");
  if (route === "") return query;
  for (const segment of route.split("/")) {
    let decoded;
    try {
      decoded = decodeURIComponent(segment);
    } catch {
      refuse(call, "path", "has a malformed escape");
    }
    if (!segment || decoded === "." || decoded === ".." || /[/\\]/.test(decoded))
      refuse(call, "path", "must stay below the mod's routes");
  }
  return route + query;
}

function component(call, field, value) {
  if (typeof value !== "function") refuse(call, field, "must be a component function");
  return value;
}

function argumentObject(call, value) {
  if (!isObject(value)) refuse(call, "argument", "must be an object");
  return value;
}

function cliList(call, cli) {
  const clis = typeof cli === "string" ? [cli] : cli;
  if (
    clis !== null &&
    (!Array.isArray(clis) ||
      !clis.length ||
      !clis.every((item) => typeof item === "string"))
  )
    refuse(call, "cli", "must be a CLI id or a non-empty list of CLI ids");
  return clis && [...clis];
}

/**
 * The `api` of `mod` (`{ id, version, name }`). `navigate(route)` is the app's,
 * `request(path, method, body)` its JSON helper, `language()` the current language;
 * `ui`, `useTopic(topicId)` (useLiveTopic) and `useLanguage` are the host's hooks and
 * components.
 */
export function createModApi({
  mod,
  registry,
  React,
  navigate,
  request,
  language,
  useLanguage,
  useTopic,
  ui = {},
  isActive = () => true,
}) {
  const { id: modId } = mod;
  const modName = mod.name || modId;
  const namespaced = (id) => `mod:${modId}:${id}`;
  const pageUrl = (path = "") =>
    pagePath("api.pageUrl", path) ? `/m/${modId}/${path}` : `/m/${modId}`;
  const add = (kind, item) => registry.add(kind, modId, { ...item, modName });

  const override = (mode, id, part, options) => {
    const call = `api.parts.${mode}`;
    if (typeof id !== "string" || !PART_ID.test(id))
      refuse(call, "id", "must be a part id such as chat.composer");
    const offered = partVersion(id);
    if (offered === undefined)
      refuse(call, "id", `must be one of ${Object.keys(PARTS).join(", ")}`);
    const { version, cli = null } = argumentObject(call, options ?? {});
    if (!Number.isInteger(version) || version < 1)
      refuse(call, "version", "must be a positive integer");
    const remove = add("part", {
      part: id,
      mode,
      version,
      component: component(call, "component", part),
      cli: cliList(call, cli),
    });
    if (version !== offered)
      registry.fail(
        modId,
        `part ${id}`,
        `written for version ${version}, this AgentPier offers version ${offered}`,
      );
    return remove;
  };

  return {
    mod: Object.freeze({ id: modId, version: mod.version }),
    React,
    h: React.createElement,
    ui: Object.freeze({ ...ui }),
    routes: {
      add(options) {
        const call = "api.routes.add";
        const { path, title } = argumentObject(call, options);
        pagePath(call, path);
        return add("route", {
          id: namespaced(path),
          path,
          component: component(call, "component", options.component),
          title: text(call, "title", title, true),
        });
      },
    },
    navigate(path = "") {
      const page = pagePath("api.navigate", path);
      if (isActive()) navigate({ view: "mod-page", modId, page });
    },
    pageUrl,
    sidebar: {
      add(options) {
        const call = "api.sidebar.add";
        const { id, label, icon, path } = argumentObject(call, options);
        if (icon != null && typeof icon !== "string")
          refuse(call, "icon", "must be an icon name");
        return add("menu", {
          id: namespaced(ownId(call, id)),
          label: text(call, "label", label),
          icon: icon ?? null,
          path: pagePath(call, path),
          url: pageUrl(path),
        });
      },
    },
    search: {
      add(options) {
        const call = "api.search.add";
        const { id, label, path } = argumentObject(call, options);
        return add("search", {
          id: namespaced(ownId(call, id)),
          label: text(call, "label", label),
          aliases: aliases(call, options.aliases),
          path: pagePath(call, path),
          url: pageUrl(path),
        });
      },
    },
    commands: {
      add(options) {
        const call = "api.commands.add";
        const { id, label, run } = argumentObject(call, options);
        if (typeof run !== "function") refuse(call, "run", "must be a function");
        return add("command", {
          id: namespaced(ownId(call, id)),
          label: text(call, "label", label),
          aliases: aliases(call, options.aliases),
          run,
        });
      },
    },
    parts: {
      add(area, part, options) {
        const call = "api.parts.add";
        if (!AREAS.includes(area))
          refuse(call, "area", `must be one of ${AREAS.join(", ")}`);
        const { cli = null } = argumentObject(call, options ?? {});
        return add("area", {
          area,
          component: component(call, "component", part),
          cli: cliList(call, cli),
        });
      },
      replace: (id, part, options) => override("replace", id, part, options),
      wrap: (id, part, options) => override("wrap", id, part, options),
    },
    tokens: {
      set(values) {
        const call = "api.tokens.set";
        argumentObject(call, values);
        checkTokens(call, values);
        return add("token", { values: { ...values } });
      },
    },
    icons: {
      replace(name, pathData) {
        const call = "api.icons.replace";
        checkIcon(call, name, pathData);
        return add("icon", { name, pathData });
      },
    },
    messages: {
      override(texts) {
        const call = "api.messages.override";
        argumentObject(call, texts);
        const catalog = (lang) => {
          const value = texts[lang] ?? {};
          if (!isObject(value)) refuse(call, lang, "must be an object of texts");
          return { ...value };
        };
        const checked = { de: catalog("de"), en: catalog("en") };
        checkMessages(call, { ...texts, ...checked });
        return add("message", checked);
      },
    },
    request(path, { method = "GET", body } = {}) {
      const target = routePath(path);
      if (!METHODS.includes(method))
        refuse("api.request", "method", `must be one of ${METHODS}`);
      if (!isActive())
        return Promise.reject(new Error(`mod ${modId} is no longer active`));
      return request(`/mods/${modId}/x/${target}`, method, body);
    },
    live: {
      useTopic(name) {
        if (typeof name !== "string" || !TOPIC_NAME.test(name))
          refuse("api.live.useTopic", "name", "must match ^[a-z][a-zA-Z0-9]{0,30}$");
        return useTopic(`mod.${modId}.${name}`);
      },
    },
    language: () => language(),
    useLanguage: () => useLanguage(),
  };
}
