import { orderError } from "../autopilot/order-error.js";
import { isCodingCli } from "../clis/catalog.js";
import { autopilotChanged } from "../autopilot/live-topics.js";
import { storedTokenBudget } from "../pipelines/run-budget.js";
import {
  artifactTools,
  artifactToolEntries,
  callArtifactTool,
} from "../artifacts/artifact-mcp.js";
import {
  previewTools,
  previewToolEntries,
  callPreviewTool,
} from "../previews/preview-mcp.js";
import { endpointModel } from "../providers/endpoint-config.js";
import { problem } from "../../lib/storage.js";
import { projectScope } from "../memory/project-scope.js";
import { toolSchemas } from "./tool-schemas.js";
import { callCraftTool, craftToolEntries, craftTools } from "../craft/craft-mcp-tools.js";
import {
  callTalkTool,
  talkToolEntries,
  talkTools,
} from "../session-talk/session-talk-mcp.js";
import { callDeviceTool, deviceToolEntries, deviceTools } from "../devices/device-mcp.js";
import {
  browserToolEntries,
  browserTools,
  callBrowserTool,
} from "../browsers/browser-mcp.js";
import { callNotifyTool, notifyToolEntries, notifyTools } from "./notify-tool.js";
import { callModTool, isModTool, modToolEntries } from "../mods/mod-session-tools.js";
import { SessionMessages } from "../notifications/session-messages.js";
import { StartRequests, orderGrantPrefix } from "./start-requests.js";
import { queueTools } from "./queue-tools.js";
import { serverMessages } from "../../lib/i18n/de.js";
import {
  requireScope,
  requireResource,
  requireProfile,
  requirePipeline,
  requireRun,
  visible,
  pageItems,
  runSummary,
} from "./tool-policy.js";

