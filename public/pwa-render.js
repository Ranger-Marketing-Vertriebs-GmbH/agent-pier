/* global self */
// Words a push payload in the owner's language. The server sends data only (kind,
// link, names, preview, tag, count); every text comes from public/pwa-de.js or
// public/pwa-en.js. Pure functions, so tests run them without a service worker.
(() => {
  const id = "[A-Za-z0-9_-]{1,120}";
  const uuid = "[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}";
  // A rebuild's question: `<rebuildId>:<questionId>`.
  const question = `${uuid}:[A-Za-z0-9][A-Za-z0-9_.-]{0,79}`;
  const linkPattern = new RegExp(
    `^/(?:|inbox(?:/(?:question|approval|gate|action|team)/${id})?|craft/${uuid}|sessions/${id}/chat|pipelines/(?:runs|schedules)/${id}|agents(?:/${id}/(?:settings(?:\\?tab=capabilities&page=memory)?|chats/${id}))?|projects/${id}\\?tab=tickets|connections\\?section=github|mods(?:/[a-z][a-z0-9-]{1,30})?|settings/(?:github|notifications|updates))$`,
  );
  const modId = /^[a-z][a-z0-9-]{1,30}$/;
  // The grouping tags of push-content.js pushSource: a session, rebuild, run, agent
  // chat, agent, pipeline schedule or a project's ticket sequences, or its label rules
  // of one ticket source; ungrouped, the event's id (a rebuild question's too).
  const tagPattern = new RegExp(
    `^(?:(?:(?:session|agent|chat|run|tickets|ticket-rules|schedule|craft):)?${id}|ticket-rules:${id}:(?:github|plane)|${question})$`,
  );
  const validId = (value) =>
    typeof value === "string" && new RegExp(`^${id}$`).test(value);
  const text = (value, limit) =>
    typeof value === "string" && value.trim()
      ? [...value.trim()].slice(0, limit).join("")
      : "";

  /** The page a notification opens; an older payload without a link still works. */
  function target(data) {
    // A mod's notice opens that mod, where a waiting request is approved.
    if (
      data?.link === "/mods" &&
      typeof data.modId === "string" &&
      modId.test(data.modId)
    )
      return `/mods/${data.modId}`;
    if (typeof data?.link === "string" && linkPattern.test(data.link)) return data.link;
    if (data?.kind === "github-token") return "/connections?section=github";
    if (
      (data?.kind === "ticket-needs-owner" || data?.kind === "ticket-rule-failed") &&
      validId(data?.projectId)
    )
      return `/projects/${data.projectId}?tab=tickets`;
    if (data?.kind === "disk-space") return "/";
    if (data?.kind === "update-available" || data?.kind === "update-failed")
      return "/settings/updates";
    if (validId(data?.runId)) return `/pipelines/runs/${data.runId}`;
    if (validId(data?.assistantId) && validId(data?.conversationId))
      return `/agents/${data.assistantId}/chats/${data.conversationId}`;
    // A check-in without its chat opens the agents, never the agent's settings.
    if (validId(data?.assistantId)) return "/agents";
    if (validId(data?.sessionId)) return `/sessions/${data.sessionId}/chat`;
    return "/settings/notifications";
  }

  const known = (payload, catalog) =>
    typeof payload?.kind === "string" && Object.hasOwn(catalog.kinds, payload.kind);

  /** Title and body for a payload, at the detail level the server applied. */
  function render(payload, catalog) {
    // A kind newer than this worker: generic words, never the payload's own text.
    if (!known(payload, catalog))
      return { title: catalog.unknown.title, body: catalog.unknown.body };
    const copy = catalog.kinds[payload.kind];
    const label = text(payload.label, 80);
    const subject = catalog.subjects[payload.subject] || "";
    // An agent's question waits for an answer, not for a decision.
    const waits = (subject && catalog.subjectBodies?.[payload.subject]) || copy.body;
    const preview = text(payload.preview, 160);
    // A session message's own title, marked as a message so it never reads as
    // another notice ("Message: Approval required").
    const heading =
      payload.kind === "session-message" || payload.kind === "mod"
        ? text(payload.title, 80)
        : "";
    // A CLI approval names the tool that asks, never what it would run.
    const toolName =
      payload.kind === "permission" &&
      typeof payload.toolName === "string" &&
      /^[A-Za-z][A-Za-z0-9_.:-]{0,63}$/.test(payload.toolName)
        ? payload.toolName
        : "";
    const context = [
      catalog.tools[payload.tool] || "",
      text(payload.stage, 80),
      text(payload.project, 80),
    ]
      .filter(Boolean)
      .join(" · ");
    // At the "event type only" level the server sends none of these.
    if (!label && !subject && !preview && !context && !toolName && !heading)
      return { title: copy.title, body: copy.body };
    return {
      title:
        label || subject || heading
          ? `${label || "AgentPier"} · ${heading ? catalog.message(heading) : subject || copy.name}`
          : copy.title,
      body: [
        preview
          ? catalog.quote(preview)
          : toolName
            ? catalog.toolRequest(toolName)
            : waits,
        context,
      ]
        .filter(Boolean)
        .join("\n"),
    };
  }

  const decidable = /^\/inbox\/(approval|action)\/([A-Za-z0-9_-]{1,120})$/;
  const inboxItem = new RegExp(`^/inbox/(?:question|approval|gate|action|team)/${id}$`);

  /**
   * The inbox address of the item a payload waits as: its `item`, or the `link` of an
   * older payload that still opened the inbox.
   */
  function item(payload) {
    for (const value of [payload?.item, payload?.link])
      if (typeof value === "string" && inboxItem.test(value)) return value;
    return "";
  }

  /**
   * Allow and Deny for an approval the server marked decidable, naming its inbox item
   * and revision; the platform shows them where it supports actions (not iOS).
   */
  function decision(payload) {
    const decided = decidable.exec(item(payload));
    if (
      !decided ||
      !["both", "deny"].includes(payload.decide) ||
      !Number.isSafeInteger(payload.revision)
    )
      return null;
    return {
      type: decided[1],
      id: decided[2],
      revision: payload.revision,
      allow: payload.decide === "both",
    };
  }

  /** The notification options: a grouped tag replaces, a blocking one alerts again. */
  function options(payload, catalog) {
    // A kind newer than this worker opens its link where the pattern accepts it, or
    // the start page, and offers no actions.
    const unknown = catalog && !known(payload, catalog);
    const decide = catalog && !unknown ? decision(payload) : null;
    const tag =
      typeof payload.tag === "string" && tagPattern.test(payload.tag)
        ? payload.tag
        : validId(payload.eventId)
          ? payload.eventId
          : undefined;
    const grouped = Boolean(tag && tag !== payload.eventId);
    return {
      icon: "/pwa-icon-192.png",
      badge: "/pwa-icon-192.png",
      ...(tag ? { tag } : {}),
      ...(tag && payload.renotify === true ? { renotify: true } : {}),
      ...(decide
        ? {
            actions: [
              ...(decide.allow
                ? [{ action: "allow", title: catalog.actions.allow }]
                : []),
              { action: "deny", title: catalog.actions.deny },
            ],
          }
        : {}),
      data: {
        link: unknown
          ? typeof payload.link === "string" && linkPattern.test(payload.link)
            ? payload.link
            : "/"
          : target(payload),
        // Where a failed Allow or Deny leads: the inbox item explains why.
        ...(decide ? { item: item(payload) } : {}),
        ...(grouped ? { group: tag } : {}),
        ...(decide ? { decision: decide } : {}),
      },
    };
  }

  /** The inbox count for the app badge, or null when the payload has none. */
  function badgeCount(payload) {
    return Number.isSafeInteger(payload.count) && payload.count >= 0
      ? payload.count
      : null;
  }

  self.agentPierNotificationRender = { render, options, target, item, badgeCount };
})();
