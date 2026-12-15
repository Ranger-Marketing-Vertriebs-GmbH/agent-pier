// mod_check for a mod's web part (mod.json `web`): looks at the files under the draft's
// `web/` folder without running any of them. Every .js/.mjs file must parse as an ES
// module (`node --check`, which also refuses JSX), import only relative paths that stay
// inside `web/`, and the entry must export `activate`. Files the host would not serve
// are reported. Issue texts start with "web: " and name the file.
import fs from "node:fs";
import path from "node:path";
import { execFile } from "node:child_process";

const CHECK_TIMEOUT_MS = 10_000;
const MAX_FILES = 200;
const MAX_BYTES = 5 * 1024 * 1024;
// The extensions mod-web-files.js serves.
export const SERVED_EXTENSIONS = [
  ".mjs",
  ".js",
  ".css",
  ".json",
  ".svg",
  ".png",
  ".jpg",
  ".webp",
  ".woff2",
];
const SCRIPT = /\.m?js$/i;

// Before these a "/" starts a regular expression, not a division.
const REGEX_AFTER_WORD = new Set([
  "return",
  "typeof",
  "case",
  "do",
  "else",
  "in",
  "of",
  "new",
  "delete",
  "void",
  "throw",
  "instanceof",
  "yield",
  "await",
]);

/**
 * The code of `source` with comments, regular expressions and the text of template
 * literals blanked, and every quoted string replaced by `\u0001<n>\u0001`, its value in
 * `strings[n]`. Code inside `${…}` of a template stays. Positions are not kept.
 */
