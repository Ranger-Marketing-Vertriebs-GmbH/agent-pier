import { assistants } from "./de/assistants.js";
import { agentProjects } from "./de/agent-projects.js";
import { agentPinboard } from "./de/agent-pinboard.js";
import { agentCards } from "./de/agent-cards.js";
import { agentQuestions } from "./de/agent-questions.js";
import { agentCodingSessions } from "./de/agent-coding-sessions.js";
import { accounts } from "./de/accounts.js";
import { agentbus } from "./de/agentbus.js";
import { artifacts } from "./de/artifacts.js";
import { previews } from "./de/previews.js";
import { projectDeletion } from "./de/project-deletion.js";
import { changes } from "./de/changes.js";
import { chat, chatAttachmentCopy } from "./de/chat.js";
import { chatDeliveryCopy } from "./de/chat-delivery.js";
import { common } from "./de/common.js";
import { extensions } from "./de/extensions.js";
import { filesCopy } from "./de/files.js";
import { http } from "./de/http.js";
import { loginMessages } from "./de/login.js";
import { models } from "./de/models.js";
import { plugins } from "./de/plugins.js";
import { releaseCopy } from "./de/releases.js";
import { repositories } from "./de/repositories.js";
import { requestCopy } from "./de/requests.js";
import { sessions } from "./de/sessions.js";
import { settings } from "./de/settings.js";
import { secrets } from "./de/secrets.js";
import { mail } from "./de/mail.js";
import { ssh } from "./de/ssh.js";
import { tools } from "./de/tools.js";
import { sessionInput } from "./de/session-input.js";
import { sessionReload } from "./de/session-reload.js";
import { sessionTransfer } from "./de/session-transfer.js";
import { cliProfiles } from "./de/cli-profiles.js";
import { pipelines } from "./de/pipelines.js";
import { pipelineQueue } from "./de/pipeline-queue.js";
import { pipelineSchedules } from "./de/pipeline-schedules.js";
import { projectGroups } from "./de/project-groups.js";
import { views } from "./de/views.js";
import { mods } from "./de/mods.js";
import { pipelineProfiles } from "./de/pipeline-profiles.js";
import { pipelineGraph } from "./de/pipeline-graph.js";
import { pipelineWorkspaces } from "./de/pipeline-workspaces.js";
import { agency } from "./de/agency.js";
import { operations } from "./de/operations.js";
import { backups } from "./de/backups.js";
import { mcp } from "./de/mcp.js";
import { mcpServers } from "./de/mcp-servers.js";
import { mcpPackages } from "./de/mcp-packages.js";
import { mcpDirectory } from "./de/mcp-directory.js";
import { memory } from "./de/memory.js";
import { providers } from "./de/providers.js";
import { notifications } from "./de/notifications.js";
import { audit } from "./de/audit.js";
import { users } from "./de/users.js";
import { runtimeOptions } from "./de/runtime-options.js";
import { storageCleanup } from "./de/storage-cleanup.js";
import { rea } from "./de/rea.js";
import { craft } from "./de/craft.js";
import { autopilot } from "./de/autopilot.js";
import { tickets } from "./de/tickets.js";

// Browser-visible German server messages; top-level names are the stable key prefix.
// Operator script output (de/scripts.js) is terminal-only and stays out on purpose.
export const germanServerMessages = Object.freeze({
  assistants,
  agentCodingSessions,
  agentProjects,
  agentPinboard,
  agentCards,
  agentQuestions,
  sessionInput,
  sessionReload,
  sessionTransfer,
  cliProfiles,
  pipelines,
  pipelineQueue,
  pipelineSchedules,
  projectGroups,
  views,
  mods,
  pipelineProfiles,
  pipelineGraph,
  pipelineWorkspaces,
  agency,
  operations,
  backups,
  mcp,
  mcpServers,
  mcpPackages,
  mcpDirectory,
  memory,
  providers,
  notifications,
  audit,
  users,
  runtimeOptions,
  storageCleanup,
  rea,
  craft,
  tickets,
  autopilot,
  accounts,
  agentbus,
  artifacts,
  previews,
  projectDeletion,
  changes,
  chat,
  common,
  extensions,
  http,
  models,
  plugins,
  repositories,
  sessions,
  secrets,
  settings,
  mail,
  ssh,
  tools,
  requests: requestCopy,
  chatAttachments: chatAttachmentCopy,
  chatDelivery: chatDeliveryCopy,
  files: filesCopy,
  login: loginMessages,
  releases: releaseCopy,
});
