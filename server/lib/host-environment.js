import path from "node:path";

/** `env` with the usual tool directories appended to PATH; Homebrew only on macOS. */
export function hostEnvironment(env = process.env, platform = process.platform) {
  return {
    ...env,
    PATH: [
      ...new Set([
        ...(env.PATH || "").split(path.delimiter).filter(Boolean),
        ...(platform === "darwin" ? ["/opt/homebrew/bin"] : []),
        "/usr/local/bin",
        "/usr/bin",
        "/bin",
        "/usr/sbin",
        "/sbin",
      ]),
    ].join(path.delimiter),
  };
}
