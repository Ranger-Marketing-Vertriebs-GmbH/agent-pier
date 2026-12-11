import WebSocket from "ws";
import { auditActor } from "../audit/audit-actor.js";
import {
  deepgramLiveUrl,
  liveEndpoint,
  liveFailure,
  parseLiveMessage,
} from "./deepgram-live.js";

// 16-bit mono PCM at 16 kHz: 32,000 bytes a second.
const bytesPerSecond = 32000;
export const dictationLimits = Object.freeze({
  maxSeconds: 300,
  // Deepgram itself ends a stream after about ten seconds without audio.
  idleMs: 8000,
  // Audio the browser sends before Deepgram accepted the stream: about four seconds.
  maxPendingBytes: 4 * bytesPerSecond,
  // Audio waiting in the Deepgram socket (about 30 seconds): more means it stalled.
  maxUpstreamBuffer: 1024 * 1024,
  // Starts within the window: per owner login session, and per user across all of
  // her sessions. The owner's dictations open at once never count users', so users
  // cannot lock him out; users share their own few slots, one each.
  starts: 20,
  windowMs: 10 * 60 * 1000,
  concurrent: 4,
  userConcurrent: 2,
  // How long the last transcripts may take after the owner stopped.
  finishMs: 5000,
});
const defaultConnect = (url, headers) =>
  new WebSocket(url, {
    headers,
    handshakeTimeout: 10000,
    maxPayload: 1 << 20,
    perMessageDeflate: false,
  });

/**
 * Live dictation for the composers of the owner and of users: the browser streams PCM through
 * AgentPier, which opens Deepgram's live socket with the stored key, or through the key
 * vault, which adds the key (it never reaches the browser), and relays interim and final
 * transcripts back. Audio is only forwarded, never stored, and each sent buffer is zeroed
 * (best effort); the audit records only that dictation was used and for how long.
 */
