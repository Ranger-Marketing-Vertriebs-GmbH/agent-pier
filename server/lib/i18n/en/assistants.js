export const assistants = {
  actionApproval: "Action awaiting approval",
  actionHumanReview:
    "Your decision is required in the coding pipeline. Open the run in AgentPier.",
  actionRequestedByMember: (name) => `Requested by team member ${name}`,
  actionApprove: "Approve action",
  actionDecline: "Decline",
  actionStates: {
    approved: "Action approved",
    running: "Coding task running",
    completed: "Task completed",
    failed: "Action failed; review in AgentPier",
    cancelled: "Task cancelled",
    declined: "Action declined",
    expired: "Approval expired",
    unknown: "Outcome unknown; review in AgentPier",
    reviewed: "Outcome checked; action will not be retried",
  },

  execApproval: "Shell command awaiting approval",
  execAgent: (name) => `Agent: ${name}`,
  execCwd: "Folder:",
  execAllowOnce: "Allow once",
  execAllowAlways: "Always allow",
  execDeny: "Deny",
  execAllowAlwaysPrograms: (programs) =>
    `"Always allow" lets this agent run these without asking from now on, each with any arguments: ${programs}. Some programs can run other commands through their arguments, such as git hooks or aliases; "Always allow" covers that too. You can delete the entries in the agent settings.`,
  execWritablePrograms: (programs) =>
    `In folders you can write to: ${programs}. If one of them is changed or replaced, the agent runs the new version without asking. OpenClaw always denies commands with redirections (> or <) for such programs.`,
  execAllowAlwaysOnce: (reason) =>
    `"Always allow" allows this command only once: ${reason}. The agent will ask again next time.`,
  execAllowAlwaysExact: (reason) =>
    `"Always allow" remembers only this exact command: ${reason}. The agent then runs exactly this command again without asking; any other command, also with other arguments, still asks. You can delete it in the agent settings.`,
  execOnceReasons: {
    interpreter: (program) => `${program} is an interpreter, shell or launcher`,
    inline: (program) => `${program} runs an inline script`,
    unresolved: (program) => `AgentPier cannot tie ${program} to a fixed program path`,
  },
  execOnceCommandReasons: {
    inline: "the command runs an inline script",
    unresolved: "AgentPier cannot tie the command to a fixed program",
    complex:
      "the command uses shell syntax AgentPier cannot tie to fixed programs, such as variables, environment assignments, command substitution, subshells, control structures or background jobs",
  },
  execDecided: {
    "allow-once": "Command allowed once",
    "allow-always": "Command always allowed",
    "allow-chat": "Browser allowed for this chat",
    deny: "Command denied",
  },
  execStates: {
    declined: "Command denied",
    expired: "Approval expired; the command did not run",
    cancelled: "Approval cancelled; the command did not run",
    failed: "Approval failed; review in AgentPier",
    unknown: "Outcome unknown; review in AgentPier",
  },
  execRequestFailed: "The command did not run: the agent stopped waiting. Ask it again.",
  sshApproval: "SSH command awaiting approval",
  sshAgent: (name) => `Agent: ${name}`,
  sshRequestedBy: (name) => `Requested by ${name}`,
  sshTarget: (name, endpoint) => `Host: ${name} (${endpoint})`,
  sshTimeout: (seconds) => `Time limit: ${seconds} s`,
  sshOpenToApprove:
    "The command is long or contains hidden characters. Review and allow it in AgentPier.",
  sshAllowOnce: "Allow once",
  sshDeny: "Deny",
  sshStates: {
    completed: (code) => `SSH command finished · exit code ${code}`,
    interactive: "SSH command finished in the interactive shell · no exit code",
    failed: "SSH command failed; review in AgentPier",
    declined: "SSH command denied",
    expired: "Approval expired; the command did not run",
    cancelled: "Approval cancelled; the access changed",
    unknown: "Outcome unknown; review in AgentPier",
  },
  sshTimedOut: "timed out",
  sshTruncated: "output truncated",
  sftpApproval: "SFTP operation awaiting approval",
  sftpOperation: (operation) => `Operation: ${operation}`,
  sftpOperations: {
    upload: "Upload",
    download: "Download",
    sync: "Sync",
    mkdir: "Create folder",
    rename: "Rename",
    delete: "Delete",
  },
  sftpRemotePath: (path) => `Path on the server: ${path}`,
  sftpToPath: (path) => `New path: ${path}`,
  sftpLocalPath: (place, path) => `Local: ${place} · ${path}`,
  sftpWorkspace: "workspace",
  sftpCounts: (created, changed, deleted) =>
    `New: ${created} · Changed: ${changed} · Deleted: ${deleted}`,
  sftpSize: (size) => `Size: ${size}`,
  sftpOverwrites: (count) => `Overwrites: ${count}`,
  sftpLists: {
    create: "New",
    update: "Changed",
    delete: "Deleted",
    deleteDirs: "Deleted folders",
  },
  sftpOpenToApprove:
    "The plan is long or contains hidden characters. Review and allow it in AgentPier.",
  sftpAllowOnce: "Allow once",
  sftpAllowAlways: "Always allow",
  sftpDeny: "Deny",
  sftpStates: {
    completed: "SFTP operation completed",
    failed: "SFTP operation failed; check it in AgentPier",
    cancelled: "SFTP operation cancelled; the access changed",
    declined: "SFTP operation denied",
    expired: "Approval expired; the operation did not run",
    unknown: "Outcome unknown; review in AgentPier",
  },
  execAllowlistPrograms: (programs) =>
    `Now always allowed for this agent, each with any arguments: ${programs}. Some programs can run other commands through their arguments, such as git hooks or aliases; "Always allow" covers that too. You can delete the entries in the agent settings.`,
  execAllowlistSkipped: (reason) =>
    `The command was allowed once: ${reason}. The agent will ask again next time.`,
  execAllowlistRemembered: (reason) =>
    `Now always allowed for this agent, but only this exact command: ${reason}. Any other command still asks. You can delete it in the agent settings.`,
  execAllowlistFailed:
    "The command was allowed once, but AgentPier could not add it to the allowlist. The agent will ask again next time.",

  heartbeatMemoryRequired:
    "Check-ins need memory. Switch on “Remember information” first, or switch check-ins off with it.",
  dreamingMemoryConfirm:
    "Dreaming needs memory: these agents do not remember information yet. Confirm to switch it on for all of them.",
  dreamingMemoryRequired:
    "While dreaming is on, a permanent agent that dreams keeps its memory. Switch dreaming off under Agents › Runtime to turn it off here.",
  dreamingAgentsBusy: "These agents are working right now. Try again when they are done.",
  heartbeatPrefix: "Check-in:",
  reminderChannelRequired:
    "To also send to Telegram, connect a Telegram chat to this agent first.",
  reminderTelegramUnavailable:
    "Telegram delivery is not available to you on this agent; results still reach your chat with a push notification.",
  reminderTimezoneRequired:
    "Give the reminder time with a time zone offset, for example 2026-10-09T09:00:00+02:00.",
  routineWritesOwnerOnly:
    "Ask the owner to switch May write for this routine in the agent settings.",
  routineReviewRequired:
    "It is unclear whether this routine was created. Review it in the agent settings before trying again.",
  reminderReviewRequired:
    "It is unclear whether this reminder was created. Review it in the agent settings before trying again.",
  reminderFailed: "A reminder could not run. Check its history in Agent Settings.",
  hooks: {
    failed: (name) =>
      `The hook ${name} could not run. Check its events in the agent's chat.`,
    approvalTimedOut: (name, minutes) =>
      `The hook ${name} waited for your approval and ran out of time after ${minutes} minutes. The command did not run.`,
    proposalApproval: (agent, name, sender) =>
      `Hook proposal awaiting approval: ${agent} wants a hook ${name} that ${sender} sends events to.`,
    proposalName: (name, sender) => `Hook ${name} from ${sender}`,
    proposalReason: "Reason:",
    proposalInstruction: "Instruction for each event:",
    proposalRights: (labels) => `Rights: ${labels}`,
    proposalNoRights: "Rights: none (only the event area in the chat)",
    proposalWarning:
      "Every event wakes the agent unattended, and its content can steer the agent into using these rights. You can change the rights in AgentPier before approving.",
    proposalApprove: "Create hook",
    proposalSecret:
      "The hook has no secret yet: create it on the hook's page in AgentPier in the browser. Telegram never shows it.",
    proposalStates: {
      completed: "Hook created",
      declined: "Hook proposal declined",
      expired: "The hook proposal expired",
      failed:
        "Hook not created: the agent no longer holds a proposed right, or hooks are off for it",
    },
    rights: {
      notify: "notify you",
      telegram: "also in Telegram",
      research: "web research",
      coding: "start coding tasks",
      memory: "write memory",
      mcp: "MCP servers",
      shell: (level) => `⚠ shell (${level})`,
      ssh: (count) => `⚠ SSH: ${count === 1 ? "1 host" : `${count} hosts`}`,
      folders: (count) => `project folders: ${count}`,
    },
  },
  sshProposals: {
    approval: (agent, name) =>
      `SSH access proposal awaiting approval: ${agent} wants the SSH access ${name}.`,
    endpoint: (username, host, port) => `Login: ${username}@${host}, port ${port}`,
    project: (name) => `Project: ${name}`,
    purpose: "Purpose:",
    fingerprint: "Host key fingerprint (scanned, not verified):",
    verify:
      "Check this fingerprint against the server through a channel you trust (its console, your provider or an administrator) before you confirm. Confirming pins it as verified by you. AgentPier creates a managed key with mode With approval; choose another key or mode in AgentPier in the browser.",
    approve: "Confirm access",
    states: {
      completed: "SSH access created",
      declined: "SSH access proposal declined",
      expired: "The SSH access proposal expired",
      failed: "SSH access not created",
    },
    name: (name, username, host, port) => `${name}: ${username}@${host}:${port}`,
    publicKey:
      "Install this public key for the remote user (in ~/.ssh/authorized_keys) before the agent connects:",
    diagnostics: {
      HOST_KEY_CHANGED:
        "The host presented a different key than the one in the proposal. The agent has to propose the access again.",
      HOST_EXISTS: "This host, port and user are already an SSH access.",
      AGENT_UNAVAILABLE: "The agent can no longer hold SSH accesses.",
    },
  },
  teamResultNoText: (objective) =>
    `Team results for ${objective}. No text is available for the completed synthesis. Review the individual reports.`,
  teamReportUnavailable:
    "No textual report is available. Open the member chat for further details.",
  teamReportShortened: "Report shortened – the whole report is in the member’s chat.",
  teamResultStates: { completed: "Completed", failed: "Failed", cancelled: "Cancelled" },
  teamApproval: (objective, count) =>
    `Team approval: ${objective}\n${count} members. Approve or decline?`,
  memberGrants: {
    labels: {
      memory: "lead's memory (read-only)",
      reminders: "reminders",
      webSearch: "web search",
      webFetch: "web pages",
      browser: "browser",
      documents: "images",
      readPdfs: "PDFs",
      createImages: "creating images",
      allSkills: "all of the lead's skills",
      skills: (count) => `skills: ${count}`,
      shell: (level) => `⚠ shell (${level})`,
      ssh: "⚠ SSH on the lead's hosts",
      mcpServers: (count) => `MCP servers: ${count}`,
      projects: (count) => `project folders: ${count}`,
      github: (level) => `GitHub (${level})`,
    },
    githubLevels: { read: "read", write: "read and write" },
    levels: {
      approval: "with approval",
      review: "automatic review",
      full: "full access",
    },
    gets: (labels) => `Gets: ${labels}`,
    getsNothing: "Gets: no tools",
    promoted: (lead, member) =>
      `${lead} kept its team member ${member} as a permanent agent. It keeps its web tools, image reading, skills, MCP servers and reminders, and only its own memory, without its lead's; it gets no shell, SSH, project folder or GitHub access. You can review or archive it in its settings.`,
    proposalWarning:
      "⚠ Members marked ⚠ get shell or SSH, at most at the lead's level and on its hosts. They work unattended; content they read can steer them.",
    approval: (lead, member) =>
      `Team grant awaiting approval: ${lead} wants to give its member ${member} more access.`,
    warning:
      "The member works unattended, and content it reads can steer it into using this access.",
    approve: "Approve grant",
    states: {
      completed: "Grant approved and applied",
      declined: "Grant declined",
      expired: "The grant approval expired",
      failed: "Grant no longer possible; nothing changed",
      cancelled: "Grant withdrawn",
    },
  },
  teamMcpServers: (names) => `MCP servers: ${names}`,
  teamMcpStdio: (name) => `${name} (stdio, local command)`,
  teamMcpUnavailable:
    "MCP servers: the list cannot be read right now. Approve the team in AgentPier once it can be read.",
  teamApprove: "Approve team",
  teamDecline: "Decline team",
  teamApproved:
    "Team approved. Tasks are being scheduled; I will let you know when the team is working.",
  teamDeclined: "Team declined. No agents will be started for this proposal.",
  teamDecisionStale: "This proposal has already been decided or is no longer valid.",
  teamDecisionFailed: "The decision could not be saved. Try again in AgentPier.",
  telegramReplyUnavailable: "The answer has no text. Open AgentPier to view it.",
  telegramReplyIncomplete: "Reply shortened – the rest could not be sent.",
  telegramInputNeedsReview: "A message needs your attention in AgentPier.",
  telegramPaired: (name) =>
    `✅ Connected! From now on your messages here go to ${name}, and the replies come back to this chat.`,
  telegramPairedPlain:
    "✅ Connected! From now on your messages here go to the agent, and the replies come back to this chat.",
  telegramPrivateBot:
    "This bot is private and only answers the person it is paired with.",
  telegramMediaPartly: (parts) =>
    `Not everything reached the agent – ${parts}. The rest of the message was passed on.`,
  telegramMediaNothing: (parts) =>
    `This message could not be passed on to the agent – ${parts}. Text, voice messages, photos, videos and files (images, PDF, text) are supported.`,
  telegramMediaFile: (name) => `“${name}”`,
  telegramMediaLabels: {
    photo: "Photo",
    video: "Video",
    video_note: "Video message",
    animation: "GIF",
    document: "File",
    sticker: "Sticker",
    audio: "Audio file",
    contact: "Contact",
    location: "Location",
    venue: "Place",
    poll: "Poll",
    dice: "Dice",
    game: "Game",
    story: "Story",
    paid_media: "Paid media",
    other: "Content",
  },
  telegramMediaReasons: {
    kind: "not supported",
    type: "file type not supported",
    download: "could not be downloaded from Telegram",
    storage: "the agent's attachment folder is full",
    video: "videos are not available in this chat",
    failed: "could not be saved",
  },
  telegramMediaTooLarge: (mb) => `larger than ${mb} MB`,
  telegramMediaTooMany: (count, max) =>
    `${count} more ${count === 1 ? "file" : "files"}: at most ${max} per message`,
  telegramVoiceTooLong: (minutes) =>
    `Voice messages can be at most ${minutes} min long. Send a shorter one or type your message.`,
  telegramOpenInAgentPier: "Open in AgentPier",
  questionGone: "The agent no longer waits for this answer.",
  telegramQueueFull:
    "The queue is full. This message was not accepted; please try again later.",
  teamStartedBecause: (quote) => `Started because you wrote: “${quote}”`,
  teamStarted: (objective, count, total) =>
    `The team is working on: ${objective}\n${count} of ${total} agents are currently working. I will follow up with the results.`,
  teamResultFailed: (objective) =>
    `Team results for ${objective}. Synthesis failed or was cancelled. Review the individual reports.`,

  channelUnavailable: "The channel service is currently unavailable. Please try again.",
  channelWebhook:
    "This Telegram bot already uses a webhook. Disconnect its other integration first.",
  channelPolling: "Another service is using this Telegram bot. Stop it before resuming.",
  channelToken: "The Telegram bot token is invalid.",
  telegramBotInUse:
    "This Telegram bot is already in use: as your AgentPier bot or by another agent. Create a separate bot for each purpose.",
  skillUnavailable:
    "This skill is not available as a bundled OpenClaw skill, or a skill of the same name in the agent's folders would run in its place.",
  telegramSendersRuntime:
    "This agent's runtime cannot run its own Telegram bot for other people. Your own Telegram chat with it works.",
  telegramSendersShell:
    "An agent with its own Telegram bot for other people must not have shell access. Turn shell off or disconnect the bot first.",
  telegramSendersStdio:
    "This agent has a stdio MCP server, which runs commands on this computer. Remove it before you connect a bot for other people.",
  telegramSendersSsh:
    "An agent with its own Telegram bot for other people must not have SSH accesses. Remove the SSH accesses or disconnect the bot first.",
  telegramSendersGithub:
    "An agent with its own Telegram bot for other people cannot have GitHub access. Remove the GitHub access or disconnect the bot first.",
  telegramSendersSecrets:
    "An agent with its own Telegram bot for other people cannot have secrets. Remove the secrets or disconnect the bot first.",
  secretUnavailable: "This secret no longer exists. Reload the page and choose again.",
  githubFromLead: "A task-bound team member gets GitHub only from its lead agent.",
  githubProfileUnavailable:
    "This GitHub token profile no longer exists. Choose another one under Connections › GitHub connections.",
  sshNotGranted: "This SSH access is not granted to the agent.",
  sshHostUnavailable:
    "This SSH access is unavailable: it was removed, or OpenSSH is missing.",
  sshRoutineNotTrusted: "In routines only SSH accesses marked “Trusted” run.",
  sshOriginRefused: "SSH is not allowed in this turn.",
  sshBusy: "An SSH command is already running for this agent.",
  sshApprovalLimit: "Three SSH commands of this agent already wait for your approval.",
  sshRevoked: "The SSH access changed; the command was stopped.",
  sshHostType:
    "This access does not fit the action: SFTP accesses take only file actions, SSH accesses only commands.",
  sshConsoleControl:
    "This host runs commands in its interactive console; a command may contain only plain lines, no control characters.",
  sftpApprovalLimit:
    "Three file operations of this agent already wait for your approval.",
  sftpRoutineDelete: "Routines may never delete files on SFTP accesses.",
  sftpWorkspaceRefused:
    "SFTP never transfers the agent's prompt files, skills, .agents or attachments in its workspace, and never downloads or syncs a folder into the workspace itself; a single file with another name may land there.",
  projectFolderNotGranted: "This project folder is not granted to the agent.",
  projectFolderReadOnly: "The agent may only read this project folder.",
  projectRoutineReadOnly:
    "This routine may only read project folders: switch on “May write” in its details to let it change files.",
  projectWriteUnavailable:
    "Changes in project folders are possible only once the agent runtime's tool guard is confirmed.",
  projectPathRefused:
    "This path is not allowed: it must stay inside the project folder; .git, links leading out and AgentPier's own data are locked.",
  projectToolConfigLocked:
    "Agents of users may not change tool configuration or CLI instructions in project folders (such as .claude, opencode.json, .mcp.json, .envrc or AGENTS.md).",
  projectFileUnsuitable:
    "This file is too large, binary or not a regular file for this action.",
  projectImageUnsuitable: "This file is not a PNG, JPEG, GIF or WebP image up to 6 MiB.",
  projectImagesOff: "Read images is not switched on for this agent.",
  projectImageModel: "This agent's model cannot read images.",
  projectEditNoMatch: "The text to replace does not occur exactly once in the file.",
  projectFileEncoding:
    "This file is not valid UTF-8; it is not changed so that no characters are lost.",
  projectWriteTooLarge: "One write may hold at most 64 KiB.",
  memberRequestOpenTask:
    "This member already has an open task. Wait for its result or cancel it first.",
  agentGroupNameTaken: "An agent group already has this name.",
  agentGroupLimit: "You can create up to 100 agent groups.",
  agentGroupRootOnly:
    "Only active, independent agents can be assigned to a group. Team members stay with their lead.",
  memberGroupNotFound: "This group does not exist (any more).",
  memberGroupName: "Give the group a name of at most 60 characters.",
  memberGroupNameTaken: "This lead agent already has a group of that name.",
  memberGroupLimit: "A lead agent can have at most 20 groups.",
  memberGroupNotPermanent: "Only permanent members can be put into groups.",
  memberGroupEmpty:
    "This group has no members. Put members into it first or give the task to a single member.",
  memberGroupOpenTask:
    "A member of this group already has an open task. Wait for its result or cancel it first.",
  memberRequestNotFinished: "Only finished temporary members can be archived.",
  peerRequestTurn:
    "A member cannot ask, task or report to other members in a turn of forwarded or member content.",
  agentLoopLimit:
    "The agent started too many team, routine, project or SSH proposal actions in a short time and was stopped so that no loop runs away.",
  peerRequestOpen:
    "A request between these members is already open, or the member already works on a task.",
  memberReportTooLong:
    "A report to the lead agent may be at most 32,768 characters long.",
  memberRequestUnavailable: "This member has no chat yet and cannot answer.",
  memberTemplate: (name) => `Template: ${name} (Agency agents)`,
  memberTemplateWarned: (findings) =>
    `The scan found: ${findings}. Review the template before approving.`,
  // The skill scan's rules (skill-scan.js), as the browser names them.
  scanRules: {
    "download-exec": "Downloads code and runs it",
    "credential-exfiltration": "Reads credentials and sends data",
    "bidi-control": "Invisible text direction controls",
    "unicode-tag": "Invisible Unicode tag characters",
    "invisible-character": "Invisible characters",
    "prompt-injection": "Phrasing that tries to replace instructions",
    "encoded-blob": "Long encoded data block",
    "executable-file": "Executable file",
    "binary-executable": "Executable program (binary)",
  },
  templateNotFound: "This Agency agent is not in the catalog.",
  templateBlocked: "The scan blocked this Agency agent.",
  templateTooLarge: "This Agency agent is too long to use as a template.",
  templateUnavailable: "Agency templates are not available right now.",
  memberRequestNoReply: (member) =>
    `${member} answered, but the agent's summary has no text. Check the chat.`,
  telegramSendersArchive:
    "Disconnect the agent's own Telegram bot before you archive it.",
  leadHasMembers: "This lead has temporary team members. Archive them with it.",
  userAgentUserGone:
    "The person this agent served no longer exists. It cannot be restored; delete it permanently instead.",
  agentNotArchived: "Archive the agent before you delete it permanently.",
  agentDeleteName: "Type the agent's name exactly to delete it.",
  agentDeleteBusy:
    "The agent is still running a request or applying its settings. Try again once it is done.",
  agentDeleteMembers: "This lead still has permanent team members. Delete them first.",
  agentDeleteService:
    "The agent service must be running to delete an agent. Start it and try again.",
  telegramSendersRestartRequired:
    "This Telegram change restarts the agents' Gateway; confirm the restart.",

  teamMcpServersUnavailable:
    "The MCP server list of this team cannot be read right now. Try again later.",
  teamShareAccessOnly:
    "A lead agent can share only project folders, Read images, its own skills, coding projects and MCP servers with a permanent member.",
  teamGrantNotHeld:
    "A lead agent can only give a team member what it holds itself; shell and SSH only with the setting “Team members may use shell and SSH”.",
  goalOwnerOnly: "This needs your own message; a goal continuation cannot do it.",
  goalUnavailable: "Goals are only available in your own chats with this agent.",
  goalNotOpen: "This chat has no open goal.",
  leadRoutineNotPermanent:
    "Routines can only be set up on permanent members; temporary members work only on their task.",
  leadRoutineMemberOff: "This member has routines switched off.",
  teamGrantMemberEnded:
    "Tools and access can only be granted to a running task-bound member of the agent's own team.",
  teamMcpServerNotBound:
    "A proposed team member names an MCP server that is not bound to the lead agent.",
  attachmentTooLarge: "This file is larger than 10 MB.",
  attachmentUnsupported:
    "This file type is not supported. You can attach images (JPEG, PNG, WebP, GIF, HEIC), videos (MP4, MOV, WebM), PDF and text files.",
  videoTooLarge: "Videos can be at most 200 MB.",
  videoUploadsBusy:
    "This agent is already receiving three videos. Wait until one has finished.",
  videoUploadOffset: "The upload was interrupted. It continues where it stopped.",
  attachmentTooMany: "Too many attachments. A message can hold at most 5 files.",
  attachmentNotFound: "This attachment is no longer available. Add the file again.",
  attachmentStorageFull:
    "This agent's attachment folder is full. Ask the agent to delete older files in attachments/, or clear them under the agent's Overview › Chat attachments.",
  attachmentStorageUnsafe:
    "The attachment folder in this agent's workspace is unsafe. Check that attachments/ is a normal folder, or clear it under the agent's Overview › Chat attachments.",
  attachmentRateLimited: "Too many attachments in a short time. Wait a moment.",
  shareNotFound: "There is no file at this path in the agent's workspace.",
  shareOutside:
    "Agents can only share regular files from their own workspace, without symbolic or hard links.",
  shareTooLarge: "Shared files are limited to 25 MB.",
  shareEmpty: "This file is empty.",
  browserUploadNoBrowser:
    "This agent may not use a browser, so AgentPier prepares no file for uploading.",
  browserUploadTooLarge: "A file for a browser upload may be at most 8 GiB.",
  browserUploadSpace:
    "There is not enough free disk space, or AgentPier already holds as many prepared browser uploads as allowed.",
  browserUploadSlow: "Copying this file for the browser took too long and was cancelled.",
  invalid: "Invalid agent input.",
  turnUnconfirmed: "The start of this reply is not confirmed yet. Try again in a moment.",
  hookRightExceeds:
    "A hook cannot hold more than its agent: the agent does not have this right.",
  hookUnavailable:
    "Hooks are only available for your own agents and permanent team members with “Allow reminders and routines” switched on.",
  sshProposalUnavailable:
    "SSH access proposals are only available for your own agents and permanent team members without a Telegram bot for other people.",
  sshProposalInvalid:
    "Give a host name or IP address, a port from 1 to 65535 and a remote user name of letters, digits, _ . and -.",
  sshProposalExists: "This host, port and user are already an SSH access.",
  sshProposalScanFailed: "The host key could not be read from this host.",
  sshProposalProject: "This project does not exist.",
  sshProposalKey: "Choose a key of the proposal's project, or a new managed key.",
  runtimeUnknown: (runtime) =>
    `The runtime “${runtime}” is not available in this AgentPier.`,
  hermesUnavailable:
    "Hermes Agent is not ready. Switch Hermes on under Agents › Runtime and wait until it is installed.",
  memoryTooLarge: (name, limit) =>
    `${name} is too long: Hermes allows at most ${limit} characters. Shorten or remove entries.`,
  modelAccountRuntime:
    "OpenClaw still holds this ChatGPT login. Move it to AgentPier under Connections › Model access to use it with a Hermes agent.",
  shellEveryCommandUnsupported:
    "“Every command” exists only for Hermes agents; on OpenClaw “With approval” already asks before every command.",
  shellLevelUnsupported:
    "This agent's runtime does not offer this shell level. “Automatic review” exists only for OpenClaw agents.",
  notFound: "Agent or conversation not found.",
  pipelineAccessChanged:
    "The pipeline or one of its profiles changed since access was granted. Review the current settings and save project and pipeline access again for the granting agent; for shared access, this is the lead. Then request a new coding task.",
  conflict: "The data has changed. Please reload.",
  capacity: "The team size exceeds this host's capacity. Choose a smaller value.",
  hostCapacity:
    "At least one agent team is larger than this value. Choose a larger capacity or reduce the team size.",
  unavailable: "The agent service is not ready. Check runtime settings.",
  agentLoading:
    "The agent service did not load the agent in time. Try again in a moment.",
  agentDegraded:
    "This agent couldn't start in the agent service. Restart the agent service to bring it back.",
  provider: "This model connection is not available for agents.",
  uncertain:
    "The outcome of this request is still unknown. Check the history before trying again.",
  queuedTooLong: "The queued message has no room for more text. Edit it first.",
  queuedSending: "The queued message is being sent right now.",
  queuedAttachment: "This attachment belongs to a queued message.",
  queuedFailed: "The queued message was not sent. Edit it first.",
  queuedExpired: "The queued message was older than a day and was not sent anymore.",
  chatArchived: "This chat is archived and read-only. Restore it to write in it again.",
  chatMain:
    "The main chat stays: reminders, routines, check-ins and Telegram write into it.",
  chatBusy:
    "The agent is working in this chat or a message is waiting. Try again afterwards.",
  chatCommand: "This command is not available here. Start a new chat instead.",
  chatCommandQueued:
    "/new and /name do not wait for the agent. Send them once it is done.",
  chatConfirm: "Confirm that this chat is deleted with its history.",
  chatCompactNothing:
    "The history cannot be summarised any further right now. Start a new chat for a new topic.",
  chatCompactFailed: "The history could not be summarised. Try again later.",
  chatHintFailed: "The hint could not be hidden right now. Try again later.",
  queuedArchived: "This agent is archived and takes no more messages.",
  active: "A request is still running. Wait for its result or stop it first.",
  configBusy:
    "The runtime is not accepting configuration changes right now. Try again in a minute.",
  updateBlocked:
    "Open work blocks the update. The runtime page lists what is still open.",
  updatePrepareFailed:
    "The runtime could not be prepared for the update. The active version is kept; try again shortly.",
  disabled: "Agents are turned off. Turn them on under Agents › Runtime.",
  storageUnsafe:
    "The agent storage folder is unsafe. Check its owner and links in the data directory.",
  restartRequired:
    "Agents use this connection. Changing it restarts their Gateway; confirm the restart.",
  webToolsRestartRequired:
    "This web tool change restarts the agents' Gateway; confirm the restart.",
  advancedRestartRequired:
    "This setting takes effect only after the agent service restarts; confirm the restart.",
  advancedSettingUnavailable:
    "This setting is not available with the installed agent runtime.",
  shellConfirmationRequired:
    "With shell access the agent runs commands as your user account on this computer, including outside its workspace. Confirm the warning to turn access on.",
  shellReviewConfirmationRequired:
    "With automatic review a model, not you, decides which commands run without asking. Confirm this explicitly.",
  shellFullConfirmationRequired:
    "With full shell access the agent runs every command without asking. Confirm this explicitly.",
  modelsRateLimited: "Too many model list refreshes. Please try again in a minute.",
  allowlistEntryNotFound:
    "This entry is no longer on the list of allowed commands. Please reload.",
  browserUnavailable:
    "There is no browser profile for this agent right now. Restart the agent service or try again later.",
  browserVisibleLimit:
    "Three visible agent browsers are already running. Wait until one is free and try again.",
  userAgentLocked: "Locked for agents of users.",
  updateRolledBack:
    "The new version could not be activated. The previous version and its data were restored; you can activate again.",
  updateRecoveryPending:
    "An agent runtime update still has to be finished, so agents take no requests for now. Choose “Continue recovery” under Agents › Runtime › OpenClaw updates.",
};
