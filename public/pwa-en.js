/* global self */
// English notification texts; public/pwa-de.js has the same keys.
self.agentPierNotificationCopyEn = {
  kinds: {
    permission: {
      title: "AgentPier: Approval required",
      body: "A session is waiting for your decision.",
      name: "Approval required",
    },
    question: {
      title: "AgentPier: Question",
      body: "A session is waiting for your answer.",
      name: "Question",
    },
    "session-completed": {
      title: "AgentPier: Response ready",
      body: "Open AgentPier to see the latest progress.",
      name: "Response ready",
    },
    "session-waiting": {
      title: "AgentPier: Session waiting",
      body: "A session is waiting for you in the terminal.",
      name: "Waiting in the terminal",
    },
    "session-ended": {
      title: "AgentPier: Session ended",
      body: "Open AgentPier to see the status.",
      name: "Session ended",
    },
    "pipeline-gate": {
      title: "AgentPier: Pipeline waiting",
      body: "A pipeline is waiting for your decision.",
      name: "Pipeline waiting",
    },
    "pipeline-completed": {
      title: "AgentPier: Pipeline completed",
      body: "Open AgentPier to see the result.",
      name: "Pipeline completed",
    },
    "pipeline-failed": {
      title: "AgentPier: Pipeline failed",
      body: "Open AgentPier to see what failed.",
      name: "Pipeline failed",
    },
    "agent-approval": {
      title: "AgentPier: Approval required",
      body: "An agent is waiting for your decision.",
      name: "Approval required",
    },
    "agent-checkin": {
      title: "AgentPier: Agent check-in",
      body: "An agent has something for you. Open the agent's chat.",
      name: "Check-in",
    },
    "agent-routine": {
      title: "AgentPier: Routine or hook result",
      body: "A routine or hook has written in an agent's chat.",
      name: "Routine or hook result",
    },
    "agent-reminder": {
      title: "AgentPier: Reminder",
      body: "A reminder you asked an agent for is due. Open the agent's chat.",
      name: "Reminder",
    },
    "agent-hook-throttled": {
      title: "AgentPier: Hook limit reached",
      body: "A hook received more events this hour than it may wake its agent for. Further events are only recorded.",
      name: "Hook limit reached",
    },
    "agent-memory-review-failed": {
      title: "AgentPier: Memory not reviewed",
      body: "After the model switch, the agent's memory could not be reviewed. Check it on its memory page.",
      name: "Memory not reviewed",
    },
    "telegram-revocation": {
      title: "AgentPier: Telegram access still active",
      body: "A bot or person you removed could not be stopped. Restart the agent service.",
      name: "Telegram access still active",
    },
    "github-token": {
      title: "AgentPier: Check GitHub token",
      body: "A saved GitHub token is invalid, expired or expires soon.",
      name: "Check GitHub token",
    },
    "disk-space": {
      title: "AgentPier: Disk space is low",
      body: "Less than 10% is free on the drive that holds AgentPier's data.",
      name: "Disk space is low",
    },
    "session-limited": {
      title: "AgentPier: Usage limit reached",
      body: "A session's CLI reached its rate limit or usage quota.",
      name: "Usage limit reached",
    },
    "session-resume-failed": {
      title: "AgentPier: Session not resumed",
      body: "A session could not be resumed automatically. Open it to start it again.",
      name: "Session not resumed",
    },
    "ticket-needs-owner": {
      title: "AgentPier: A ticket needs you",
      body: "A ticket sequence is waiting for you.",
      name: "Ticket needs you",
    },
    "ticket-rule-failed": {
      title: "AgentPier: A label rule needs attention",
      body: "A label rule of a project failed. Open the Tickets tab to see why.",
      name: "Label rule needs attention",
    },
    "schedule-failed": {
      title: "AgentPier: A schedule needs attention",
      body: "A schedule could not start its pipeline. Open the Schedules tab to see why.",
      name: "Schedule needs attention",
    },
    "craft-question": {
      title: "AgentPier: A rebuild needs you",
      body: "A Craft Anything rebuild is waiting for your answer or approval.",
      name: "Rebuild needs you",
    },
    "session-message": {
      title: "AgentPier: Message from a session",
      body: "A session has a message for you.",
      name: "Message from a session",
    },
    mod: {
      title: "AgentPier: Message from a mod",
      body: "A mod has a message for you.",
      name: "Message from a mod",
    },
    "update-available": {
      title: "AgentPier: Update available",
      body: "A new AgentPier version is available. Open the updates to install it.",
      name: "Update available",
    },
    "update-failed": {
      title: "AgentPier: Update failed",
      body: "Installing, activating or rolling back an AgentPier version failed.",
      name: "Update failed",
    },
    test: {
      title: "AgentPier: Test notification",
      body: "Notifications are reaching this device.",
      name: "Test notification",
    },
  },
  // A kind newer than the installed service worker.
  unknown: {
    title: "AgentPier",
    body: "Something needs your attention. Open AgentPier.",
  },
  // What an agent asks to approve.
  subjects: {
    exec: "Shell command",
    ssh: "SSH command",
    coding: "Coding task",
    codingSession: "Coding session",
    memory: "Memory entry",
    grant: "Member permission",
    hook: "Hook proposal",
    sshAccess: "SSH access proposal",
    team: "Team proposal",
    sftp: "SFTP transfer",
    mail: "Email to send",
    question: "Question",
  },
  // What a subject waits for when it is no decision.
  subjectBodies: {
    question: "An agent is waiting for your answer.",
  },
  tools: {
    claude: "Claude Code",
    codex: "Codex",
    opencode: "OpenCode",
  },
  quote: (text) => `“${text}”`,
  // A session message's title (session-message), always marked as a message.
  message: (title) => `Message: ${title}`,
  // A CLI approval at "with names": the tool that asks.
  toolRequest: (name) => `A session wants to use ${name}.`,
  // Buttons on an approval where the platform shows them; never "always".
  actions: { allow: "Allow once", deny: "Deny" },
};
