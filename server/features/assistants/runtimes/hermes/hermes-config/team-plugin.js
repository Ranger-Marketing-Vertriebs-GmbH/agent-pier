import fs from "node:fs";
import { fileURLToPath } from "node:url";
import {
  browserStageTimeoutMs,
  definitions,
  toolName,
  toolTimeouts,
} from "../../../team-plugin/index.js";
import { pdfToolFile, pdfToolSource } from "./pdf.js";
import { browserUpload } from "./browser-upload-tool.js";
import { shownSource } from "./team-plugin-results.js";

// The AgentPier team plugin of a Hermes agent (ADR 0006 decision 4): AgentPier's team
// tools and its tool guard in one Hermes profile plugin (apps/docs/content/en/user-guide/
// features/plugins.md). Both answer through AgentPier's team bridge (team-bridge.js),
// as the OpenClaw team plugin does (../../../team-plugin/).
//
// - Tools: `ctx.register_tool` with the OpenClaw names (AgentPier's own agentpier_*
//   tools and the team tools agentpier_team_*), so the agent's instructions name
//   them alike. A plugin tool's handler receives the calling
//   session's `session_id` (tools/calls.py `handle_function_call`; the
//   stored session id the session keys carry, tui_gateway/agent_factory.py) and runs
//   under the tool call's id (approval/context.py `_approval_tool_call_id`). An
//   MCP call carries neither (tools/mcp/handlers.py `call_tool` sends only the
//   arguments), so the tools are no MCP server. A call prepares a ticket for its
//   session and waits inside the tool for the answer: asks and proposals wait up to
//   about two minutes, beyond Hermes's 30-second hook timeout.
// - Guard: a `pre_tool_call` hook (hermes_cli/plugins.py `invoke_lifecycle_hook`,
//   fail-closed) asks the bridge before a team member changes a file (`write_file`,
//   `patch`), before a file call that names the attachments/, chat-files/ or
//   .agentpier/ folder (`read_file`, `search_files`, `vision_analyze`, the writes; a
//   search of the whole work folder or beyond it; on an agent of restricted users,
//   own or shared, every file call, hermes-home-guard.js) and before every browser
//   call (`browser_*`) and image creation (`image_generate`); no answer blocks the call. AgentPier's pdf tool (pdf.js) asks the same bridge at each call.
//   Invisible subagents (`delegate_task`) run under a session of
//   their own; the `subagent_start` hook maps it to the parent's, so the guard judges
//   a subagent's call as its parent's. Team tools stay with the parent's own session.
// - Screenshots: an agentpier_device screenshot reaches the model as an image part
//   of Hermes's multimodal tool result, like a project image (`_shown`).
// - Images: a `transform_tool_result` hook (tools/calls.py) hands an image Hermes
//   created (agent/image_gen_provider.py `save_b64_image`, below the home's
//   cache/generated/images/) to agentpier_share_file, which copies it into the
//   folder of the chat it is shared into (hermes-generated-images.js) and shares it
//   there, as OpenClaw's generated images reach the chat (generated-images.js): the
//   agent does nothing for it.
//
// The bridge's address and token change per start; bridge.json is read at each call.

export const teamPlugin = "agentpier-team";
export const teamDirectory = `plugins/${teamPlugin}`;
/** Home paths whose change the running gateway reads without a restart. */
export const liveTeamFiles = Object.freeze([`${teamDirectory}/bridge.json`]);

// AgentPier's built-in skills ship with the OpenClaw team plugin (built-in-skills.js);
// a Hermes home carries its own copy inside this plugin's folder.
const shippedSkill = (name) =>
  fs.readFileSync(
    fileURLToPath(
      new URL(`../../../team-plugin/skills/${name}/SKILL.md`, import.meta.url),
    ),
    "utf8",
  );
const skillTexts = new Map();
/** The folder below HERMES_HOME that holds built-in skill `name`. */
export const teamSkillFolder = (name) => `${teamDirectory}/skills/${name}`;

