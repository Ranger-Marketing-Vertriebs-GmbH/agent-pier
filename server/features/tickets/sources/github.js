import { cleanTicket, githubLogin, httpUrl, labelKey } from "../ticket.js";
import { requestJson, TicketSourceError } from "../http-json.js";

const NAME = /^[A-Za-z0-9_.-]{1,100}$/;
const PAGE_SIZE = 100;
const MAX_PAGES = 3;

function valid(owner, repo) {
  return NAME.test(owner) && NAME.test(repo);
}

export function parseGithubRemote(remote) {
  const value = String(remote ?? "").trim();
  let host;
  let rest;
  const scp = /^[A-Za-z0-9_.-]+@([A-Za-z0-9.-]+):(?!\/)(.+)$/.exec(value);
  if (scp) {
    host = scp[1];
    rest = scp[2];
  } else {
    let url;
    try {
      url = new URL(value);
    } catch {
      return null;
    }
    if (!["https:", "ssh:"].includes(url.protocol) || !url.hostname) return null;
    host = url.host;
    if (url.protocol === "ssh:") host = url.hostname;
    rest = url.pathname.replace(/^\//, "");
  }
  const parts = rest
    .replace(/\/+$/, "")
    .replace(/\.git$/, "")
    .split("/");
  if (parts.length !== 2 || !valid(parts[0], parts[1])) return null;
  return { host: `https://${host.toLowerCase()}`, owner: parts[0], repo: parts[1] };
}

// Without a token the vault's fetch adds the Authorization on the way.
function headers(token) {
  return {
    ...(token ? { Authorization: `Bearer ${token}` } : {}),
    Accept: "application/vnd.github+json",
    "X-GitHub-Api-Version": "2022-11-28",
  };
}

function toTicket(access, issue) {
  return cleanTicket({
    source: "github",
    key: `${access.owner}/${access.repo}#${issue.number}`,
    number: issue.number,
    id: String(issue.number),
    title: issue.title,
    body: issue.body,
    url: issue.html_url,
    labels: (Array.isArray(issue.labels) ? issue.labels : []).map((label) =>
      typeof label === "string" ? label : label?.name,
    ),
    state: issue.state === "closed" ? "closed" : "open",
    updatedAt: issue.updated_at,
    author: issue.user?.login,
  });
}

function call(access, path, options = {}) {
  return requestJson({
    fetchImpl: access.fetchImpl,
    url: `${access.apiBase}${path}`,
    headers: headers(access.token),
    ...options,
  });
}

function repoPath(access) {
  return `/repos/${encodeURIComponent(access.owner)}/${encodeURIComponent(access.repo)}`;
}

// Reads up to MAX_PAGES pages of open issues, `labels=<name>` when a label is given.
// `truncated`: the last page was full, so more open issues may exist than were read.
async function readOpen(access, label, signal) {
  const open = [];
  let truncated = false;
  const filter = label ? `&labels=${encodeURIComponent(label)}` : "";
  for (let page = 1; page <= MAX_PAGES; page += 1) {
    const query = `state=open&per_page=${PAGE_SIZE}&page=${page}${filter}`;
    const { data } = await call(access, `${repoPath(access)}/issues?${query}`, {
      signal,
    });
    if (!Array.isArray(data)) throw new TicketSourceError("invalidResponse");
    for (const issue of data) {
      if (issue && !issue.pull_request && Number.isInteger(issue.number))
        open.push(toTicket(access, issue));
    }
    if (data.length < PAGE_SIZE) break;
    if (page === MAX_PAGES) truncated = true;
  }
  return { open, truncated };
}

export const githubSource = {
  id: "github",
  /**
   * Open issues; with `label`, GitHub filters them itself, so labelled issues beyond the
   * newest 300 open ones are found. `labels` lists the labels of the newest open issues
   * unfiltered, so the Tickets tab's filter keeps its choices; `choices: false` skips
   * that read (label rules need no choices). `truncated` describes the ticket read.
   */
  async list(access, { label, signal, choices = true } = {}) {
    // GitHub reads a comma as "all of these labels": such a name is filtered here.
    const server = label && !label.includes(",") ? label : undefined;
    const [read, all] = await Promise.all([
      readOpen(access, server, signal),
      label && choices && server ? readOpen(access, undefined, signal) : null,
    ]);
    const unfiltered = all ?? (server ? null : read);
    const names = new Set((unfiltered?.open ?? []).flatMap((ticket) => ticket.labels));
    const labels = [...names].sort((a, b) =>
      a.localeCompare(b, "en", { sensitivity: "base" }),
    );
    const wanted = labelKey(label);
    const tickets = label
      ? read.open.filter((ticket) => ticket.labels.some((l) => labelKey(l) === wanted))
      : read.open;
    return { tickets, labels, truncated: read.truncated };
  },
  async hasLabel(access, label, { signal } = {}) {
    try {
      await call(access, `${repoPath(access)}/labels/${encodeURIComponent(label)}`, {
        signal,
      });
      return true;
    } catch (error) {
      if (error?.code === "notFound") return false;
      throw error;
    }
  },
  /** The logins GitHub offers as assignees of the repository, the first 300. */
  async assignees(access, { signal } = {}) {
    const logins = [];
    for (let page = 1; page <= MAX_PAGES; page += 1) {
      const query = `per_page=${PAGE_SIZE}&page=${page}`;
      const { data } = await call(access, `${repoPath(access)}/assignees?${query}`, {
        signal,
      });
      if (!Array.isArray(data)) throw new TicketSourceError("invalidResponse");
      for (const user of data) {
        const login = githubLogin(user?.login);
        if (login) logins.push(login);
      }
      if (data.length < PAGE_SIZE) break;
    }
    return logins;
  },
  async get(access, key, { signal } = {}) {
    const match = /^([^/#]+)\/([^/#]+)#([1-9]\d{0,8})$/.exec(String(key ?? ""));
    if (
      !match ||
      match[1].toLowerCase() !== access.owner.toLowerCase() ||
      match[2].toLowerCase() !== access.repo.toLowerCase()
    )
      throw new TicketSourceError("notFound");
    const { data } = await call(access, `${repoPath(access)}/issues/${match[3]}`, {
      signal,
    });
    if (!data || typeof data !== "object" || data.pull_request)
      throw new TicketSourceError("notFound");
    return toTicket(access, data);
  },
  async markInProgress(access, ticket, { kind, label = "in progress", signal } = {}) {
    const base = `${repoPath(access)}/issues/${encodeURIComponent(ticket.number)}`;
    await call(access, `${base}/labels`, {
      method: "POST",
      body: { labels: [label] },
      signal,
    });
    const noun = kind === "session" ? "session" : "pipeline run";
    await call(access, `${base}/comments`, {
      method: "POST",
      body: { body: `Started in AgentPier (${noun}).` },
      signal,
    });
    return { state: "done" };
  },
  async markDone(access, ticket, { prUrl, label = "in progress", signal } = {}) {
    const base = `${repoPath(access)}/issues/${encodeURIComponent(ticket.number)}`;
    const { data } = await call(access, base, { signal });
    if (!data || typeof data !== "object") throw new TicketSourceError("invalidResponse");
    if (data.state !== "closed")
      await call(access, base, {
        method: "PATCH",
        body: { state: "closed", state_reason: "completed" },
        signal,
      });
    try {
      await call(access, `${base}/labels/${encodeURIComponent(label)}`, {
        method: "DELETE",
        signal,
      });
    } catch (error) {
      if (error?.code !== "notFound") throw error;
    }
    const url = httpUrl(prUrl);
    await call(access, `${base}/comments`, {
      method: "POST",
      body: { body: url ? `Done: merged in ${url}.` : "Done in AgentPier." },
      signal,
    });
    return { state: "done" };
  },
};
