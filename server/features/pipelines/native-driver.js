import { standaloneProfile } from "./standalone-profile.js";
import { randomUUID } from "node:crypto";
import { problem } from "../../lib/storage.js";
import { serverMessages } from "../../lib/i18n/de.js";
import { validId } from "../sessions/session-validation.js";
import { pipelineIdentity } from "./native-session.js";
import { NativeEventReader, NativeObservationError } from "./native-reader.js";
import {
  profileCommand,
  validateFrozenAccount,
  profileAccess,
  validateProfileLaunch,
} from "./native-profile.js";
import { renderProfilePrompt } from "./profile-validation.js";
import { turnEnvironment } from "./run-ports.js";

export class NativePipelineDriver {
  constructor({ dataDir, accounts, sessions, lifecycle, chat }) {
    Object.assign(this, { accounts, sessions, lifecycle, chat });
    this.reader = new NativeEventReader(dataDir);
  }
  async start(input) {
    const { profileSnapshot: profile, cwd, prompt, resumeNativeId } = input;
    const sessionId = validId(input.sessionId),
      pipeline = pipelineIdentity({ ...input, headless: true });
    if (!profile?.accountSnapshot)
      throw problem(serverMessages.pipelines.frozenAccountRequired);
    if (
      profile.config.providerConnectionId !== undefined &&
      !profile.providerConnectionSnapshot
    )
      throw problem(serverMessages.pipelines.frozenConnectionRequired);
    if (input.kind && input.kind !== "kickoff" && !resumeNativeId)
      throw problem(serverMessages.pipelines.noNativeConversationToResume, 409);
    validateFrozenAccount(profile, this.accounts.get(profile.config.accountId));
    if (resumeNativeId && !/^[A-Za-z0-9][A-Za-z0-9_-]{0,199}$/.test(resumeNativeId))
      throw problem(serverMessages.pipelines.invalidNativeConversation);
    const text = [
      profile.config.prompts.role
        ? `Role instructions:\n${profile.config.prompts.role}`
        : "",
      prompt,
    ]
      .filter(Boolean)
      .join("\n\n");
    const session = await this.lifecycle.launch(
      {
        ...profileAccess(profile),
        cwd,
        name: `${profile.name} · ${input.kind || "pipeline"}`.slice(0, 100),
        ...(profile.config.toolAccess ? { toolAccess: profile.config.toolAccess } : {}),
      },
      false,
      {
        id: sessionId,
        pipeline,
        modelId: profile.config.models.default,
        validateAccount: (account) =>
          validateProfileLaunch(profile, account, this.accounts),
        transformLaunch: ({ launch, id }) =>
          profileCommand({
            profile,
            launch,
            sessionId: id,
            resumeNativeId,
            headless: true,
            prompt: text,
            turnEnv: turnEnvironment(input),
          }),
      },
    );
    if (resumeNativeId) this.chat?.initialize(session, resumeNativeId, "automatic");
    return {
      sessionId: session.id,
      startedAt: session.createdAt,
      ...(resumeNativeId ? { nativeId: resumeNativeId } : {}),
    };
  }
  async owned(identity) {
    validId(identity.sessionId);
    const expected = pipelineIdentity({ ...identity, headless: true });
    const session = await this.sessions.get(identity.sessionId);
    if (
      Object.entries(expected).some(([key, value]) => session.pipeline?.[key] !== value)
    )
      throw problem(serverMessages.pipelines.sessionOwnershipMismatch, 409);
    return session;
  }
  async inspect(identity) {
    let session;
    try {
      session = await this.owned(identity);
    } catch (error) {
      if (error.status === 404) return { status: "missing" };
      throw error;
    }
    let observed;
    try {
      observed = await this.reader.read(session.id, session.tool);
    } catch (error) {
      observed = {
        result: "failed",
        error: "Native output could not be validated.",
        ...(error instanceof NativeObservationError
          ? { observationError: error.message }
          : {}),
      };
    }
    if (observed.nativeId) this.chat?.initialize(session, observed.nativeId, "automatic");
    const common = {
      startedAt: session.createdAt,
      ...(observed.lastActivityAt ? { lastActivityAt: observed.lastActivityAt } : {}),
      ...(observed.nativeId ? { nativeId: observed.nativeId } : {}),
      ...(observed.usage ? { usage: observed.usage } : {}),
    };
    // The terminal native event lets the engine settle a CLI that never exits.
    if (session.status === "running")
      return {
        ...common,
        status: "running",
        nativeResult: observed.incomplete ? null : observed.result || null,
      };
    const receipt = await this.reader.receipt(session.id).catch(() => null);
    const quiesced =
      receipt?.groupStopped === true && receipt.exitCode === session.exitCode;
    const failed =
      observed.result === "failed" ||
      observed.incomplete ||
      session.exitCode !== 0 ||
      !quiesced;
    return {
      ...common,
      status: failed ? "failed" : "completed",
      exitCode: session.exitCode,
      isError: Boolean(failed),
      quiesced,
      quiescenceScope: "owned-process-group",
      ...(observed.error ? { error: observed.error } : {}),
      ...(observed.errorCode ? { errorCode: observed.errorCode } : {}),
      nativeResult: observed.result || null,
      ...(observed.observationError
        ? { observationError: observed.observationError }
        : {}),
    };
  }
  async cancel(identity) {
    let session;
    try {
      session = await this.owned(identity);
    } catch (error) {
      if (error.status === 404) return;
      throw error;
    }
    if (session.status === "running") await this.sessions.stop(session.id);
  }
  /**
   * Ends a turn whose CLI reported completion but never exited. The launcher stops its
   * owned process group and exits normally, so the exit status and the quiescence
   * receipt stay comparable; killing the tmux session would lose both.
   */
  async finish(identity) {
    let session;
    try {
      session = await this.owned(identity);
    } catch (error) {
      if (error.status === 404) return;
      throw error;
    }
    if (session.status !== "running") return;
    try {
      const pane = (
        await this.sessions.tmux([
          "display-message",
          "-p",
          "-t",
          `${this.sessions.target(session.id)}:0.0`,
          "#{pane_dead}|#{pane_pid}",
        ])
      ).trim();
      const [dead, pid] = pane.split("|");
      if (dead === "0" && /^[1-9]\d*$/.test(pid)) {
        process.kill(Number(pid), "SIGTERM");
        return;
      }
      // An earlier stop already landed: killing the session now could discard the
      // exit status tmux has not reaped yet, and with it the quiescence comparison.
      if (dead === "1") return;
    } catch {}
    await this.sessions.stop(session.id);
  }
  async launchProfile(
    profile,
    {
      cwd,
      params = {},
      model,
      access,
      name,
      launchMode,
      agentbus,
      agentpierTools,
      sshAccessIds,
      nonoProfile,
    } = {},
  ) {
    if (nonoProfile) throw problem(serverMessages.sessions.sandboxNotForTaskProfile, 409);
    profile = standaloneProfile(profile, access, this.accounts);
    // Outside a pipeline run an autonomous profile has no stage or task: its kickoff
    // stays out, the role remains (AGENTPIER-406).
    const prompt = renderProfilePrompt(profile, params, model, {
      kickoff: profile.config.run?.autonomous !== true,
    });
    if (!profile.enabled) throw problem(serverMessages.pipelineProfiles.disabled, 409);
    const sessionId = randomUUID();
    return this.lifecycle.launch(
      {
        ...profileAccess(profile, model ?? profile.config.models.default),
        cwd,
        name: name || profile.name,
        launchMode,
        agentbus,
        agentpierTools,
        sshAccessIds,
        ...(profile.config.toolAccess ? { toolAccess: profile.config.toolAccess } : {}),
        ...(access?.nativeModelId !== undefined
          ? { nativeModelId: access.nativeModelId }
          : {}),
      },
      false,
      {
        id: sessionId,
        modelId: model ?? profile.config.models.default,
        validateAccount: (account) =>
          validateProfileLaunch(
            profile,
            account,
            this.accounts,
            model ?? profile.config.models.default,
          ),
        transformLaunch: ({ launch, id }) =>
          profileCommand({
            profile,
            launch,
            sessionId: id,
            headless: false,
            prompt,
            useLaunchPermissions: launchMode !== undefined,
          }),
      },
    );
  }
}