const manifest = `name: ${teamPlugin}
version: "1"
description: AgentPier team tools and tool guard
`;

const source = `"""AgentPier team tools and tool guard for this agent.

Written by AgentPier into this agent's Hermes home; AgentPier replaces it on every
configuration change. Every call asks AgentPier's team bridge (bridge.json); a call it
cannot answer fails, and the guard then blocks the tool.
"""

import json
import os
import re
import threading
import urllib.error
import urllib.request
import uuid

_DIR = os.path.dirname(os.path.abspath(__file__))
_UNAVAILABLE = "AgentPier operation unavailable; inspect its state before retrying."
_GUARD_UNAVAILABLE = "AgentPier is not reachable right now; try again shortly."
# A browser call waits while AgentPier launches the agent's Chromium (up to 25 s,
# hermes-browser.js startTimeoutMs), inside Hermes's 30-second hook timeout.
_GUARD_TIMEOUT = 10
_BROWSER_GUARD_TIMEOUT = 28
# Loopback only: the host's proxy settings never apply to the bridge.
_OPENER = urllib.request.build_opener(urllib.request.ProxyHandler({}))
# Invisible subagents (delegate_task): child session id -> parent session id.
_PARENTS = {}
_LOCK = threading.Lock()
_WRITES = ("write_file", "patch")
# File tools whose paths may name the agent's attachments/ or secrets folder.
_READS = ("read_file", "search_files", "vision_analyze")
_FILES = _READS + _WRITES


class _Refused(Exception):
    pass


def _read(name):
    with open(os.path.join(_DIR, name), encoding="utf-8") as handle:
        return json.load(handle)


def _post(endpoint, body, timeout):
    bridge = _read("bridge.json")
    request = urllib.request.Request(
        bridge["url"] + endpoint,
        data=json.dumps(body).encode("utf-8"),
        method="POST",
        headers={
            "authorization": "Bearer " + bridge["token"],
            "content-type": "application/json",
        },
    )
    try:
        with _OPENER.open(request, timeout=timeout) as response:
            return json.loads(response.read().decode("utf-8") or "null")
    except urllib.error.HTTPError as error:
        # AgentPier names a stable code and a fixed reason; anything else is a
        # transport failure.
        try:
            answer = json.loads(error.read().decode("utf-8"))
        except Exception:
            answer = None
        if (
            isinstance(answer, dict)
            and isinstance(answer.get("error"), str)
            and isinstance(answer.get("reason"), str)
            and answer["error"] != "UNAVAILABLE"
        ):
            raise _Refused(answer["error"] + ": " + answer["reason"])
        raise _Refused(_UNAVAILABLE)
    except Exception:
        raise _Refused(_UNAVAILABLE)


# A routine run's tool calls carry its task id cron:<job>:<execution>
# (cron/scheduler.py); older runs named their session cron_<job>_<YYYYmmdd_HHMMSS>.
# AgentPier keys such a run by its job (hermes-routine-jobs.js runSessionKey).
_CRON_TASK = re.compile(r"^cron:([A-Za-z0-9_-]{1,64}):")
_CRON = re.compile(r"^cron_([A-Za-z0-9-]{1,64})_[0-9]{8}_[0-9]{6}$")


def _job(session_id, task_id):
    match = _CRON_TASK.match(task_id or "") or _CRON.match(session_id or "")
    return match.group(1) if match else None


def _session_key(session_id, task_id=None):
    if not isinstance(session_id, str) or not session_id:
        return None
    prefix = "agent:" + _read("bridge.json")["agentId"] + ":hermes:"
    job = _job(session_id, task_id)
    if job:
        return prefix + "cron:" + job + ":" + session_id
    return prefix + session_id


def _segments(session_id):
    # A compression continues a chat in a new stored session (end_reason
    # "compression" on its parent); AgentPier may still key the chat by an earlier
    # segment until it is opened again. Newest first, through compressions only (never
    # a subagent's parent), read through Hermes's own store (persistence_assembly).
    ids = [session_id]
    try:
        from persistence_assembly import open_persistence, profile_scope

        store = open_persistence(profile_scope())
        with store:
            current = session_id
            for _ in range(200):
                row = store.sessions.get(current)
                parent = row.parent_session_id if row else None
                above = store.sessions.get(parent) if parent else None
                if not above or above.end_reason != "compression" or parent in ids:
                    break
                ids.append(parent)
                current = parent
    except Exception:
        pass
    return ids


def _root(session_id):
    with _LOCK:
        seen = set()
        while session_id in _PARENTS and session_id not in seen:
            seen.add(session_id)
            session_id = _PARENTS[session_id]
    return session_id


def _call_id():
    try:
        from approval.context import _approval_tool_call_id

        value = _approval_tool_call_id.get()
        if value:
            return str(value)
    except Exception:
        pass
    return "hermes-" + uuid.uuid4().hex


def _timeout(tool, args):
    if tool["action"] == "workspace" and args.get("action") == "browser_upload_stage":
        return tool["stageTimeoutMs"] / 1000
    return tool["timeoutMs"] / 1000


${shownSource}def _tool(tool, hook=False):
    action = tool["action"]

    def handler(args, session_id=None, task_id=None, **_):
        # Only the image hook hands over a created image by name (generated); a model's
        # call never does, whatever arguments it passes.
        if not hook and action == "share_file" and isinstance(args, dict):
            args = {key: value for key, value in args.items() if key != "generated"}
        try:
            if _session_key(session_id) is None:
                raise _Refused(_UNAVAILABLE)
            call_id = _call_id()
            if _job(session_id, task_id):
                keys = [_session_key(session_id, task_id)]
            else:
                keys = [_session_key(sid) for sid in _segments(session_id)]
            prepared = None
            for index, key in enumerate(keys):
                try:
                    prepared = _post(
                        "/prepare",
                        {
                            "agentId": _read("bridge.json")["agentId"],
                            "sessionKey": key,
                            "toolCallId": call_id,
                            "action": action,
                        },
                        10,
                    )
                    break
                except _Refused:
                    # The chat's earlier segment, as AgentPier may still key it.
                    if index == len(keys) - 1:
                        raise
            args = args if isinstance(args, dict) else {}
            result = _post(
                "/invoke",
                {"ticket": prepared["ticket"], "action": action, "input": args},
                _timeout(tool, args),
            )
            return _shown(action, result)
        except _Refused as refusal:
            return json.dumps({"error": str(refusal)})
        except Exception:
            return json.dumps({"error": _UNAVAILABLE})

    return handler


def _names_folder(args):
    # A cheap first look: only a call whose arguments name attachments/, chat-files/,
    # .agentpier/ or generated-images/ in some spelling asks AgentPier, which resolves
    # the paths itself.
    try:
        text = json.dumps(args).lower()
    except Exception:
        return True
    return any(
        name in text
        for name in ("attachments", "chat-files", ".agentpier", "generated-images", "%")
    )


def _inside(args):
    # A relative path without ".." stays in the work folder; its file tools make no links.
    value = args.get("image_url", args.get("path", "."))
    value = value.strip().replace(chr(92), "/") if isinstance(value, str) else "/"
    return value[:1] not in ("", "/", "~") and not re.match("[A-Za-z][A-Za-z0-9+.-]*:", value) and ".." not in value.split("/")


def _wide(tool_name, args):
    # A search of the whole work folder (its .agentpier/ too), of several paths in one
    # (Hermes splits them) or leaving the work folder asks AgentPier on every agent.
    value = args.get("path", ".")
    value = value.replace(chr(92), "/") if isinstance(value, str) else "/"
    parts = [part for part in value.split("/") if part.strip() not in ("", ".")]
    split = any(c.isspace() or c == "," for c in value.strip())
    return tool_name == "search_files" and (not parts or split or not _inside(args))


def _ask(tool_name, args, session_id, task_id, member_write=False):
    # The bridge's answer for one call, or None when it cannot answer.
    try:
        root = _root(session_id)
        key = _session_key(root, task_id)
        cron = _job(root, task_id)
        earlier = [_session_key(sid) for sid in _segments(root)[1:]] if key and not cron else []
        return _post(
            "/hermes-guard",
            {
                "agentId": _read("bridge.json")["agentId"],
                **({"sessionKey": key} if key else {}),
                **({"segments": earlier[:20]} if earlier else {}),
                "toolName": tool_name,
                "args": args,
                **({"memberWrite": True} if member_write else {}),
            },
            _BROWSER_GUARD_TIMEOUT if tool_name.startswith("browser_") else _GUARD_TIMEOUT,
        )
    except Exception:
        return None


def _guard(tool_name="", args=None, session_id=None, task_id=None, **_):
    settings = _read("tools.json")
    args = args if isinstance(args, dict) else {}
    browser = tool_name.startswith("browser_") and settings.get("browser")
    member_write = tool_name in _WRITES and bool(settings.get("guardWrites"))
    # An agent of restricted users asks before every file call, reads and writes
    # alike (patch shows the lines it cannot match): it reaches only its work folder
    # and its own chat files (hermes-home-guard.js).
    private = tool_name in _FILES and settings.get("privateFolders")
    folder = tool_name in _FILES and (private or _wide(tool_name, args) or _names_folder(args))
    image = tool_name == "image_generate" and bool(settings.get("images"))
    if not browser and not member_write and not folder and not image:
        return None
    answer = _ask(tool_name, args, session_id, task_id, member_write)
    if isinstance(answer, dict) and answer.get("allow") is True:
        return None
    message = answer.get("message") if isinstance(answer, dict) else None
    return {"action": "block", "message": message or _GUARD_UNAVAILABLE}


def _subagent(parent_session_id=None, child_session_id=None, **_):
    if isinstance(parent_session_id, str) and isinstance(child_session_id, str):
        with _LOCK:
            _PARENTS[child_session_id] = parent_session_id


# Where Hermes saves the images it creates (agent/image_gen_provider.py).
_GENERATED = os.path.join(os.path.dirname(os.path.dirname(_DIR)), "cache", "generated", "images")
_SHARE = _tool({"action": "share_file", "timeoutMs": 30000}, hook=True)


def _image_result(tool_name="", result=None, session_id=None, task_id=None, **_):
    # Hands an image Hermes created to the chat; AgentPier keeps a copy in that chat's
    # file folder, whose path the agent then reads.
    images = _read("tools.json").get("images")
    if tool_name != "image_generate" or not images or not isinstance(result, str):
        return None
    try:
        answer = json.loads(result)
        if not isinstance(answer, dict) or answer.get("success") is not True:
            return None
        source = os.path.realpath(str(answer.get("image") or ""))
        if os.path.dirname(source) != os.path.realpath(_GENERATED):
            return None
        if not os.path.isfile(source):
            return None
    except Exception:
        return None
    try:
        shared = json.loads(
            _SHARE({"generated": os.path.basename(source)}, session_id=_root(session_id), task_id=task_id)
        )
    except Exception:
        shared = {"error": _UNAVAILABLE}
    if isinstance(shared, dict) and shared.get("status") == "shared":
        if isinstance(shared.get("image"), str):
            answer["image"] = shared["image"]
        answer["note"] = (
            "AgentPier handed this image over in this chat. "
            + str(shared.get("note") or "")
            + " Do not share it again with agentpier_share_file."
        ).strip()
    else:
        error = shared.get("error") if isinstance(shared, dict) else None
        answer.pop("image", None)
        answer["note"] = (
            "AgentPier could not hand this image over ("
            + str(error or _UNAVAILABLE)
            + "). Say so plainly in this chat."
        )
    return json.dumps(answer)


def _upload(args, session_id=None, task_id=None, **_):
    # Fills a page's file field in this agent's AgentPier browser with files
    # AgentPier staged for it; AgentPier checks and audits every call.
    try:
        key = _session_key(_root(session_id), task_id)
        args = args if isinstance(args, dict) else {}
        body = {"agentId": _read("bridge.json")["agentId"], "paths": args.get("paths")}
        if key:
            body["sessionKey"] = key
        for name in ("selector", "urlContains"):
            if isinstance(args.get(name), str):
                body[name] = args[name]
        return json.dumps(_post("/hermes-browser-upload", body, 30))
    except _Refused as refusal:
        return json.dumps({"error": str(refusal)})
    except Exception:
        return json.dumps({"error": _UNAVAILABLE})


def _pdf_tool(pdf):
    # AgentPier's pdf tool (pdf_tool.py beside this file); every call asks the guard.
    import importlib.util

    spec = importlib.util.spec_from_file_location(
        "agentpier_team_pdf_tool", os.path.join(_DIR, "pdf_tool.py")
    )
    module = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(module)
    # The guard needs the files only: never the password or the prompt.
    return module.handler(
        pdf,
        lambda args, session_id, task_id: _ask(
            "pdf",
            {key: args[key] for key in ("pdf", "pdfs") if key in args},
            session_id,
            task_id,
        ),
    )


def _hosted(name):
    # Hermes takes a loopback address for a local model server and then suggests no next
    # message (agent/prompt_suggestion.py _on_local_server). This one is AgentPier's way
    # to a hosted API, which a provider says by naming its cache rules (providers/base.py).
    try:
        from providers import get_provider_profile

        profile = get_provider_profile(name)
        if profile.prompt_cache_spec is None:
            profile.prompt_cache_spec = "openai_spec"
    except Exception:
        pass


def register(ctx):
    settings = _read("tools.json")
    if settings.get("hostedProvider"):
        _hosted(settings["hostedProvider"])
    pdf = settings.get("pdf")
    if pdf:
        ctx.register_tool(
            name=pdf["name"],
            toolset="agentpier",
            schema={
                "name": pdf["name"],
                "description": pdf["description"],
                "parameters": pdf["parameters"],
            },
            handler=_pdf_tool(pdf),
            description=pdf["description"],
        )
    upload = settings.get("browserUpload")
    if upload:
        ctx.register_tool(
            name=upload["name"],
            toolset="agentpier",
            schema=upload,
            handler=_upload,
            description=upload["description"],
        )
    for tool in settings.get("tools", []):
        ctx.register_tool(
            name=tool["name"],
            toolset="agentpier",
            schema={
                "name": tool["name"],
                "description": tool["description"],
                "parameters": tool["parameters"],
            },
            handler=_tool(tool),
            description=tool["description"],
        )
    ctx.register_hook("pre_tool_call", _guard)
    ctx.register_hook("subagent_start", _subagent)
    if settings.get("images"):
        ctx.register_hook("transform_tool_result", _image_result)
`;

