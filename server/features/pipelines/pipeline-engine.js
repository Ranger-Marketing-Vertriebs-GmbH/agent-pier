import { serverMessages } from "../../lib/i18n/de.js";
import fs from "node:fs";
import path from "node:path";
import { randomUUID } from "node:crypto";
import { problem } from "../../lib/storage.js";
import { runDiff } from "./run-diff.js";
import { markReviewSent, withReviewFeedback } from "./review-feedback.js";
import { RunStore, runId } from "./run-store.js";
import { validTicketRef } from "../tickets/ticket.js";
import { runListView } from "./run-list-view.js";
import {
  compileSnapshot,
  activeNode,
  memberTurn,
  nodeAttempt,
  terminal,
} from "./graph-navigation.js";
import { advance, publishCompleted } from "./execution-stage.js";
import {
  availableActions,
  gateAction,
  cancelRun,
  overridePath,
  requireLiveRun,
} from "./pipeline-actions.js";
import { reconcileRun } from "./pipeline-recovery.js";
import { memberActions } from "./group-actions.js";
import { provisionRun } from "./execution-workspace.js";
import { readVerdict } from "./stage-verdict.js";
import { specRevision } from "./run-spec.js";
import { PortLeases } from "./run-ports.js";
import { storedTokenBudget, tokenBudgetValue } from "./run-budget.js";
import {
  artifactsForNode,
  artifactText,
  stageDiff,
  verificationLog,
} from "./artifact-reader.js";
import {
  VerificationRunner,
  beginVerification,
  settleVerification,
} from "./verify-runner.js";

