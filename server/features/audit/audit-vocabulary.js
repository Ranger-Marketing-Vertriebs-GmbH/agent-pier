// The resources and verbs an audit action may name (`<resource>.<verb>`).
export const resources = new Set([
  "assistant",
  "artifact",
  "ssh",
  // SFTP transfers and writes on an SSH catalog host (resourceType "ssh").
  "sftp",
  "secret",
  "mcp",
  "account",
  "provider",
  "repository",
  "project",
  "session",
  "request",
  "pipeline",
  "profile",
  "memory",
  "extension",
  "plugin",
  "setting",
  "backup",
  "restore",
  "release",
  "notification",
  "diagnostic",
  "tool",
  // MCP package installs of an MCP server (resourceType "mcp", the server's id).
  "package",
  // Live dictation in the composers: that it was used and for how long, never audio.
  "speech",
  // Restricted users' accounts (audit-actor.js).
  "user",
  // Data directory cleanups in System status (audit-storage-details.js).
  "storage",
  // Agents' email accounts and their sends (audit-mail-details.js).
  "mail",
  // Session and agent previews: open, close, expiry (audit-preview-details.js).
  "preview",
  // Android devices: created, reset, deleted, and a phone added or forgotten
  // (audit-device-details.js). Their SDK is the tool `android-devices`.
  "device",
  // Paired computers that offer phones (device-bridge-wiring.js): paired, re-paired
  // (replaced), unpaired and asked by the owner to update, by the bridge's id only.
  "device-bridge",
  // Session browsers: created, updated (which settings), reset, deleted, by id only
  // (audit-browser-details.js).
  "browser",
  // Sign-ins at the workspace: sign-in, failed sign-in, lockout, sign-out and the
  // owner's setup (audit-login-details.js).
  "login",
]);
export const verbs = new Set([
  "revoked",
  "denied",
  "created",
  "updated",
  "deleted",
  // A phone of a device bridge the owner removed: its record goes, the phone stays.
  "forgotten",
  // A phone of a device bridge the owner offered as a device (device-service.js).
  "added",
  "started",
  "ended",
  "stopped",
  "failed",
  "completed",
  "answered",
  "expired",
  "handed-off",
  // A CLI hook refused a chat message (audit-agent-session-details.js).
  "hook-blocked",
  "staged",
  "activated",
  "rolled-back",
  "subscribed",
  "unsubscribed",
  "tested",
  "installed",
  "cancelled",
  "accepted",
  "overridden",
  "retried",
  "reconciled",
  "archived",
  "restored",
  "sent",
  // A session asked or told an agent something (audit-session-talk-details.js).
  "asked",
  "told",
  "refreshed",
  "inspected",
  "reinstalled",
  "detached",
  "executed",
  // An agent's proposal waiting for the owner (agent-ssh-proposals.js).
  "proposed",
  // A session prompt an agent handed to the owner (coding-sessions/).
  "escalated",
  // An agent saved a mail attachment (audit-mail-details.js).
  "downloaded",
  // A session's SSH agent signed a login to a granted host (ssh-agent-audit.js).
  "connected",
  // The owner's Restart main chat (main-chat-restart.js, audit-restart-details.js).
  "main-chat-restarted",
  // Memory entries moved to and back from the archive (memory-archive.js,
  // audit-memory-archive-details.js).
  "memory-archived",
  "memory-restored",
  // A note the owner saved or deleted on the memory page, or a user deleted from their
  // agent, by file name only.
  "memory-saved",
  "memory-deleted",
  // An Android device returned to its factory state (device-service.js).
  "reset",
  // A device bridge paired, re-paired under a new token, or unpaired.
  "paired",
  "replaced",
  "unpaired",
  // The owner asked a device bridge to update now.
  "update-requested",
  // The owner turned simulator apps on or off on a Mac from AgentPier.
  "simulator-apps-allowed",
  "simulator-apps-blocked",
  // The owner chose or cleared the Apple team that signs for a Mac's iPhones.
  "ios-team-set",
  "ios-team-cleared",
]);