/**
 * What a Hermes agent reads at the end of its routine tool's description: Hermes's own
 * offer to repeat a finished task (agent/prompt_builder.py CRON_PROACTIVE_GUIDANCE,
 * cron/routine_offer.py PROMPT) goes with its `cronjob` tools, which AgentPier keeps
 * off (tools.js). A tool's description is part of the cached prompt prefix and never
 * changes within a chat.
 */
export const routineOffer =
  "Offer routines yourself: when you finish a task for the person in a chat and the same request would give a new, useful answer each time it runs, because what it looks at keeps changing (a news brief, a weekly report, an inbox, calendar or ticket digest, a price or status check), end your reply with one sentence that offers to repeat it and names a concrete schedule, such as every weekday at 8:00. Use the least frequent schedule that still helps, in waking hours. Create the routine only after the person says yes in this chat; the offer itself changes nothing. Do not offer when the result is finished (something written, translated, fixed or explained, a fact, a one-time decision), when a routine from list already covers it, or when you are unsure. Offer a task once: never offer again what the person declined or left unanswered, and note a declined offer in your memory when you have one. Never offer in a routine, hook, reminder, check-in or any other turn that no person wrote.";

// The bridge action a tool name stands for, or null (team-plugin/index.js toolName).
const actionOf = (name) => {
  const action = name.replace(/^agentpier_(?:team_)?/, "");
  return action !== name &&
    Object.hasOwn(definitions, action) &&
    toolName(action) === name
    ? action
    : null;
};

