// A fake GitHub Enterprise Server on loopback HTTP, for tests that reach it the way the
// key vault and the GitHub broker do (a record's origin, or the broker's direct seam):
//
// - git smart HTTP through `git http-backend` for the bare repositories under `root`
//   (<root>/<owner>/<name>.git). As GitHub: `pub*` repositories are readable without a
//   token, every other read and every push needs an accepted Authorization, and an
//   Authorization that is not accepted is refused everywhere, even where none is needed.
// - The REST API under /api/v3 (user, a repository, a release and its asset, whose
//   download answers 302 to a download host) and GraphQL at /api/graphql.
// - The download host's path (`downloadPath`): the asset's bytes, no token needed.
//
// `accepted` (a Set of Authorization values) may change while it runs; `requests`
// records every request ({ method, url, host, authorization }).
import { execFile, spawn } from "node:child_process";
import { randomBytes } from "node:crypto";
import fs from "node:fs";
import http from "node:http";
import path from "node:path";

/** The download host the asset's 302 names (one of the broker's download hosts). */
export const DOWNLOAD_HOST = "objects.githubusercontent.com";
const downloadPath = "/github-production-release-asset/1";

/** A git environment with no global or system configuration and a fixed identity. */
export const plainGitEnv = (home, extra = {}) => ({
  PATH: process.env.PATH,
  HOME: home,
  GIT_CONFIG_GLOBAL: "/dev/null",
  GIT_CONFIG_NOSYSTEM: "1",
  GIT_TERMINAL_PROMPT: "0",
  GIT_AUTHOR_NAME: "Seed",
  GIT_AUTHOR_EMAIL: "seed@example.invalid",
  GIT_COMMITTER_NAME: "Seed",
  GIT_COMMITTER_EMAIL: "seed@example.invalid",
  ...extra,
});

/** Runs a command; `{ code, stdout, stderr }`, never rejects. */
export function run(command, args, { cwd, env, maxBuffer = 16 << 20, encoding } = {}) {
  return new Promise((resolve) =>
    execFile(
      command,
      args,
      { cwd, env, maxBuffer, ...(encoding ? { encoding } : {}) },
      (error, stdout, stderr) =>
        resolve({ code: error ? (error.code ?? 1) : 0, stdout, stderr }),
    ),
  );
}

async function runOk(command, args, options) {
  const result = await run(command, args, options);
  if (result.code !== 0)
    throw new Error(`${command} ${args.join(" ")} failed: ${result.stderr}`);
  return String(result.stdout).trim();
}

/**
 * A bare repository <root>/<owner>/<name>.git with one commit of `files` (name → text or
 * Buffer) and `gitlinks` (path → commit, for a submodule); its HEAD commit.
 */
export async function seedRepository(root, home, name, files, { gitlinks = {} } = {}) {
  const env = plainGitEnv(home);
  const bare = path.join(root, `${name}.git`);
  fs.mkdirSync(path.dirname(bare), { recursive: true });
  await runOk("git", ["init", "-q", "--bare", "-b", "main", bare], { env });
  const work = fs.mkdtempSync(path.join(home, "seed-"));
  try {
    await runOk("git", ["init", "-q", "-b", "main", work], { env });
    for (const [file, content] of Object.entries(files))
      fs.writeFileSync(path.join(work, file), content);
    await runOk("git", ["add", "."], { cwd: work, env });
    for (const [where, commit] of Object.entries(gitlinks))
      await runOk(
        "git",
        ["update-index", "--add", "--cacheinfo", `160000,${commit},${where}`],
        {
          cwd: work,
          env,
        },
      );
    await runOk("git", ["commit", "-q", "-m", `seed ${name}`], { cwd: work, env });
    await runOk("git", ["push", "-q", bare, "main"], { cwd: work, env });
    return await runOk("git", ["rev-parse", "HEAD"], { cwd: work, env });
  } finally {
    fs.rmSync(work, { recursive: true, force: true });
  }
}

const json = (res, status, body, headers = {}) => {
  res.writeHead(status, { "content-type": "application/json", ...headers });
  res.end(JSON.stringify(body));
};

/**
 * One request through `git http-backend` (a CGI) for the bare repositories under
 * `root`, its answer streamed back; `user` (or null) is the CGI's REMOTE_USER.
 */
export function httpBackend(root, req, res, url, user) {
  const cgi = spawn("git", ["http-backend"], {
    env: {
      PATH: process.env.PATH,
      GIT_PROJECT_ROOT: root,
      GIT_HTTP_EXPORT_ALL: "1",
      GIT_CONFIG_GLOBAL: "/dev/null",
      GIT_CONFIG_NOSYSTEM: "1",
      REQUEST_METHOD: req.method,
      PATH_INFO: url.pathname,
      QUERY_STRING: url.search.slice(1),
      CONTENT_TYPE: req.headers["content-type"] ?? "",
      REMOTE_ADDR: "127.0.0.1",
      ...(user ? { REMOTE_USER: user } : {}),
      ...(req.headers["content-length"]
        ? { CONTENT_LENGTH: req.headers["content-length"] }
        : {}),
      ...(req.headers["content-encoding"]
        ? { HTTP_CONTENT_ENCODING: req.headers["content-encoding"] }
        : {}),
      ...(req.headers["git-protocol"]
        ? { GIT_PROTOCOL: req.headers["git-protocol"] }
        : {}),
    },
  });
  res.once("close", () => cgi.kill());
  req.pipe(cgi.stdin);
  cgi.stdin.on("error", () => {});
  cgi.stderr.resume();
  let head = Buffer.alloc(0);
  let sent = false;
  cgi.stdout.on("data", (chunk) => {
    if (sent) return void res.write(chunk);
    head = Buffer.concat([head, chunk]);
    let end = head.indexOf("\r\n\r\n");
    let gap = 4;
    if (end < 0) [end, gap] = [head.indexOf("\n\n"), 2];
    if (end < 0) return;
    let status = 200;
    const headers = {};
    for (const line of head.subarray(0, end).toString().split(/\r?\n/)) {
      const colon = line.indexOf(":");
      const key = line.slice(0, colon);
      const value = line.slice(colon + 1).trim();
      if (key.toLowerCase() === "status") status = Number.parseInt(value, 10);
      else headers[key] = value;
    }
    res.writeHead(status, headers);
    sent = true;
    res.write(head.subarray(end + gap));
  });
  cgi.on("close", () => {
    if (!sent) res.writeHead(500);
    res.end();
  });
}