export class DictationService {
  constructor({
    speech,
    talk = () => null,
    audit,
    connect = defaultConnect,
    endpoint = liveEndpoint,
    clock = Date,
    limits = {},
  }) {
    Object.assign(this, { speech, talk, audit, connect, endpoint, clock });
    this.limits = { ...dictationLimits, ...limits };
    this.active = new Map();
    this.starts = new Map();
  }
  /** Whether the composers can offer dictation, and whether it sends right away. */
  status() {
    const speech = this.speech();
    // No speech connection: its database could not be opened (speech-wiring.js).
    if (!speech) return { available: false, reason: "unavailable", autoSend: false };
    const settings = speech.get();
    return settings.hasSecret
      ? { available: true, autoSend: settings.dictationSend === true }
      : { available: false, reason: "notConfigured", autoSend: false };
  }
  /** The dictations a newer one of `holder` replaces: its session, or the user's. */
  replaced(holder, userId) {
    return [...this.active.values()].filter((session) =>
      userId ? session.userId === userId : session.holder === holder,
    );
  }
  admit(holder, userId, talk = false) {
    const now = this.clock.now();
    const rateKey = userId ? `user:${userId}` : `owner:${holder}`;
    const recent = (this.starts.get(rateKey) || []).filter(
      (at) => now - at < this.limits.windowMs,
    );
    // A talk session opens one dictation per spoken turn; the session itself is
    // limited (one per login, its own start window and length, talk-sessions.js).
    if (!talk && recent.length >= this.limits.starts) return "rateLimited";
    const replaced = new Set(this.replaced(holder, userId));
    const others = [...this.active.values()].filter(
      (session) => !replaced.has(session) && Boolean(session.userId) === Boolean(userId),
    ).length;
    const cap = userId ? this.limits.userConcurrent : this.limits.concurrent;
    if (others >= cap) return "busy";
    if (talk) return null;
    recent.push(now);
    this.starts.set(rateKey, recent);
    return null;
  }
  /**
   * Starts one dictation for login session `holder` of `principal` (the owner when
   * absent); `client` receives `{type, ...}` messages and is closed with a
   * WebSocket close code. A user's newer dictation replaces the user's older one. `talk`
   * names the owner's talk session (talk-sessions.js) the dictation is a turn of:
   * Deepgram then marks the end of each utterance, and the dictation ends with the
   * session at the latest.
   */
  start({ holder, principal, client, talk = null }) {
    const userId = auditActor(principal).actorUserId || null;
    const refusal = (code) => {
      client.send({ type: "error", code });
      client.close(1000);
      return { audio() {}, stop() {}, abort() {} };
    };
    const status = this.status();
    if (!status.available) return refusal(status.reason);
    let remainingMs = null;
    if (talk !== null) {
      // Talk mode is the owner's alone in phase 1.
      if (userId) return refusal("talkUnavailable");
      const session = this.talk()?.current(holder);
      if (!session || session.id !== talk) return refusal("talkEnded");
      remainingMs = session.expiresAt - this.clock.now();
      if (remainingMs <= 0) return refusal("talkEnded");
    }
    const admitted = this.admit(holder, userId, talk !== null);
    if (admitted) return refusal(admitted);
    for (const session of this.replaced(holder, userId)) session.end("replaced");
    let lease;
    try {
      lease = this.speech().acquire();
    } catch {
      return refusal("notConfigured");
    }
    const session = new Dictation(this, {
      holder,
      userId,
      client,
      lease,
      talk,
      remainingMs,
    });
    if (session.state !== "ended") this.active.set(holder, session);
    return session;
  }
  /** Ends the talk dictation of login session `holder`: its talk session ended. */
  endTalk(holder) {
    const session = this.active.get(holder);
    if (session?.talk) session.end("talkEnded");
  }
  finished(session, { error, seconds }) {
    if (this.active.get(session.holder) === session) this.active.delete(session.holder);
    try {
      this.audit?.append({
        action: "speech.completed",
        resourceType: "speech",
        source: "user",
        ...(session.userId ? { actorUserId: session.userId } : {}),
        outcome: error ? "failure" : "success",
        details: { kind: "dictation", seconds },
      });
    } catch {}
  }
  close() {
    for (const session of [...this.active.values()]) session.end("closed");
  }
}