/**
 * AgentPier's bridge tools of `agent` (a desiredAgent) as `{ name, action }`, sorted:
 * its team tools and AgentPier's own tools (reminders, routines, hooks, workspace,
 * file sharing, SSH, goals, coding sessions, mail, projects, rebuilds, previews, Android
 * devices), as its grants
 * name them (native-capabilities.js toolGrants, which already leaves out what a user
 * agent may not hold). The bridge checks every call as it does OpenClaw's.
 */
export function teamTools(agent) {
  if (agent.archived) return [];
  const names = agent.tools.flatMap((grant) => grant.tools || []);
  return [...new Set(names)]
    .map((name) => ({ name, action: actionOf(name) }))
    .filter(({ action }) => action)
    .sort((a, b) => (a.name < b.name ? -1 : a.name > b.name ? 1 : 0));
}

/**
 * The plugin's files for `agent` (a desiredAgent), by path inside the home, or null
 * when it needs none. `connection`: the team bridge's `{ url, token }`, without which
 * the agent gets neither tools nor the guard; `browser`: whether it uses the browser;
 * `skills`: the built-in skills it gets (skills.js builtInOffered), copied here;
 * `images`: whether it creates images (images.js), which are then shared into the
 * chat and copied into that chat's file folder (hermes-generated-images.js); `pdf`: the
 * pdf tool's settings while it reads PDFs (pdf.js pdfHome).
 * `hosted`: the provider whose hosted API sits behind a loopback address of AgentPier
 * (model.js hostedBehindLoopback).
 * A team member's file changes ask the bridge (guardWrites), as the OpenClaw guard
 * does for every agent; an own agent's stay Hermes's own.
 */