export class PipelineEngine {
  constructor({
    dataDir,
    definitions,
    driver,
    workspace,
    verify,
    clock = Date,
    pollIntervalMs = 2000,
    onError = () => {},
    mutationBarrier,
    onChange,
    onRemove,
    completionGraceMs = 30000,
    inactivityTimeoutMs = 7200000,
    turnTimeoutMs = 21600000,
    portRange,
    portProbe,
    hostPort,
    audit,
    reviewComments,
    sequenceWatch = () => false,
  }) {
    this.audit = audit;
    // Whether a ticket sequence follows a run (Return to stage refuses it then).
    this.sequenceWatch = sequenceWatch;
    this.reviewComments = reviewComments;
    this.timing = { completionGraceMs, inactivityTimeoutMs, turnTimeoutMs };
    fs.mkdirSync(dataDir, { recursive: true, mode: 0o700 });
    this.store = new RunStore(dataDir, onChange, { onRemove });
    this.ports = new PortLeases({
      range: portRange,
      probe: portProbe,
      hostPort,
      runs: () => this.store.all(),
    });
    this.definitions = definitions;
    this.driver = driver;
    this.workspace = workspace;
    this.verify = verify || new VerificationRunner({ directory: this.store.directory });
    this.clock = clock;
    this.onError = onError;
    this.mutationBarrier = mutationBarrier;
    this.locks = new Map();
    this.closed = false;
    this.ticking = false;
    if (pollIntervalMs > 0) {
      this.timer = setInterval(() => {
        this.reconcile().catch((e) => this.recordError(e));
      }, pollIntervalMs);
      this.timer.unref();
    }
  }
  nowMs() {
    return typeof this.clock.now === "function" ? this.clock.now() : Date.now();
  }
  now() {
    return new Date(this.nowMs()).toISOString();
  }
  recordError(error) {
    this.onError(error);
  }
  async lock(id, fn) {
    if (this.mutationBarrier && !this.mutationBarrier.hasLease())
      return this.mutationBarrier.run(() => this.lock(id, fn));
    if (this.closed || this.closing)
      throw problem(serverMessages.pipelines.engineClosed, 503);
    const prior = this.locks.get(id) || Promise.resolve();
    const next = prior.catch(() => {}).then(fn);
    this.locks.set(id, next);
    try {
      return await next;
    } finally {
      if (this.locks.get(id) === next) this.locks.delete(id);
    }
  }
  get(id) {
    const run = this.store.get(id);
    run.actions = availableActions(run);
    run.memberActions = memberActions(run);
    return run;
  }
  /**
   * One page of 20 runs, newest first. `view: "list"` answers each run in its slim
   * list view (run-list-view.js) instead of the whole document with its actions.
   */
  list({ page = 1, status, projectId, view } = {}) {
    if (!Number.isSafeInteger(page) || page < 1 || page > 100000)
      throw problem(serverMessages.pipelines.invalidPage);
    if (
      status !== undefined &&
      !["running", "awaiting-human", "completed", "failed", "cancelled"].includes(status)
    )
      throw problem(serverMessages.pipelines.invalidStatus);
    if (view !== undefined && view !== "list")
      throw problem(serverMessages.pipelines.invalidView);
    const { runs, total } = this.store.page({
      status: status || undefined,
      projectId: projectId || undefined,
      offset: (page - 1) * 20,
      limit: 20,
    });
    return {
      runs: runs.map((r) =>
        view === "list" ? runListView(r) : { ...r, actions: availableActions(r) },
      ),
      total,
      page,
      pageSize: 20,
    };
  }
  hasActiveRuns(pipelineId) {
    return this.store
      .all()
      .some((run) => run.pipelineId === pipelineId && !terminal(run));
  }
  profileStats(profileId) {
    const cutoff = this.nowMs() - 7 * 86400000;
    const attempts = new Set();
    for (const run of this.store.all())
      for (const entry of run.executionLog) {
        const node = run.nodes.find((node) => node.id === entry.nodeId);
        if (
          node?.profileSnapshot?.id === profileId &&
          Date.parse(entry.startedAt) >= cutoff
        )
          attempts.add(entry.attemptId);
      }
    return { stageRunsLast7Days: attempts.size };
  }
  async start(input = {}, { id: reservedId, expectedProjectId, ticket } = {}) {
    const { pipelineId, cwd, task, baseBranch, tokenBudget } = input;
    if (this.mutationBarrier && !this.mutationBarrier.hasLease())
      return this.mutationBarrier.run(() =>
        this.start(input, { id: reservedId, expectedProjectId, ticket }),
      );
    if (this.closed || this.closing)
      throw problem(serverMessages.pipelines.engineClosed, 503);
    if (
      typeof cwd !== "string" ||
      !path.isAbsolute(cwd) ||
      typeof task !== "string" ||
      !task.trim() ||
      Buffer.byteLength(task) > 65536
    )
      throw problem(serverMessages.pipelines.workingDirectoryAndTaskRequired);
    this.startGuard?.(cwd);
    // Only the server hands over a ticket; the input's own `ticket` is never read.
    const ticketRef =
      ticket === undefined || ticket === null ? null : validTicketRef(ticket);
    if (ticket !== undefined && ticket !== null && !ticketRef)
      throw problem(serverMessages.pipelines.workingDirectoryAndTaskRequired);
    // A budget given at the start replaces the definition's for this run.
    const budget = tokenBudgetValue(tokenBudget);
    const snapshot = this.definitions.snapshot(pipelineId),
      compiled = compileSnapshot(snapshot),
      id = reservedId === undefined ? randomUUID() : runId(reservedId);
    // A pull request step can never succeed without a remote; refuse before any work.
    if (
      compiled.edges.some((edge) => edge.effects?.createPr) &&
      this.workspace.hasRemote &&
      !(await this.workspace.hasRemote(cwd))
    )
      throw problem(serverMessages.pipelineWorkspaces.noRemoteForPullRequest, 409);
    const initial = {
      id,
      pipelineId: snapshot.pipeline.id,
      pipelineName: snapshot.pipeline.name,
      pipelineRevision: snapshot.pipeline.revision,
      task,
      cwd,
      baseBranch: baseBranch ?? null,
      projectId: null,
      ticket: ticketRef,
      ...(expectedProjectId !== undefined
        ? { expectedProjectId: runId(expectedProjectId) }
        : {}),
      workingDir: "",
      branch: null,
      workspace: null,
      ...compiled,
      currentNodeId: compiled.entry,
      currentAttemptId: null,
      status: "running",
      phase: "provisioning",
      activeTurns: {},
      verifyJob: null,
      loopState: {},
      executionLog: [],
      usage: null,
      tokenBudget:
        budget ?? storedTokenBudget(snapshot.pipeline.tokenBudget, snapshot.pipeline.id),
      usageResumeAt: null,
      pullRequestUrl: null,
      createdAt: this.now(),
      finishedAt: null,
    };
    this.store.create(initial);
    await this.lock(id, () => provisionRun(this, this.store.get(id)));
    return this.get(id);
  }
  async gate(id, input) {
    let overridden, replaced, risk, budget;
    await this.lock(id, async () => {
      const run = this.store.get(id),
        node = activeNode(run);
      // A member of a parallel group is overridden on its own.
      const target =
        input?.nodeId === undefined || input.nodeId === node?.id
          ? node
          : run.nodes.find((n) => n.id === input.nodeId && n.group === node?.id);
      if (input?.action === "override" && target)
        overridden = {
          stageId: target.id,
          failReason: target.failReason,
          path: overridePath(target),
          // A group override accepts every blocked member without a verdict.
          ...(target.kind === "parallel" && target.failReason === "members-blocked"
            ? {
                members: target.members.filter(
                  (id) => run.nodes.find((n) => n.id === id)?.status !== "reported",
                ),
              }
            : {}),
        };
      const review = await withReviewFeedback(this, run, input);
      const result = await gateAction(this, run, review.input);
      markReviewSent(this, id, review.sent);
      if (result?.riskDecision)
        risk = {
          kind: "risk",
          decision: result.riskDecision.decision === "declined" ? "decline" : "approve",
          stageId: node.id,
          paths: [
            ...new Set(
              (result.riskDecision.items || []).filter((i) => i.path).map((i) => i.path),
            ),
          ],
          count: result.riskDecision.total ?? 0,
          ...(result.riskDecision.error ? { failReason: "risk-check-failed" } : {}),
        };
      if (result?.budgetRaise)
        budget = {
          kind: "budget",
          stageId: node.id,
          from: result.budgetRaise.from,
          to: result.budgetRaise.to,
          usedTokens: result.budgetRaise.used,
        };
      if (result?.specRevision)
        replaced = {
          kind: "spec",
          stageId: node.id,
          revision: result.specRevision.n,
          sha256: result.specRevision.sha256,
        };
    });
    // A spec replacement is the owner's own contract text; record which revision.
    if (replaced)
      this.audit?.append({
        action: "pipeline.updated",
        resourceType: "pipeline",
        resourceId: id,
        source: "user",
        outcome: "success",
        details: replaced,
      });
    // Raising a run's token budget lets it spend more; record the old and new value.
    if (budget)
      this.audit?.append({
        action: "pipeline.updated",
        resourceType: "pipeline",
        resourceId: id,
        source: "user",
        outcome: "success",
        details: budget,
      });
    // Approving risky changes is the owner's decision on exactly these paths.
    if (risk)
      this.audit?.append({
        action: "pipeline.updated",
        resourceType: "pipeline",
        resourceId: id,
        source: "user",
        outcome: "success",
        details: risk,
      });
    // An override accepts a result the stage itself did not deliver; keep a trace.
    if (overridden)
      this.audit?.append({
        action: "pipeline.overridden",
        resourceType: "pipeline",
        resourceId: id,
        source: "user",
        outcome: "success",
        details: { kind: "gate", ...overridden },
      });
    return this.get(id);
  }
  async cancel(id) {
    await this.lock(id, () => cancelRun(this, this.store.get(id)));
    return this.get(id);
  }
  async retry(id) {
    await this.lock(id, async () => {
      const run = this.store.get(id);
      requireLiveRun(run);
      if (!availableActions(run).includes("retry"))
        throw problem(serverMessages.pipelines.stageCannotBeRetried, 409);
      if (activeNode(run)?.failReason === "pr-failed")
        await advance(this, run, activeNode(run));
      else await gateAction(this, run, { action: "retry" });
    });
    return this.get(id);
  }
  async createPr(id) {
    await this.lock(id, async () => {
      const run = this.store.get(id);
      requireLiveRun(run);
      if (run.status !== "completed")
        throw problem(serverMessages.pipelines.finishBeforePublishing, 409);
      if (run.pullRequestUrl) return;
      if (run.workspace?.hasRemote === false)
        throw problem(serverMessages.pipelineWorkspaces.noRemote, 409);
      await publishCompleted(this, run);
    });
    return this.get(id);
  }
  async delete(id, { confirmLocalCommits = false, keepChanges = false } = {}) {
    await this.lock(id, async () => {
      const run = this.store.get(id);
      if (!terminal(run))
        throw problem(serverMessages.pipelines.cancelBeforeDeleting, 409);
      if (run.workspace)
        await this.workspace.remove({
          workspace: run.workspace,
          confirmLocalCommits,
          keepChanges,
        });
      this.store.remove(id);
    });
  }
  async reconcile() {
    if (this.closed || this.closing || this.ticking) return;
    this.ticking = true;
    try {
      // Ended runs are skipped below anyway: only unfinished ones are parsed.
      for (const r of this.store.unfinished?.() ?? this.store.all()) {
        if (this.closing) break;
        if (terminal(r) || r.imported?.historyOnly) continue;
        await this.lock(r.id, () => reconcileRun(this, this.store.get(r.id))).catch((e) =>
          this.recordError(e),
        );
      }
    } finally {
      this.ticking = false;
    }
  }
  async recover() {
    await this.reconcile();
  }
  beginVerification(run, node) {
    return beginVerification(this, run, node);
  }
  settleVerification(run) {
    return settleVerification(this, run);
  }
  verdictStatus(id, nodeId) {
    const run = this.store.get(id);
    requireLiveRun(run);
    // A member's turn of the current round, or the current stage's.
    const member = nodeId && run.nodes.find((n) => n.id === nodeId && n.group);
    if (nodeId && !member) throw problem(serverMessages.pipelines.nodeNotFound, 404);
    const attempt = member ? memberTurn(run, member) : nodeAttempt(run, null);
    if (!attempt)
      return { present: false, reason: serverMessages.pipelines.noFreshVerdict };
    const found = readVerdict(run, attempt);
    return {
      ...found,
      verdict: undefined,
      ...(found.verdict ? { result: found.verdict.result } : {}),
    };
  }
  specRevision(id, n) {
    return specRevision(this.store.get(id), n);
  }
  artifacts(id, nodeId) {
    return artifactsForNode(this.store.get(id), nodeId);
  }
  artifact(id, nodeId, file) {
    const run = this.store.get(id);
    requireLiveRun(run);
    return artifactText(run, nodeId, file);
  }
  diff(id, nodeId) {
    const run = this.store.get(id);
    requireLiveRun(run);
    return stageDiff(this, run, nodeId);
  }
  runDiff(id) {
    return runDiff(this, this.store.get(id));
  }
  verifyLogs(id, nodeId, index) {
    return verificationLog(this, this.store.get(id), nodeId, index);
  }
  async close() {
    if (this.closePromise) return this.closePromise;
    this.closing = true;
    this.closePromise = (async () => {
      clearInterval(this.timer);
      await Promise.allSettled([...this.locks.values()]);
      await this.verify.close?.();
      this.closed = true;
      this.store.close();
    })();
    return this.closePromise;
  }
}
