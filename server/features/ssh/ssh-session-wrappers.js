// The `ssh`, `scp` and `sftp` wrappers of a session's folder (ssh-session-config.js
// writes them): each adds `-F <config>` only when the destination or a jump host names
// a session alias, and finds the real OpenSSH binary on PATH outside the session
// wrappers.
import path from "node:path";
import { shellQuote } from "../../lib/launch-serialization.js";
import {
  aliasPattern,
  executableOutside,
  realPathOrNull,
  withinRoots,
} from "./ssh-agent-shared.js";

export const binaryNames = ["ssh", "scp", "sftp"];

// Digit-only names read as ports or option values, and `localhost` is the loopback.
export const reservedAlias = (alias) => /^\d+$/.test(alias) || alias === "localhost";
export const validAlias = (alias) =>
  typeof alias === "string" && aliasPattern.test(alias) && !reservedAlias(alias);

export const uriPatterns = (scheme, alias) => [
  `${scheme}://${alias}`,
  `${scheme}://${alias}[:/]*`,
  `${scheme}://*@${alias}`,
  `${scheme}://*@${alias}[:/]*`,
];
export const hostPortPatterns = (alias) => [
  alias,
  `${alias}:*`,
  `*@${alias}`,
  `*@${alias}:*`,
];

// Per tool: the option letters that take a value (OpenSSH getopt strings), which
// operands are destinations, and the shapes a destination naming an alias can take.
export const wrapperRules = {
  ssh: {
    values: "BbcDEeFIiJLlmOoPpQRSWw",
    // The first operand is the destination; options may follow it, and the next
    // operand starts the remote command.
    operand: ['if [ "$seen" = 1 ]; then break; fi', "seen=1", "is_target"],
    targets: (alias) => [alias, `*@${alias}`, ...uriPatterns("ssh", alias)],
  },
  scp: {
    values: "cDFiJloPSX",
    // Options end at the first operand; every operand may be a remote path.
    operand: ["stop=1", "is_target"],
    targets: (alias) => [`${alias}:*`, `*@${alias}:*`, ...uriPatterns("scp", alias)],
  },
  sftp: {
    values: "BbcDFiJloPRSsX",
    operand: ["is_target", "break"],
    targets: (alias) => [...hostPortPatterns(alias), ...uriPatterns("sftp", alias)],
  },
};
export const jumpPatterns = (alias) => [
  ...hostPortPatterns(alias),
  ...uriPatterns("ssh", alias),
];

// is_target: whether one operand is a destination that names a session alias.
export const targetFunction = (patterns) => [
  "is_target() {",
  '  case "$1" in',
  `    ${patterns.join("|")}) return 0 ;;`,
  "  esac",
  "  return 1",
  "}",
];

/**
 * A POSIX sh wrapper around one OpenSSH binary (`tool` is ssh, scp or sftp). It parses
 * the options like OpenSSH and adds `-F <config>` only when the destination or a `-J`
 * or `-o ProxyJump` jump host names a session alias and the caller did not pass its
 * own `-F`; otherwise it runs the binary with the arguments unchanged.
 */
export function renderWrapper({ tool, realPath, configPath: config, aliases }) {
  const rules = wrapperRules[tool];
  if (!rules) throw new Error("Unknown OpenSSH tool");
  if (!aliases.every(validAlias)) throw new Error("Invalid session SSH alias");
  const head = [
    "#!/bin/sh",
    `real=${shellQuote(realPath)}`,
    `config=${shellQuote(config)}`,
  ];
  if (!aliases.length) return [...head, 'exec "$real" "$@"', ""].join("\n");
  const operand = rules.operand.map((step) =>
    step === "is_target" ? 'if is_target "$a"; then hit=1; fi' : step,
  );
  return [
    ...head,
    ...targetFunction(aliases.flatMap(rules.targets)),
    "is_jump() {",
    "  j=$1",
    "  while :; do",
    '    case "${j%%,*}" in',
    `      ${aliases.flatMap(jumpPatterns).join("|")}) return 0 ;;`,
    "    esac",
    '    case "$j" in',
    "      *,*) j=${j#*,} ;;",
    "      *) return 1 ;;",
    "    esac",
    "  done",
    "}",
    // `-o ProxyJump=<jump>` (also `ProxyJump <jump>`): OpenSSH reads the keyword in
    // any case, then whitespace or one "=" with optional whitespace around it.
    "proxy_jump() {",
    "  v=$1",
    "  trim",
    "  k=${v%%[=[:blank:]]*}",
    '  case "$k" in',
    "    [Pp][Rr][Oo][Xx][Yy][Jj][Uu][Mm][Pp]) ;;",
    "    *) return 1 ;;",
    "  esac",
    '  v=${v#"$k"}',
    "  trim",
    '  case "$v" in',
    "    =*) v=${v#=}; trim ;;",
    "  esac",
    '  is_jump "$v"',
    "}",
    "trim() {",
    "  while :; do",
    '    case "$v" in',
    "      [[:blank:]]*) v=${v#?} ;;",
    "      *) return 0 ;;",
    "    esac",
    "  done",
    "}",
    "option_value() {",
    '  if [ "$1" = J ] && is_jump "$2"; then hit=1; fi',
    '  if [ "$1" = o ] && proxy_jump "$2"; then hit=1; fi',
    '  if [ "$1" = F ]; then own=1; fi',
    "}",
    "hit=0 own=0 seen=0 stop=0 want=",
    'for a in "$@"; do',
    '  if [ -n "$want" ]; then',
    '    option_value "$want" "$a"',
    "    want=",
    "    continue",
    "  fi",
    '  if [ "$stop" = 0 ] && [ "$a" = -- ]; then',
    "    stop=1",
    "    continue",
    "  fi",
    '  case "$stop$a" in',
    "    0-?*)",
    "      o=${a#-}",
    '      while [ -n "$o" ]; do',
    '        c=${o%"${o#?}"}',
    "        o=${o#?}",
    '        case "$c" in',
    `          [${rules.values}])`,
    '            if [ -n "$o" ]; then option_value "$c" "$o"; else want=$c; fi',
    "            break",
    "            ;;",
    "        esac",
    "      done",
    "      continue",
    "      ;;",
    "  esac",
    ...operand.map((line) => `  ${line}`),
    "done",
    'if [ "$hit" = 1 ] && [ "$own" = 0 ]; then exec "$real" -F "$config" "$@"; fi',
    'exec "$real" "$@"',
    "",
  ].join("\n");
}

/**
 * The executable `ssh`, `scp` and `sftp` on `pathEnv`. Relative entries are ignored,
 * and so is every candidate whose real path lies in or under a `skip` root (pass
 * `<dataDir>/ssh-agents` to skip all session wrappers, also through symlinks).
 * `scp` and `sftp` come from the folder of the chosen `ssh` when it has them.
 * Returns the binaries it finds, or null when there is no `ssh`.
 */
export function resolveOpenSshBinaries(pathEnv, skip = []) {
  const roots = skip.map(realPathOrNull).filter(Boolean);
  const usable = (file) => executableOutside(file, roots);
  const dirs = String(pathEnv ?? "")
    .split(path.delimiter)
    .filter(
      (dir) => path.isAbsolute(dir) && !withinRoots(realPathOrNull(dir) ?? dir, roots),
    );
  const sshDir = dirs.find((dir) => usable(path.join(dir, "ssh")));
  if (!sshDir) return null;
  const found = {};
  for (const name of binaryNames) {
    const dir = [sshDir, ...dirs].find((entry) => usable(path.join(entry, name)));
    if (dir) found[name] = path.join(dir, name);
  }
  return found;
}