export function teamPluginFiles(
  agent,
  {
    connection,
    browser = false,
    skills = [],
    images = false,
    pdf = null,
    hosted = null,
  } = {},
) {
  if (!connection?.url || !connection?.token) return null;
  const tools = teamTools(agent).map(({ name, action }) => ({
    name,
    action,
    description:
      action === "routine"
        ? `${definitions[action].description} ${routineOffer}`
        : definitions[action].description,
    parameters: definitions[action].parameters,
    timeoutMs: toolTimeouts[action] ?? 10000,
    ...(action === "workspace" && { stageTimeoutMs: browserStageTimeoutMs }),
  }));
  const guardWrites = agent.team.memberOf !== null;
  const settings = {
    tools,
    guardWrites,
    // An agent of restricted users reads only its own folders (hermes-home-guard.js).
    ...(agent.locked && { privateFolders: true }),
    browser: !!browser,
    ...(browser && { browserUpload }),
    ...(images && { images: true }),
    ...(pdf && { pdf }),
    ...(hosted && { hostedProvider: hosted }),
  };
  const bridge = {
    url: connection.url,
    token: connection.token,
    agentId: agent.runtimeAgentId,
  };
  const skillFiles = Object.fromEntries(
    skills.map((name) => {
      if (!skillTexts.has(name)) skillTexts.set(name, shippedSkill(name));
      return [`${teamSkillFolder(name)}/SKILL.md`, skillTexts.get(name)];
    }),
  );
  return {
    ...skillFiles,
    [`${teamDirectory}/plugin.yaml`]: manifest,
    [`${teamDirectory}/__init__.py`]: source,
    ...(pdf && { [`${teamDirectory}/${pdfToolFile}`]: pdfToolSource() }),
    [`${teamDirectory}/tools.json`]: `${JSON.stringify(settings, null, 2)}\n`,
    [`${teamDirectory}/bridge.json`]: `${JSON.stringify(bridge, null, 2)}\n`,
  };
}