/**
 * Starts the fake for the GitHub Enterprise host `host` (a hostname) on 127.0.0.1;
 * `after` registers its shutdown. The release v1 of o/r has one asset, `asset` (its
 * bytes).
 */
export async function startFakeGithub({ after, root, host, accepted = [] }) {
  const fake = {
    root,
    host,
    accepted: new Set(accepted),
    requests: [],
    asset: randomBytes(256 * 1024),
  };
  const api = `https://${host}/api/v3`;
  const graphqlAnswer = {
    data: {
      viewer: { login: "octo" },
      repository: {
        id: "R_1",
        name: "r",
        nameWithOwner: "o/r",
        owner: { login: "o" },
        isPrivate: true,
        parent: null,
        defaultBranchRef: { name: "main" },
        viewerPermission: "ADMIN",
        hasIssuesEnabled: true,
        url: `https://${host}/o/r`,
        sshUrl: `git@${host}:o/r.git`,
      },
    },
  };
  const server = http.createServer((req, res) => {
    req.on("error", () => {});
    res.on("error", () => {});
    const authorization = req.headers.authorization ?? null;
    fake.requests.push({
      method: req.method,
      url: req.url,
      host: req.headers.host ?? null,
      authorization,
    });
    const url = new URL(req.url, "http://fake");
    const refuse = () => {
      req.resume();
      res.writeHead(401, {
        "www-authenticate": 'Basic realm="GitHub"',
        "content-type": "application/json",
      });
      res.end(JSON.stringify({ message: "Bad credentials" }));
    };
    // A signed download URL: no token needed, none expected.
    if (url.pathname === downloadPath) {
      req.resume();
      res.writeHead(200, {
        "content-type": "application/octet-stream",
        "content-length": fake.asset.length,
      });
      return res.end(fake.asset);
    }
    const authorized = authorization !== null && fake.accepted.has(authorization);
    if (authorization !== null && !authorized) return refuse();
    if (url.pathname.startsWith("/api/")) {
      req.resume();
      if (!authorized) return refuse();
      const route = url.pathname;
      if (route === "/api/v3/user")
        return json(res, 200, { login: "octo", id: 1 }, { "x-oauth-scopes": "repo" });
      if (route === "/api/graphql") return json(res, 200, graphqlAnswer);
      if (route === "/api/v3/repos/o/r")
        return json(res, 200, {
          id: 1,
          name: "r",
          full_name: "o/r",
          private: true,
          owner: { login: "o" },
          default_branch: "main",
          clone_url: `https://${host}/o/r.git`,
          html_url: `https://${host}/o/r`,
        });
      if (route === "/api/v3/repos/o/r/releases/tags/v1")
        return json(res, 200, {
          id: 1,
          tag_name: "v1",
          name: "v1",
          url: `${api}/repos/o/r/releases/1`,
          assets: [
            {
              id: 1,
              name: "tool.bin",
              size: fake.asset.length,
              content_type: "application/octet-stream",
              state: "uploaded",
              url: `${api}/repos/o/r/releases/assets/1`,
              browser_download_url: `https://${host}/o/r/releases/download/v1/tool.bin`,
            },
          ],
        });
      if (route === "/api/v3/repos/o/r/releases/assets/1")
        return json(
          res,
          302,
          {},
          { location: `https://${DOWNLOAD_HOST}${downloadPath}?sig=fake` },
        );
      return json(res, 404, { message: "Not Found" });
    }
    const name = url.pathname.split("/")[2] ?? "";
    const push =
      url.searchParams.get("service") === "git-receive-pack" ||
      url.pathname.endsWith("/git-receive-pack");
    if (!authorized && (push || !name.startsWith("pub"))) return refuse();
    return httpBackend(root, req, res, url, authorized ? "octo" : null);
  });
  const sockets = new Set();
  server.on("connection", (socket) => {
    sockets.add(socket);
    socket.once("close", () => sockets.delete(socket));
  });
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  after(() => {
    for (const socket of sockets) socket.destroy();
    return new Promise((resolve) => server.close(() => resolve()));
  });
  fake.port = server.address().port;
  fake.origin = `http://127.0.0.1:${fake.port}`;
  fake.downloadPath = downloadPath;
  /** The bytes of `spec` (e.g. "main:file") in the bare repository `name`. */
  fake.blob = async (name, spec) => {
    const result = await run(
      "git",
      ["--git-dir", path.join(root, `${name}.git`), "cat-file", "blob", spec],
      { env: plainGitEnv(root), encoding: "buffer", maxBuffer: 256 << 20 },
    );
    if (result.code !== 0) throw new Error(`git cat-file ${spec}: ${result.stderr}`);
    return result.stdout;
  };
  /** The commit `ref` names in the bare repository `name`. */
  fake.revision = (name, ref = "main") =>
    runOk("git", ["--git-dir", path.join(root, `${name}.git`), "rev-parse", ref], {
      env: plainGitEnv(root),
    });
  return fake;
}