export class McpTools {
  /**
   * `scope` reads a project folder's current scope when a run starts (projectScope;
   * test fixtures pass one that skips Git for folders outside every work tree).
   */
  constructor(services, { scope = projectScope } = {}) {
    this.services = services;
    this.scope = scope;
    this.requests = new StartRequests(services.config.dataDir);
    // The latest start of each grant and request ID that has not settled yet.
    this.startsInFlight = new Map();
    // The notify tool's sender, with each session's rate limit (in memory).
    this.sessionMessages = new SessionMessages(services);
  }
  /**
   * Runs the starts of one grant and request ID one after another. A duplicate sent
   * while the first is still checked or launched waits for it and then replays its
   * reservation and run, instead of reserving the request ID a second time.
   */
  async serialStart(grantId, requestId, start) {
    const key = JSON.stringify([grantId, requestId]);
    const before = this.startsInFlight.get(key);
    const current = (before ? before.catch(() => {}) : Promise.resolve()).then(start);
    this.startsInFlight.set(key, current);
    try {
      return await current;
    } finally {
      if (this.startsInFlight.get(key) === current) this.startsInFlight.delete(key);
    }
  }
  list(grant, context) {
    // Native CLIs may cache this list at launch. Advertise the policy reader
    // alongside attachment so the same conversation can use it immediately.
    const sessionAccess = context?.sessionId && context.sessionId === grant.sessionId;
    const canAttach =
      sessionAccess &&
      grant.scopes.includes("runs:read") &&
      grant.scopes.includes("runs:start");
    return [
      ...Object.entries(toolSchemas).filter(
        ([name, tool]) =>
          grant.scopes.includes(tool.scope) &&
          (name !== "autopilot_attach" || canAttach) &&
          (name !== "autopilot_policy" ||
            canAttach ||
            (sessionAccess && grant.id.startsWith(orderGrantPrefix))),
      ),
      ...artifactToolEntries(grant, context),
      ...previewToolEntries(grant, context),
      ...craftToolEntries(grant, context, this.services),
      ...talkToolEntries(grant, context),
      ...notifyToolEntries(grant, context),
      ...deviceToolEntries(grant, context, this.services),
      ...browserToolEntries(grant, context, this.services),
      ...modToolEntries(grant, context, this.services),
    ];
  }
  async call(name, input, grant, resolveGrant, context) {
    if (Object.hasOwn(artifactTools, name)) {
      const execute = () =>
        callArtifactTool(
          this.services,
          name,
          input,
          resolveGrant ? resolveGrant() : grant,
          context,
        );
      return artifactTools[name].readOnly
        ? execute()
        : this.services.mutationBarrier.run(execute);
    }
    if (Object.hasOwn(previewTools, name)) {
      const execute = () => callPreviewTool(this.services, name, input, context);
      return previewTools[name].readOnly
        ? execute()
        : this.services.mutationBarrier.run(execute);
    }
    // The rebuild supervisor holds the mutation lease itself, only around its folder
    // and project changes: a start waits for Craft Anything for up to about 90 s.
    if (Object.hasOwn(craftTools, name))
      return callCraftTool(this.services, name, input, context);
    // Outside the mutation barrier like the rebuild tools: an ask holds its call for up
    // to about two minutes, which must not hold a snapshot back that long.
    if (Object.hasOwn(talkTools, name))
      return callTalkTool(this.services, name, input, context);
    // A push waits for its delivery and is in no backup.
    if (Object.hasOwn(notifyTools, name))
      return callNotifyTool(this.services, this.sessionMessages, name, input, context);
    // Outside the mutation barrier as well: a call may wait for a device to boot and
    // for a command on it, and devices are in no backup.
    if (Object.hasOwn(deviceTools, name))
      return callDeviceTool(this.services, name, input, context);
    // The same for browsers: a call may wait for a page to load, and browser profiles
    // are in no backup.
    if (Object.hasOwn(browserTools, name))
      return callBrowserTool(this.services, name, input, context);
    // Outside the mutation barrier too: a mod tool may take up to 60 s.
    if (isModTool(name)) return callModTool(this.services, name, input, context);
    const descriptor = toolSchemas[name];
    if (!descriptor || !Object.hasOwn(toolSchemas, name))
      throw problem("Unknown MCP tool.", 404);
    requireScope(grant, descriptor.scope);
    const result = descriptor.schema.safeParse(input);
    if (!result.success)
      throw problem("Invalid MCP tool arguments. Check the tool input schema.", 400);
    const execute = () => {
      const current = resolveGrant ? resolveGrant() : grant;
      requireScope(current, descriptor.scope);
      if (name === "autopilot_attach") {
        if (!context?.sessionId || context.sessionId !== current.sessionId)
          throw orderError("sessionUnavailable", 403);
        return this.attachOrder(result.data, current, resolveGrant);
      }
      return this.perform(name, result.data, current, resolveGrant);
    };
    return descriptor.readOnly ? execute() : this.services.mutationBarrier.run(execute);
  }
  async attachOrder(input, grant, resolveGrant) {
    const session = await this.services.sessions.get(grant.sessionId);
    if (
      session.status !== "running" ||
      !isCodingCli(session.tool) ||
      session.purpose ||
      session.imported ||
      session.pipeline
    )
      throw orderError("sessionUnavailable", 403);
    const project = await this.scope(session.cwd);
    if (project.kind !== "git") throw orderError("projectUnavailable");
    const authorize = () => {
      const current = resolveGrant ? resolveGrant() : grant;
      requireScope(current, "runs:start");
      requireScope(current, "runs:read");
      requireResource(current, "projectIds", project.id);
    };
    authorize();
    return this.services.autopilot.orders.attach(session, project.id, input, authorize);
  }
  audit(action, resourceType, resourceId, grant, projectId, extra = {}) {
    this.services.audit.append({
      action,
      resourceType,
      resourceId,
      source: "mcp",
      outcome: "success",
      ...(projectId ? { projectId } : {}),
      details: { grantId: grant.id, clientId: grant.clientId, ...extra },
    });
  }
  profile(id, grant) {
    const profile = this.services.pipelineDefinitions.getProfile(id);
    requireProfile(grant, profile);
    return profile;
  }
  pipeline(id, grant, executing = false) {
    const pipeline = this.services.pipelineDefinitions.getPipeline(id);
    requirePipeline(grant, pipeline, this.services.pipelineDefinitions, { executing });
    return pipeline;
  }
  run(id, grant) {
    const run = this.services.pipelines.get(id);
    requireRun(grant, run, this.requests.owner(id));
    return run;
  }
  summary(run, grant) {
    const endpoint = this.services.mcpAccess?.status().mcpUrl;
    const summary = runSummary(
      run,
      endpoint ? new URL(endpoint).origin : this.services.config.remoteUrl,
    );
    return { ...summary, ...this.requests.orderReceipt(grant, run.id) };
  }
  replayStart(grant, requestId, input) {
    const previous = this.requests.get(grant.id, requestId, input);
    if (previous) {
      let run;
      try {
        run = this.services.pipelines.get(previous.runId);
      } catch (error) {
        if (error.status !== 404) throw error;
        throw problem(
          "This start was interrupted before a run could be confirmed. Inspect AgentPier before submitting a new request ID.",
          409,
        );
      }
      requireRun(grant, run, previous);
      return { run: this.summary(run, grant), replayed: true };
    }
  }
  /**
   * The checks of a start, also for a queued one: the project and its identity, the
   * pipeline's profiles, runs:publish for a pull request and the budget bound. A
   * `replay` result for the request ID is returned as `previous` instead.
   */
  async authorizeStart(args, grant, resolveGrant, input, replay) {
    const { pipelineId, projectId, tokenBudget, requestId } = args;
    requireResource(grant, "projectIds", projectId);
    const previous = replay(grant, requestId, input);
    if (previous) return { previous };
    const project = this.services.memory.project(projectId);
    const currentProject = await this.scope(project.cwd);
    if (currentProject.id !== projectId)
      throw problem(
        "The registered project identity changed. Register and authorize the current project before starting a run.",
        409,
      );
    if (resolveGrant) grant = resolveGrant();
    requireScope(grant, "runs:start");
    requireResource(grant, "projectIds", projectId);
    const raced = replay(grant, requestId, input);
    if (raced) return { previous: raced };
    const pipeline = this.pipeline(pipelineId, grant, true);
    // Raising the owner's spending bound is a definition change: without
    // definitions:write a client may only tighten the pipeline's token budget.
    // A corrupt stored value counts as no budget, as at the engine's start.
    const pipelineBudget = storedTokenBudget(pipeline.tokenBudget, pipeline.id);
    if (
      tokenBudget !== undefined &&
      pipelineBudget !== null &&
      tokenBudget > pipelineBudget &&
      !grant.scopes?.includes("definitions:write")
    )
      throw problem(
        "Without definitions:write a run's token budget cannot exceed the pipeline's token budget.",
        403,
      );
    return { grant, project };
  }
  /** The grant that queued an item as it is now, with no more scopes than then. */
  queuedGrant({ grantId, scopes } = {}) {
    if (typeof grantId !== "string") return null;
    let grant;
    if (grantId.startsWith(orderGrantPrefix)) {
      const id = this.services.autopilot?.currentSessionId(
        grantId.slice(orderGrantPrefix.length),
      );
      grant = id && this.services.sessionMcp?.grantFor(id);
      if (grant?.id !== grantId) return null;
    } else
      grant = grantId.startsWith("session-")
        ? this.services.sessionMcp?.grantFor(grantId.slice("session-".length))
        : grantId.startsWith("assistant-")
          ? null
          : this.services.mcpAccess?.grant(grantId);
    if (!grant) return null;
    const allowed = Array.isArray(scopes) ? scopes : grant.scopes;
    return { ...grant, scopes: grant.scopes.filter((scope) => allowed.includes(scope)) };
  }
  /**
   * Re-checks a client's queued item right before the queue starts it: its grant must
   * still exist and allow starting this pipeline in this project, and a token budget
   * above the pipeline's current one is capped to it without definitions:write.
   * Returns the budget to start with.
   */
  queuedStart(item) {
    const queue = serverMessages.pipelineQueue;
    const grant = this.queuedGrant(item.source);
    if (!grant)
      throw Object.assign(problem(queue.grantRevoked, 403), {
        failReason: "grant-revoked",
      });
    if (grant.sessionId)
      this.services.autopilot?.assertStart(grant.sessionId, item.projectId);
    let pipeline;
    try {
      requireScope(grant, "runs:start");
      requireResource(grant, "projectIds", item.projectId);
      pipeline = this.pipeline(item.pipelineId, grant, true);
    } catch (error) {
      if (error.status !== 403) throw error;
      throw Object.assign(problem(queue.grantNarrowed, 403), {
        failReason: "grant-narrowed",
      });
    }
    // A corrupt stored value counts as no budget, as at the engine's start.
    const bound = storedTokenBudget(pipeline.tokenBudget, pipeline.id);
    if (
      item.tokenBudget !== null &&
      bound !== null &&
      item.tokenBudget > bound &&
      !grant.scopes.includes("definitions:write")
    )
      return { tokenBudget: bound };
    return { tokenBudget: item.tokenBudget };
  }
  reserveStart(grant, requestId, input) {
    if (grant.sessionId)
      this.services.autopilot?.assertStart(grant.sessionId, input.projectId);
    const receipt = this.requests.reserve(grant.id, requestId, input);
    if (grant.sessionId && grant.id.startsWith(orderGrantPrefix))
      autopilotChanged(this.services.live, input.projectId);
    return receipt;
  }
  start(args, grant, resolveGrant) {
    return this.serialStart(grant.id, args.requestId, () =>
      this.startOnce(args, grant, resolveGrant),
    );
  }
  async startOnce(args, grant, resolveGrant) {
    const { pipelineId, projectId, task, baseBranch, tokenBudget, requestId } = args;
    const input = {
      pipelineId,
      projectId,
      task,
      baseBranch: baseBranch || null,
      ...(tokenBudget !== undefined ? { tokenBudget } : {}),
    };
    const checked = await this.authorizeStart(args, grant, resolveGrant, input, (...a) =>
      this.replayStart(...a),
    );
    if (checked.previous) return checked.previous;
    ({ grant } = checked);
    const receipt = this.reserveStart(grant, requestId, input);
    const run = await this.services.pipelines.start(
      {
        pipelineId,
        cwd: checked.project.cwd,
        task,
        ...(baseBranch ? { baseBranch } : {}),
        ...(tokenBudget !== undefined ? { tokenBudget } : {}),
      },
      { id: receipt.runId, expectedProjectId: projectId },
    );
    // The budget the run spends against, and whether the start or the pipeline set it.
    this.audit("pipeline.started", "pipeline", run.id, grant, projectId, {
      tokenBudget: run.tokenBudget ?? null,
      tokenBudgetSource:
        tokenBudget !== undefined ? "start" : run.tokenBudget ? "pipeline" : null,
    });
    return { run: this.summary(run, grant), replayed: false };
  }
  async perform(name, args, grant, resolveGrant) {
    const {
      memory,
      accounts,
      providerConnections,
      providerCatalog,
      pipelineDefinitions: definitions,
      pipelines,
    } = this.services;
    switch (name) {
      case "autopilot_policy": {
        const policy =
          grant.sessionId &&
          grant.id.startsWith(orderGrantPrefix) &&
          this.services.autopilot?.sessionPolicy(grant.sessionId, grant.projectIds[0]);
        if (!policy || grant.id !== orderGrantPrefix + policy.orderId)
          throw problem(serverMessages.autopilot.executionUnavailable, 403);
        return policy;
      }
      case "projects_list":
        return pageItems(
          memory
            .projects()
            .projects.filter((p) => grant.projectIds.includes(p.id))
            .map(({ id, name, kind }) => ({ id, name, kind })),
          args,
        );
      case "accounts_list":
        return {
          ...pageItems(
            accounts
              .list()
              .filter((a) => grant.accountIds.includes(a.id) && a.tool !== "shell")
              .map(({ id, name, tool, kind, provider }) => ({
                id,
                name,
                tool,
                kind,
                ...(provider ? { provider } : {}),
              })),
            args,
          ),
          connections: providerConnections
            .list()
            .filter((c) => grant.connectionIds.includes(c.id))
            .map(({ id, name, providerId, tools }) => ({ id, name, providerId, tools })),
        };
      case "models_list": {
        requireResource(grant, "connectionIds", args.connectionId);
        const connection = providerConnections.get(args.connectionId);
        if (!connection.tools.includes(args.tool))
          throw problem("The provider connection does not support that CLI.", 400);
        if (
          !accounts
            .list()
            .some(
              (account) =>
                grant.accountIds.includes(account.id) && account.tool === args.tool,
            )
        )
          throw problem("No account for this CLI is authorized.", 403);
        const models =
          connection.providerId === "endpoint"
            ? connection.endpoint.models
                .filter((model) => model.contextTokens)
                .map((model) =>
                  endpointModel(connection.endpoint, model.modelId, args.tool),
                )
            : providerCatalog.list({
                providerId: connection.providerId,
                tool: args.tool,
              });
        return pageItems(
          models.map((model) => ({ ...model, name: model.label })),
          args,
        );
      }
      case "profiles_list":
        return pageItems(
          definitions
            .listProfiles()
            .filter((profile) => visible(() => requireProfile(grant, profile))),
          args,
        );
      case "profile_get":
        return { profile: this.profile(args.id, grant) };
      case "profile_save": {
        if (args.id) this.profile(args.id, grant);
        requireProfile(grant, args.profile);
        const profile = definitions.saveProfile(args.profile, args.id);
        this.audit(
          args.id ? "profile.updated" : "profile.created",
          "profile",
          profile.id,
          grant,
        );
        return { profile };
      }
      case "pipelines_list":
        return pageItems(
          definitions
            .listPipelines()
            .filter((pipeline) =>
              visible(() => requirePipeline(grant, pipeline, definitions)),
            ),
          args,
        );
      case "pipeline_get":
        return { pipeline: this.pipeline(args.id, grant) };
      case "pipeline_validate": {
        const graph = requirePipeline(grant, args.pipeline, definitions, {
          executing: true,
        });
        definitions.validateProfiles(graph);
        return { valid: true, graph };
      }
      case "pipeline_save": {
        if (args.id) this.pipeline(args.id, grant, true);
        requirePipeline(grant, args.pipeline, definitions, { executing: true });
        const pipeline = definitions.savePipeline(args.pipeline, args.id);
        this.audit(
          args.id ? "pipeline.updated" : "pipeline.created",
          "pipeline",
          pipeline.id,
          grant,
        );
        return { pipeline };
      }
      case "runs_list": {
        if (args.projectId) requireResource(grant, "projectIds", args.projectId);
        const runs = pipelines.store
          .all()
          .filter(
            (run) =>
              (!args.status || run.status === args.status) &&
              (!args.projectId || run.projectId === args.projectId) &&
              visible(() => requireRun(grant, run, this.requests.owner(run.id))),
          );
        return pageItems(
          runs.map((run) => this.summary(run, grant)),
          args,
        );
      }
      case "run_start":
        return this.start(args, grant, resolveGrant);
      case "run_get":
        return { run: this.summary(this.run(args.runId, grant), grant) };
      case "run_cancel": {
        this.run(args.runId, grant);
        if (!grant.allResources && this.requests.owner(args.runId)?.grantId !== grant.id)
          throw problem("This grant did not start that run.", 403);
        const run = await pipelines.cancel(args.runId);
        this.audit("pipeline.cancelled", "pipeline", run.id, grant, run.projectId);
        return { run: this.summary(run, grant) };
      }
      case "queue_add":
      case "queue_list":
      case "queue_remove":
        return queueTools[name](this, args, grant, resolveGrant);
      case "run_artifacts":
        this.run(args.runId, grant);
        return pipelines.artifacts(args.runId, args.nodeId);
      case "run_artifact":
        this.run(args.runId, grant);
        return pipelines.artifact(args.runId, args.nodeId, args.path);
      case "run_diff":
        this.run(args.runId, grant);
        return pipelines.diff(args.runId, args.nodeId);
      case "run_verification_logs":
        this.run(args.runId, grant);
        return pipelines.verifyLogs(args.runId, args.nodeId, args.stepIndex);
      default:
        throw problem("Unknown MCP tool.", 404);
    }
  }
  close() {
    this.requests.close();
  }
}
