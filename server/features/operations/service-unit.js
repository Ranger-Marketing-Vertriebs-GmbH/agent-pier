import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { createHash, randomUUID } from "node:crypto";
import { scriptMessages } from "../../lib/i18n/scripts.js";
import { proxyEnvironment, proxyVariables } from "../../lib/proxy-environment.js";
export const label = "dev.agentpier.server";
export const xml = (v) =>
  String(v).replace(
    /[<>&"']/g,
    (c) =>
      ({
        "<": "&lt;",
        ">": "&gt;",
        "&": "&amp;",
        '"': "&quot;",
        "'": "&apos;",
      })[c],
  );
export function renderLaunchAgent({
  projectDir,
  node,
  dataDir,
  envPath,
  launcher,
  installRoot,
  channel,
  proxy = {},
}) {
  return `<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0"><dict>
<key>Label</key><string>${label}</string>
<key>ProgramArguments</key><array>${launcher ? `<string>${xml(launcher)}</string>` : `<string>${xml(node)}</string><string>${xml(path.join(projectDir, "server/index.js"))}</string>`}</array>
<key>WorkingDirectory</key><string>${xml(projectDir)}</string>
<key>EnvironmentVariables</key><dict><key>PATH</key><string>${xml(envPath)}</string><key>AGENTPIER_DATA_DIR</key><string>${xml(dataDir)}</string>${installRoot ? `<key>AGENTPIER_INSTALL_ROOT</key><string>${xml(installRoot)}</string>` : ""}${channel ? `<key>AGENTPIER_RELEASE_CHANNEL</key><string>${xml(channel)}</string>` : ""}${Object.entries(
    proxy,
  )
    .map(([key, value]) => `<key>${xml(key)}</key><string>${xml(value)}</string>`)
    .join("")}</dict>
<key>RunAtLoad</key><true/><key>KeepAlive</key><true/><key>ThrottleInterval</key><integer>5</integer>
<key>StandardOutPath</key><string>${xml(path.join(dataDir, "server.log"))}</string>
<key>StandardErrorPath</key><string>${xml(path.join(dataDir, "server-error.log"))}</string>
<key>Umask</key><integer>63</integer>
</dict></plist>\n`;
}
export const unitName = `${label}.service`;

// The cgroup of the installed systemd user unit, below the user's manager
// (cgroup v2: `0::/user.slice/user-1000.slice/user@1000.service/app.slice/<unit>`;
// older systemd leaves out `app.slice`). A system unit of that name does not count.
const userUnitCgroup = new RegExp(
  `/user@\\d+\\.service/(?:[^/]+/)*${unitName.replaceAll(".", "\\.")}$`,
);

/**
 * Whether this process runs as the installed login service: launchd names the job in
 * `XPC_SERVICE_NAME` (macOS), systemd puts it into the user unit's cgroup (Linux).
 * False when started by hand, from a terminal or anywhere else.
 */
export function runsAsInstalledService({
  platform = process.platform,
  env = process.env,
  readFile = (file) => fs.readFileSync(file, "utf8"),
} = {}) {
  if (platform === "darwin") return env.XPC_SERVICE_NAME === label;
  if (platform !== "linux") return false;
  try {
    return String(readFile("/proc/self/cgroup"))
      .split("\n")
      .some((line) => userUnitCgroup.test(line));
  } catch {
    return false;
  }
}
export const marker = (project) =>
  `# AgentPier project ${createHash("sha256").update(path.resolve(project)).digest("hex")}`;
export function unitValue(value) {
  if (typeof value !== "string" || !value || /[\x00-\x1f\x7f]/.test(value))
    throw new Error(scriptMessages.invalidSystemdValue);
  return value.replaceAll("%", "%%");
}
export const unitQuote = (value) =>
  `"${unitValue(value).replaceAll("\\", "\\\\").replaceAll('"', '\\"')}"`;
export function renderSystemdUnit({
  projectDir,
  node,
  dataDir,
  envPath,
  launcher,
  installRoot,
  channel,
  proxy = {},
}) {
  for (const value of [projectDir, node, dataDir])
    if (typeof value !== "string" || !path.isAbsolute(value))
      throw new Error(scriptMessages.invalidServicePath);
  // WorkingDirectory takes a raw path, not a quoted argument. Appending /. protects
  // a trailing space or backslash from the unit file's whitespace/continuation syntax.
  // ExecStart's ':' prefix disables $ expansion; %% escapes specifiers in every field.
  return `${marker(projectDir)}
[Unit]
Description=AgentPier web service

[Service]
Type=exec
WorkingDirectory=${unitValue(projectDir)}/.
ExecStart=:${launcher ? unitQuote(launcher) : `${unitQuote(node)} ${unitQuote(path.join(projectDir, "server/index.js"))}`}
Environment=${unitQuote(`PATH=${envPath}`)}
Environment=${unitQuote(`AGENTPIER_DATA_DIR=${dataDir}`)}
${installRoot ? `Environment=${unitQuote(`AGENTPIER_INSTALL_ROOT=${installRoot}`)}\n` : ""}${channel ? `Environment=${unitQuote(`AGENTPIER_RELEASE_CHANNEL=${channel}`)}\n` : ""}${Object.entries(
    proxy,
  )
    .map(([key, value]) => `Environment=${unitQuote(`${key}=${value}`)}\n`)
    .join("")}\
Restart=always
RestartSec=5
TimeoutStopSec=10
# tmux sessions intentionally outlive the web process.
KillMode=process
UMask=0077
StandardOutput=journal
StandardError=journal

[Install]
WantedBy=default.target
`;
}
export function checkFile(file, expected) {
  let info;
  try {
    info = fs.lstatSync(file);
  } catch (error) {
    if (error.code === "ENOENT") return;
    throw error;
  }
  if (info.isSymbolicLink() || !info.isFile())
    throw new Error(scriptMessages.serviceFileMustBeRegular);
  if (info.size > 1024 * 1024 || !fs.readFileSync(file, "utf8").includes(expected))
    throw new Error(scriptMessages.serviceNameConflict);
}
export function writeUnit(file, text) {
  const temporary = `${file}.${randomUUID()}.tmp`;
  try {
    fs.writeFileSync(temporary, text, { mode: 0o600, flag: "wx" });
    fs.renameSync(temporary, file);
  } finally {
    fs.rmSync(temporary, { force: true });
  }
}

const systemDirectories = ["/usr/local/bin", "/usr/bin", "/bin", "/usr/sbin", "/sbin"];
const homebrewDirectories = ["/opt/homebrew/bin", "/opt/homebrew/sbin"];

/** Whether `directory` is (inside) a temporary directory, which may vanish. */
export function temporaryPath(directory, env) {
  const roots = new Set(["/tmp", "/private/tmp", "/var/tmp", "/var/folders"]);
  for (const root of [os.tmpdir(), env.TMPDIR]) if (root) roots.add(path.resolve(root));
  for (const root of [...roots])
    try {
      roots.add(fs.realpathSync(root));
    } catch {
      // A temporary root that does not exist holds nothing.
    }
  let real = directory;
  try {
    real = fs.realpathSync(directory);
  } catch {
    // Missing directories are dropped anyway.
  }
  return [directory, real].some((candidate) =>
    [...roots].some(
      (root) => candidate === root || candidate.startsWith(`${root.replace(/\/$/, "")}/`),
    ),
  );
}

/**
 * The service's PATH, built from directories that outlive the installer: the existing
 * entries of `env.PATH` that are neither temporary nor inside a versioned release, the
 * bundled Node of a release installation (`nodeDirectory`), ~/.local/bin, Homebrew on
 * macOS only, and the system directories.
 */
export function servicePath({
  env = process.env,
  platform = process.platform,
  home = os.homedir(),
  nodeDirectory,
  installRoot,
}) {
  const releases = installRoot ? path.join(path.resolve(installRoot), "releases") : null;
  const result = [];
  const add = (directory) => {
    if (!result.includes(directory)) result.push(directory);
  };
  for (const entry of (env.PATH || "").split(path.delimiter)) {
    if (!entry || !path.isAbsolute(entry) || /[\x00-\x1f\x7f]/.test(entry)) continue;
    const directory = path.resolve(entry);
    if (platform !== "darwin" && directory.startsWith("/opt/homebrew")) continue;
    if (releases && (directory === releases || directory.startsWith(`${releases}/`)))
      continue;
    if (temporaryPath(directory, env)) continue;
    if (!fs.existsSync(directory)) continue;
    add(directory);
  }
  if (nodeDirectory) add(nodeDirectory);
  add(path.join(home, ".local", "bin"));
  if (platform === "darwin") homebrewDirectories.forEach(add);
  systemDirectories.forEach(add);
  return result.join(path.delimiter);
}

/** Where the service definition of `platform` lives. */
export function serviceFile({ platform = process.platform, home = os.homedir(), env }) {
  if (platform === "darwin")
    return path.join(home, "Library/LaunchAgents", `${label}.plist`);
  const configHome = env.XDG_CONFIG_HOME || path.join(home, ".config");
  if (!path.isAbsolute(configHome))
    throw new Error(scriptMessages.absoluteXdgConfigRequired);
  return path.join(configHome, "systemd/user", unitName);
}

const unxml = (value) =>
  value.replace(
    /&(lt|gt|amp|quot|apos);/g,
    (_, name) => ({ lt: "<", gt: ">", amp: "&", quot: '"', apos: "'" })[name],
  );

/** The environment variables a service definition AgentPier rendered sets. */
export function renderedVariables(text, platform) {
  const variables = {};
  if (platform === "darwin") {
    const block = text.match(
      /<key>EnvironmentVariables<\/key><dict>([\s\S]*?)<\/dict>/,
    )?.[1];
    for (const [, key, value] of (block || "").matchAll(
      /<key>([^<]*)<\/key><string>([^<]*)<\/string>/g,
    ))
      variables[unxml(key)] = unxml(value);
    return variables;
  }
  for (const line of text.split("\n")) {
    if (!line.startsWith('Environment="')) continue;
    try {
      const assignment = JSON.parse(line.slice("Environment=".length)).replaceAll(
        "%%",
        "%",
      );
      const index = assignment.indexOf("=");
      if (index > 0) variables[assignment.slice(0, index)] = assignment.slice(index + 1);
    } catch {
      // Lines AgentPier did not render set nothing it reads back.
    }
  }
  return variables;
}

// Persisted proxy settings, as scripts/setup-service.mjs reads them back.
const proxyKeys = [...proxyVariables, "NODE_USE_ENV_PROXY"];

/** The variables an existing service definition sets; none when it is unreadable. */
function existingVariables(file, platform) {
  try {
    const info = fs.lstatSync(file);
    if (!info.isFile() || info.size > 1024 * 1024) return {};
    return renderedVariables(fs.readFileSync(file, "utf8"), platform);
  } catch {
    return {};
  }
}

/**
 * The service definition this installation wants: `file`, the `owner` text an
 * existing file must contain to be ours, and `text()`. A release installation
 * (`env.AGENTPIER_INSTALL_ROOT`) starts `bin/agentpier` and keeps the channel and
 * proxy settings of an existing definition when `env` has none, as when
 * `agentpier service install` runs from a shell. `dataDir` may be a function.
 */
export function serviceDefinition({
  platform = process.platform,
  home = os.homedir(),
  env = process.env,
  projectDir,
  node,
  dataDir,
}) {
  const installRoot = env.AGENTPIER_INSTALL_ROOT;
  const launcher = installRoot
    ? path.join(path.resolve(installRoot), "bin/agentpier")
    : undefined;
  let channel = env.AGENTPIER_RELEASE_CHANNEL;
  // Proxy settings present at install time are the only other variables persisted.
  let proxy = proxyEnvironment(env);
  const file = serviceFile({ platform, home, env });
  if (installRoot) {
    if (!path.isAbsolute(installRoot) || !env.AGENTPIER_DATA_DIR)
      throw new Error(
        "Versioned services require absolute install and data directory configuration.",
      );
    const existing = existingVariables(file, platform);
    channel ||= existing.AGENTPIER_RELEASE_CHANNEL;
    if (!Object.keys(proxy).length)
      proxy = Object.fromEntries(
        Object.entries(existing).filter(([key]) => proxyKeys.includes(key)),
      );
    projectDir = path.join(installRoot, "current");
    node = path.join(projectDir, "bin/node");
  }
  const owner =
    platform === "linux"
      ? marker(projectDir)
      : xml(launcher || path.join(projectDir, "server/index.js"));
  const text = () => {
    const input = {
      projectDir,
      node,
      dataDir: typeof dataDir === "function" ? dataDir() : dataDir,
      envPath: servicePath({
        env,
        platform,
        home,
        nodeDirectory: installRoot ? path.dirname(node) : undefined,
        installRoot,
      }),
      launcher,
      installRoot,
      channel,
      proxy,
    };
    return platform === "linux" ? renderSystemdUnit(input) : renderLaunchAgent(input);
  };
  return { file, owner, text, projectDir };
}

/**
 * Rewrites an existing service definition that differs from `definition` (after an
 * update, or to drop a stale PATH); the running service keeps going and uses it from
 * its next start. Resolves whether the file changed.
 */
export function refreshServiceDefinition(
  definition,
  { platform = process.platform, run } = {},
) {
  if (!fs.existsSync(definition.file)) return false;
  checkFile(definition.file, definition.owner);
  const text = definition.text();
  if (fs.readFileSync(definition.file, "utf8") === text) return false;
  writeUnit(definition.file, text);
  if (platform === "linux")
    try {
      run("systemctl", ["--user", "daemon-reload"], {
        encoding: "utf8",
        stdio: ["ignore", "pipe", "pipe"],
      });
    } catch {
      // systemd reads the file at its next reload or boot.
    }
  return true;
}