class Dictation {
  constructor(
    service,
    { holder, userId, client, lease, talk = null, remainingMs = null },
  ) {
    Object.assign(this, { service, holder, userId, client, talk });
    this.limits = service.limits;
    this.startedAt = service.clock.now();
    this.pending = [];
    this.pendingBytes = 0;
    this.state = "connecting";
    this.error = null;
    const url = deepgramLiveUrl(lease, service.endpoint, talk !== null);
    // A key in the vault: the vault opens Deepgram's socket and adds the key there.
    const vault = typeof lease.vaultRef === "string";
    if (vault && !lease.access) {
      lease.release();
      this.fail("vaultDown");
      return;
    }
    const failed = () => {
      lease.release();
      this.fail("failed");
    };
    // The key is needed only for the handshake; settings stay editable meanwhile.
    const attach = (upstream) => {
      if (this.state === "ended") {
        lease.release();
        return upstream.terminate?.();
      }
      this.upstream = upstream;
      const release = () => lease.release();
      upstream.once("open", release);
      upstream.once("close", release);
      upstream.on("open", () => this.opened());
      upstream.on("message", (data, binary) => {
        if (binary) return;
        const transcript = parseLiveMessage(data, { talk: talk !== null });
        if (transcript) this.client.send(transcript);
      });
      upstream.on("unexpected-response", (_request, response) => {
        response.resume?.();
        this.fail(
          liveFailure({
            status: response.statusCode,
            // Only the vault names its own refusals; the Deepgram header means nothing.
            vaultError: vault ? response.headers?.["agentpier-vault-error"] : undefined,
          }),
        );
      });
      upstream.on("error", (error) =>
        this.fail(liveFailure({ socketError: error?.code, vault })),
      );
      upstream.on("close", (code) => {
        if (this.state === "finishing") return this.finish(this.reason || "stopped");
        if (this.state !== "ended") this.fail(code === 1008 ? "rejected" : "failed");
      });
    };
    // The vault's socket opens once the vault's access is known (vault-websocket.js).
    if (vault) lease.access.connect(url).then(attach, failed);
    else
      try {
        attach(service.connect(url, { Authorization: `Token ${lease.apiKey}` }));
      } catch {
        failed();
        return;
      }
    const maxMs = this.limits.maxSeconds * 1000;
    // A talk turn also ends with its session; the browser learns why from `ended`.
    const talkEnds = remainingMs !== null && remainingMs < maxMs;
    this.maxTimer = setTimeout(
      () => this.stop(talkEnds ? "talkEnded" : "limit"),
      talkEnds ? remainingMs : maxMs,
    );
    this.maxTimer.unref?.();
    this.touch();
  }
  opened() {
    if (this.state !== "connecting") return;
    this.state = "recording";
    for (const chunk of this.pending)
      if (this.state === "recording") this.forward(chunk);
      else chunk.fill(0);
    this.pending = [];
    this.pendingBytes = 0;
    this.client.send({ type: "ready", maxSeconds: this.limits.maxSeconds });
  }
  touch() {
    clearTimeout(this.idleTimer);
    this.idleTimer = setTimeout(() => this.stop("idle"), this.limits.idleMs);
    this.idleTimer.unref?.();
  }
  forward(chunk) {
    if (this.upstream.bufferedAmount > this.limits.maxUpstreamBuffer) {
      chunk.fill(0);
      return this.fail("slow");
    }
    // Best effort: ws may still hold a masked copy until the frame is written.
    this.upstream.send(chunk, () => chunk.fill(0));
  }
  /** One frame of 16 kHz mono PCM from the browser. */
  audio(chunk) {
    if (!["connecting", "recording"].includes(this.state)) return chunk.fill(0);
    if (!chunk.length || chunk.length % 2) return this.fail("invalid");
    this.touch();
    if (this.state === "recording") return this.forward(chunk);
    this.pendingBytes += chunk.length;
    if (this.pendingBytes > this.limits.maxPendingBytes) return this.fail("failed");
    this.pending.push(chunk);
  }
  /** Asks Deepgram for the last transcripts, then ends with `reason`. */
  stop(reason = "stopped") {
    if (this.state === "connecting") return this.finish(reason);
    if (this.state !== "recording") return;
    this.state = "finishing";
    this.reason = reason;
    clearTimeout(this.idleTimer);
    try {
      this.upstream.send(JSON.stringify({ type: "CloseStream" }));
    } catch {}
    this.finishTimer = setTimeout(() => this.finish(reason), this.limits.finishMs);
    this.finishTimer.unref?.();
  }
  fail(code) {
    if (this.state === "ended") return;
    this.error = code;
    this.client.send({ type: "error", code });
    this.end(null);
  }
  finish(reason) {
    if (this.state === "ended") return;
    this.client.send({ type: "ended", reason });
    this.end(null);
  }
  /** Ends at once: the browser left, a newer dictation replaced it, or shutdown. */
  end(reason) {
    if (this.state === "ended") return;
    if (reason) this.client.send({ type: "ended", reason });
    this.state = "ended";
    for (const timer of [this.maxTimer, this.idleTimer, this.finishTimer])
      clearTimeout(timer);
    for (const chunk of this.pending) chunk.fill(0);
    this.pending = [];
    try {
      this.upstream?.terminate?.();
    } catch {}
    this.client.close(1000);
    const seconds = Math.round((this.service.clock.now() - this.startedAt) / 1000);
    this.service.finished(this, { error: this.error, seconds });
  }
  abort() {
    this.end(null);
  }
}