export function maskSource(source) {
  const strings = [];
  let out = "";
  let last = ""; // the last significant code character or word
  const stack = []; // "{" or "${" for each open brace
  let i = 0;
  const n = source.length;
  const template = () => {
    // From after a backtick (or a closing "}" of "${"): to the next "`" or "${".
    while (i < n) {
      const c = source[i];
      if (c === "\\") i += 2;
      else if (c === "`") {
        i += 1;
        out += "`` ";
        last = "`";
        return;
      } else if (c === "$" && source[i + 1] === "{") {
        i += 2;
        stack.push("${");
        out += "`${";
        last = "{";
        return;
      } else i += 1;
    }
  };
  while (i < n) {
    const c = source[i];
    const next = source[i + 1];
    if (c === "/" && next === "/") {
      while (i < n && source[i] !== "\n") i += 1;
      out += " ";
    } else if (c === "/" && next === "*") {
      const end = source.indexOf("*/", i + 2);
      i = end < 0 ? n : end + 2;
      out += " ";
    } else if (c === "'" || c === '"') {
      let value = "";
      i += 1;
      while (i < n && source[i] !== c && source[i] !== "\n") {
        if (source[i] === "\\") {
          value += source[i + 1] ?? "";
          i += 2;
        } else value += source[i++];
      }
      i += 1;
      out += `\u0001${strings.push(value) - 1}\u0001`;
      last = "string";
    } else if (c === "`") {
      i += 1;
      template();
    } else if (
      c === "/" &&
      (last === "" || /[(,=:[!&|?{};+\-*%<>~^]/.test(last) || REGEX_AFTER_WORD.has(last))
    ) {
      // A regular expression: to the closing "/" outside a character class.
      let inClass = false;
      i += 1;
      while (i < n && source[i] !== "\n") {
        const d = source[i];
        if (d === "\\") i += 2;
        else {
          i += 1;
          if (d === "[") inClass = true;
          else if (d === "]") inClass = false;
          else if (d === "/" && !inClass) break;
        }
      }
      while (i < n && /[a-z]/i.test(source[i])) i += 1;
      out += " /regex/ ";
      last = "regex";
    } else if (c === "{") {
      stack.push("{");
      out += c;
      last = c;
      i += 1;
    } else if (c === "}") {
      i += 1;
      if (stack.pop() === "${") template();
      else {
        out += c;
        last = c;
      }
    } else if (/[\w$]/.test(c)) {
      let word = "";
      while (i < n && /[\w$]/.test(source[i])) word += source[i++];
      out += word;
      last = word;
    } else {
      out += c;
      if (!/\s/.test(c)) last = c;
      i += 1;
    }
  }
  return { code: out, strings };
}

const LITERAL = "\\u0001(\\d+)\\u0001";
const NOT_MEMBER = "(?<![\\w$.])";
const STATIC = new RegExp(
  `${NOT_MEMBER}(?:import|export)\\b[^;()]*?\\bfrom\\s*${LITERAL}`,
  "g",
);
const SIDE_EFFECT = new RegExp(`${NOT_MEMBER}import\\s*${LITERAL}`, "g");
const DYNAMIC = new RegExp(`${NOT_MEMBER}import\\s*\\(\\s*([^),]*?)\\s*[,)]`, "g");
const ONLY_LITERAL = new RegExp(`^${LITERAL}$`);

/** The import specifiers of a module: `{ specifiers, computed }` (dynamic, not a literal). */
export function importsOf(source) {
  const { code, strings } = maskSource(source);
  const specifiers = new Set();
  let computed = 0;
  for (const match of code.matchAll(STATIC)) specifiers.add(strings[match[1]]);
  for (const match of code.matchAll(SIDE_EFFECT)) specifiers.add(strings[match[1]]);
  for (const match of code.matchAll(DYNAMIC)) {
    const literal = match[1].match(ONLY_LITERAL);
    if (literal) specifiers.add(strings[literal[1]]);
    else computed += 1;
  }
  return { specifiers: [...specifiers], computed };
}

// A function value after "=": function, async function, (…) => or name =>.
const FUNCTION_VALUE =
  "=\\s*(?:async\\s+)?(?:function\\b|\\([^()]*\\)\\s*=>|[\\w$]+\\s*=>)";

// Whether `name` is declared in `code` as a function (declaration or const/let/var).
function functionBinding(code, name) {
  const word = name.replace(/\$/g, "\\$");
  return (
    new RegExp(`${NOT_MEMBER}function\\s*\\*?\\s*${word}(?![\\w$])`).test(code) ||
    new RegExp(`${NOT_MEMBER}(?:const|let|var)\\s+${word}\\s*${FUNCTION_VALUE}`).test(
      code,
    )
  );
}

/**
 * Whether a module exports a function named `activate`: `export (async) function
 * activate`, `export const activate = (…) => …` / `= function …`, or
 * `export { name as activate }` of a function declared in the same file.
 */
export function exportsActivate(source) {
  const { code } = maskSource(source);
  if (
    new RegExp(
      `${NOT_MEMBER}export\\s+(?:async\\s+)?function\\s*\\*?\\s*activate\\b`,
    ).test(code) ||
    new RegExp(
      `${NOT_MEMBER}export\\s+(?:const|let|var)\\s+activate\\s*${FUNCTION_VALUE}`,
    ).test(code)
  )
    return true;
  for (const match of code.matchAll(
    new RegExp(`${NOT_MEMBER}export\\s*\\{([^}]*)\\}(?!\\s*from)`, "g"),
  ))
    for (const part of match[1].split(",")) {
      const words = part.trim().split(/\s+/);
      if (words[words.length - 1] === "activate" && functionBinding(code, words[0]))
        return true;
    }
  return false;
}

function moduleSyntax(source) {
  return new Promise((resolve) => {
    const child = execFile(
      process.execPath,
      ["--input-type=module", "--check"],
      { timeout: CHECK_TIMEOUT_MS, shell: false, maxBuffer: 256 * 1024 },
      (error, _stdout, stderr) => {
        if (!error) return resolve(null);
        if (error.killed) return resolve("the syntax check timed out");
        // "[stdin]:<line>", the code line, the caret and the error; no stack.
        const lines = String(stderr || error.message)
          .split("\n")
          .filter((line) => line.trim() && !/^\s+at |^Node\.js v/.test(line));
        const text = lines.join("\n").replaceAll("[stdin]:", "line ").slice(0, 2000);
        resolve(
          /Unexpected token '[<>]'/.test(text)
            ? `JSX is not supported, build elements with api.h: ${text}`
            : text,
        );
      },
    );
    child.stdin.end(source);
  });
}

// The files under `root`, relative with "/"; symbolic links reported, the limits kept.
function webFiles(root, issues) {
  const files = [];
  let bytes = 0;
  const walk = (dir) => {
    for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
      const full = path.join(dir, entry.name);
      const relative = path.relative(root, full).split(path.sep).join("/");
      if (entry.isSymbolicLink()) issues.push(`web: web/${relative} is a symbolic link`);
      else if (entry.isDirectory()) walk(full);
      else if (entry.isFile()) {
        files.push(relative);
        bytes += fs.statSync(full).size;
        if (files.length > MAX_FILES || bytes > MAX_BYTES)
          throw Object.assign(new Error("too large"), { limit: true });
      }
    }
  };
  try {
    walk(root);
  } catch (error) {
    if (!error.limit) throw error;
    issues.push(`web: the web folder has more than ${MAX_FILES} files or 5 MiB`);
    return null;
  }
  return files;
}

// Why `specifier`, imported by web/<from>, does not work, or null.
function importProblem(files, from, specifier) {
  if (!/^\.\.?\//.test(specifier))
    return specifier.startsWith("/") || /^[a-z][a-z0-9+.-]*:/i.test(specifier)
      ? "only relative imports inside web/ work"
      : "packages cannot be imported: use api.React and api.h, or a relative path inside web/";
  const target = path.posix.normalize(
    path.posix.join(path.posix.dirname(from), specifier.replace(/[?#].*$/, "")),
  );
  if (target.startsWith("../") || target === "..") return "it leaves the web/ folder";
  if (!files.includes(target)) return `web/${target} does not exist`;
  if (!SCRIPT.test(target))
    return 'only .mjs and .js files can be imported; reach other files with new URL("./file", import.meta.url)';
  return null;
}

/** The issues of the web part of `manifest` in the draft `folder` ([] when it has none). */
export async function checkWebPart(folder, manifest) {
  if (!manifest.web) return [];
  const issues = [];
  const root = path.join(folder, "web");
  let real;
  try {
    if (fs.lstatSync(root).isSymbolicLink()) return ["web: web is a symbolic link"];
    real = fs.realpathSync(root);
  } catch {
    return [`web: ${manifest.web} does not exist`];
  }
  if (!fs.statSync(real).isDirectory()) return [`web: web/ is not a folder`];
  const files = webFiles(root, issues);
  if (!files) return issues;
  const entry = manifest.web.slice("web/".length);
  if (!files.includes(entry)) issues.push(`web: ${manifest.web} does not exist`);
  for (const file of files) {
    if (!SERVED_EXTENSIONS.includes(path.posix.extname(file).toLowerCase())) {
      issues.push(
        `web: web/${file} will not be served (only ${SERVED_EXTENSIONS.join(", ")})`,
      );
      continue;
    }
    if (!SCRIPT.test(file)) continue;
    const source = fs.readFileSync(path.join(root, ...file.split("/")), "utf8");
    const problem = await moduleSyntax(source);
    if (problem) {
      issues.push(`web: web/${file}: ${problem}`);
      continue;
    }
    const { specifiers, computed } = importsOf(source);
    for (const specifier of specifiers) {
      const why = importProblem(files, file, specifier);
      if (why) issues.push(`web: web/${file} imports "${specifier}": ${why}`);
    }
    if (computed)
      issues.push(
        `web: web/${file} has an import() whose path is not a string literal; write import("./file.mjs")`,
      );
    if (file === entry && !exportsActivate(source))
      issues.push(`web: ${manifest.web} does not export a function named activate`);
  }
  return issues;
}
