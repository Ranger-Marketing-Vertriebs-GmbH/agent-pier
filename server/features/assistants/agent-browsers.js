import fs from "node:fs";
import path from "node:path";
import { assistantProblem, textValue } from "./assistant-validation.js";
import {
  browserVisible,
  inheritsFromLead,
  personalCapabilities,
  personalEligible,
} from "./native-capabilities.js";
import {
  agentProfileName,
  memberSlotCount,
  memberSlotName,
} from "./browser-profile-names.js";
import { BrowserWindowKeeper } from "./browser-window-keeper.js";
import { hostReady, ownProcess, runtimeFor } from "./runtimes/runtime-for.js";

export const visibleBrowserLimit = 3;

/** Whether agent `id` has a run in progress; an unreadable attempt does not count. */
export const agentRunning = (assistants, id) =>
  assistants.ledger.pending().some((attempt) => {
    try {
      return (
        assistants.store.getConversation(
          assistants.ledger.getRequest(attempt.requestId).conversationId,
        ).assistantId === id
      );
    } catch {
      return false;
    }
  });
export const browserIdleMs = 15 * 60 * 1000;
// The longest an idle browser stays for a window the owner keeps open.
export const browserIdleCapMs = 60 * 60 * 1000;
// A browser used this recently, or whose agent is at work, or a window the owner has
// open, is never stopped to make room for another.
export const browserBusyMs = 5 * 60 * 1000;
// OpenClaw's own budget for a browser start is 15 s.
const startTimeoutMs = 30000;
// OpenClaw (2026.11.13) asks a browser it just launched once, for 1.5 s, whether it
// owns its port. One too busy to answer is stopped again and the start refused so;
// nothing is left running, and the next start usually succeeds.
const unansweredLaunch = (error) =>
  error?.answered === true &&
  / did not own its CDP endpoint\.$/.test(error.remoteMessage || "");
const slotPattern = /^member(-visible)?-\d+$/;
// Actions that read OpenClaw's state and never launch a browser (OpenClaw 2026.10.3).
const nonLaunching = new Set(["status", "profiles", "stop", "doctor"]);
// Gateway states after which its browsers are gone; a reconnect keeps them.
const gone = new Set(["stopping", "starting", "installing", "failed", "disabled"]);
// What only a permanent agent (also an archived one) owns: a profile of its own.
const ownsProfile = (assistant) =>
  !assistant.teamMemberId || assistant.lifetime === "permanent";

/**
 * The agents' own browsers on the running Gateway (docs/assistant-gateway.md "Browser
 * isolation"). The team plugin's tool guard asks `policy` before every browser call:
 * the answer pins the call to the agent's own profile, or refuses it. It also keeps
 * the limits: at most `limit` visible browsers at once (the least recently used one
 * that is not busy stops for a new one; with all busy the call is refused) and an
 * idle stop after `idleMs`. Temporary team members borrow a member slot whose data
 * is discarded when they end; a promoted member takes its slot's data along.
 * `busy(assistantId)` says whether the agent has a run in progress.
 */
export class AgentBrowsers {
  constructor({
    store,
    runtime,
    now = Date.now,
    limit = visibleBrowserLimit,
    idleMs = browserIdleMs,
    idleCapMs = browserIdleCapMs,
    busyMs = browserBusyMs,
    sweepMs = 60 * 1000,
    busy = () => false,
    keeper = (cdpPort, options) => new BrowserWindowKeeper(cdpPort, options),
  }) {
    Object.assign(this, {
      store,
      runtime,
      now,
      limit,
      idleMs,
      idleCapMs,
      busyMs,
      sweepMs,
      busy,
      keeper,
    });
    // Profile name -> { lastUse, headless, assistantId, keeper }: browsers a
    // launching call started, until they stop.
    this.running = new Map();
    // Temporary member id -> slot name; `releasing` slots are being discarded.
    this.slots = new Map();
    // Slots that are a Hermes member's own browser -> { directory, headless }.
    this.ownSlots = new Map();
    this.releasing = new Set();
    this.onChange = () => {};
    this.generation = runtime?.generation;
    runtime?.on?.("status", (state) => {
      if (gone.has(state.availability) || this.runtime.generation !== this.generation)
        this.forget();
      this.generation = this.runtime.generation;
    });
  }
  start() {
    clearInterval(this.timer);
    this.timer = setInterval(() => this.sweep().catch(() => {}), this.sweepMs);
    this.timer.unref?.();
  }
  close() {
    clearInterval(this.timer);
    this.forget();
  }
  /** The Gateway went away: its browsers went with it (a Hermes agent's stay). */
  forget() {
    let had = false;
    for (const [name, entry] of [...this.running])
      if (!entry.own) {
        entry.keeper?.close();
        this.running.delete(name);
        had = true;
      }
    if (had) this.onChange();
  }
  /**
   * Every profile by name: OpenClaw's compiled ones, and the own profile of each
   * Hermes agent with the browser, whose Chromium AgentPier runs itself
   * (runtimes/hermes/hermes-browser.js) once its port is chosen (`own: true`). A
   * Hermes temporary member's is the browser its lead granted it (`member: true`),
   * driven only while it holds a member slot (profileOf).
   */
  profiles() {
    const profiles = { ...this.runtime?.webTools?.browserProfiles };
    for (const assistant of this.store?.listAssistants?.() || []) {
      const name = agentProfileName(assistant.id);
      if (!ownProcess(assistant) || assistant.archivedAt || !name) continue;
      const member = inheritsFromLead(assistant);
      if (!member && !personalEligible(assistant)) continue;
      if (!personalCapabilities(assistant).browser) continue;
      const own = this.port(assistant).profile?.();
      if (Number.isSafeInteger(own?.cdpPort))
        profiles[name] = {
          ...own,
          agentId: assistant.id,
          own: true,
          ...(member && { member: true }),
        };
    }
    return profiles;
  }
  browserRoot() {
    return path.join(this.runtime.paths.state, "browser");
  }
  /** The profile directory OpenClaw (or AgentPier, for a Hermes agent) keeps for `name`. */
  profileDir(name) {
    const entry = this.runtime?.webTools?.browserProfiles?.[name]
      ? null
      : this.profiles()[name];
    return entry?.directory || path.join(this.browserRoot(), name);
  }
  /** Whether the runtime of `assistant` (OpenClaw's without one) takes calls. */
  ready(assistant = null) {
    return hostReady(this.runtime, assistant);
  }
  // The browser sub-port of `assistant`'s runtime (OpenClaw's without one).
  port(assistant = null) {
    return runtimeFor(assistant, this.runtime).browser;
  }
  // The agent a profile belongs to, for a Hermes agent's own profile; else null.
  owner(name) {
    const entry = this.profiles()[name];
    if (!entry?.own) return null;
    try {
      return this.store.getAssistant(entry.agentId);
    } catch {
      return null;
    }
  }
  /** The bridge's answer for a browser call: `{ allow, profile }` or `{ allow, reason }`. */
  async policy(input) {
    if (
      !input ||
      typeof input !== "object" ||
      Object.keys(input).some((k) => !["agentId", "action", "sessionKey"].includes(k))
    )
      throw assistantProblem("invalid");
    if ("sessionKey" in input) textValue(input.sessionKey, 4096);
    textValue(input.agentId, 4096);
    if ("action" in input && input.action !== undefined) textValue(input.action, 64);
    // OpenClaw matches actions as given; any spelling of a refused one stays refused.
    const action = String(input.action ?? "")
      .trim()
      .toLowerCase();
    const deny = (reason) => ({ allow: false, reason });
    const assistant = this.store
      .listAssistants()
      .find((a) => a.runtimeAgentId === input.agentId);
    if (!this.ready(assistant || null)) return deny("unavailable");
    if (!assistant || !personalCapabilities(assistant).browser) return deny("notGranted");
    // Copying cookies from a system browser profile is never an agent's call.
    if (action === "importprofile") return deny("importBlocked");
    // Someone holds the browser (browser-takeover.js): the agent waits for it. On a
    // user's own agent that is always her; on a shared one a driving user's views are
    // the only ones left; otherwise it is the owner.
    if (this.controlled?.(assistant.id)) {
      this.ownerControlRefused?.(assistant.id);
      if (assistant.userAccess?.mode === "own") return deny("userControl");
      if (assistant.userAccess && this.driver?.(assistant.id))
        return deny("sharedUserControl");
      return deny("ownerControl");
    }
    const name = this.profileOf(assistant);
    if (!name) return deny(inheritsFromLead(assistant) ? "slotsBusy" : "restartNeeded");
    const entry = this.profiles()[name];
    const current = this.running.get(name);
    if (action === "stop") {
      this.release(name);
      return { allow: true, profile: name };
    }
    if (current && !entry.own) current.lastUse = this.now();
    else if (!nonLaunching.has(action)) {
      const reason = await this.admit(name, entry, assistant.id);
      if (reason) return deny(reason);
    }
    // AgentPier launches a Hermes agent's Chromium itself before Hermes attaches.
    if (entry.own)
      try {
        await this.port(assistant).request({
          method: "POST",
          path: "/start",
          query: { profile: name },
        });
      } catch {
        this.release(name);
        return deny("unavailable");
      }
    return { allow: true, profile: name };
  }
  /** Room and tracking for a browser about to launch; a refusal's reason or null. */
  async admit(name, entry, assistantId) {
    const current = this.running.get(name);
    if (current) {
      current.lastUse = this.now();
      return null;
    }
    const reserve = () => this.launched(name, entry, assistantId);
    if (entry.headless) {
      reserve();
      return null;
    }
    const victim = await this.roomForVisible(reserve, name);
    if (victim === false) return "visibleLimit";
    if (victim) await this.stop(victim);
    return null;
  }
  /**
   * The profile the owner watches for agent `id` (browser-live-view.js), without
   * assigning a member slot: `{ name, entry }` or null.
   */
  viewProfile(id) {
    const assistant = this.store.getAssistant(id);
    if (!personalCapabilities(assistant).browser) return null;
    const name = inheritsFromLead(assistant)
      ? this.slots.get(assistant.id)
      : personalEligible(assistant) && agentProfileName(assistant.id);
    const entry = name && this.profiles()[name];
    return entry ? { name, entry } : null;
  }
  /** Why the owner cannot watch agent `id`: a member without a slot yet, or none. */
  viewReason(id) {
    const assistant = this.store.getAssistant(id);
    return inheritsFromLead(assistant) && personalCapabilities(assistant).browser
      ? "noSlot"
      : "noProfile";
  }
  /**
   * A running browser someone watches stays tracked, so a visible one keeps its
   * window keeper (focus emulation, the owner's windows); an untracked one (after an
   * AgentPier restart) is tracked again within the visible limit. Only a `full`
   * viewer, watching since `since`, keeps it from the idle stop, and at most
   * `idleCapMs` long: a chat's preview never does.
   */
  watched(id, { full = false, since = this.now() } = {}) {
    const view = this.viewProfile(id);
    if (!view) return;
    const current = this.running.get(view.name);
    if (current) {
      if (full && this.now() - since < this.idleCapMs) current.lastUse = this.now();
      return;
    }
    const visible = [...this.running.values()].filter((e) => !e.headless).length;
    if (view.entry.headless || visible < this.limit)
      this.launched(view.name, view.entry, id);
  }
  /** The owner starts the agent's browser from its live view, within the limits. */
  async ownerStart(id) {
    const assistant = this.store.getAssistant(id);
    if (!this.ready(assistant)) throw assistantProblem("unavailable", 409);
    if (!personalCapabilities(assistant).browser) throw assistantProblem("invalid");
    const name = this.profileOf(assistant);
    if (!name) throw assistantProblem("browserUnavailable", 409);
    const start = async () => {
      const reason = await this.admit(name, this.profiles()[name], id);
      if (reason) throw assistantProblem("browserVisibleLimit", 409);
      // A cold launch takes about ten seconds, beyond the client's default budget.
      await this.port(assistant).request({
        method: "POST",
        path: "/start",
        query: { profile: name },
        timeoutMs: startTimeoutMs,
      });
    };
    try {
      await start();
    } catch (error) {
      if (!unansweredLaunch(error)) throw error;
      // Once more, with a new window keeper: the old one followed the stopped browser.
      this.release(name);
      await start();
    }
    return { profile: name };
  }
  /**
   * The owner stops the agent's browser from its live view (the profile it shows):
   * its open tabs close, its profile stays, and the agent's next call starts it again.
   */
  async ownerStop(id) {
    const assistant = this.store.getAssistant(id);
    if (!this.ready(assistant)) throw assistantProblem("unavailable", 409);
    const view = this.viewProfile(id);
    if (!view) throw assistantProblem("invalid");
    // Unlike the idle stop, a failure reaches the owner and the browser stays tracked.
    await this.port(assistant).request({
      method: "POST",
      path: "/stop",
      query: { profile: view.name },
    });
    this.release(view.name);
  }
  /** The compiled profile `assistant` drives, assigning a member slot when needed. */
  profileOf(assistant) {
    const profiles = this.profiles();
    if (!inheritsFromLead(assistant)) {
      const name = personalEligible(assistant) && agentProfileName(assistant.id);
      return name && profiles[name] ? name : null;
    }
    const held = this.slots.get(assistant.id);
    if (held && profiles[held]) return held;
    if (ownProcess(assistant)) return this.ownMemberSlot(assistant, profiles);
    let lead = null;
    try {
      lead = this.store.getAssistant(assistant.parentAssistantId);
    } catch {
      /* No lead: a headless slot. */
    }
    const visible =
      browserVisible(lead) && this.runtime.webTools?.visibleBrowser === true;
    const taken = new Set([...this.slots.values(), ...this.releasing]);
    for (let index = 0; index < memberSlotCount; index++) {
      const name = memberSlotName(visible, index);
      if (profiles[name] && !taken.has(name)) {
        this.slots.set(assistant.id, name);
        return name;
      }
    }
    return null;
  }
  /**
   * A Hermes temporary member's slot: its own Chromium (in its own home, which goes
   * with the member), held under the member-slot limit of its kind, so at most
   * `memberSlotCount` headless and as many visible member browsers exist at once, as
   * on OpenClaw. Null while that many are held.
   */
  ownMemberSlot(assistant, profiles) {
    const name = agentProfileName(assistant.id);
    const entry = name && profiles[name];
    if (!entry?.member) return null;
    const held = [...this.slots.values(), ...this.releasing].filter(
      (slot) =>
        this.ownSlots.has(slot) && this.ownSlots.get(slot).headless === entry.headless,
    );
    if (held.length >= memberSlotCount) return null;
    this.slots.set(assistant.id, name);
    this.ownSlots.set(name, { directory: entry.directory, headless: entry.headless });
    return name;
  }
  /**
   * A Hermes member's slot after the member ended: a promoted member keeps its
   * browser and logins, its own from now on; any other end stops the browser and
   * discards its profile, as an OpenClaw member slot's data is.
   */
  async releaseOwnSlot(member, slot) {
    const { directory } = this.ownSlots.get(slot);
    this.ownSlots.delete(slot);
    if (member && personalEligible(member) && !inheritsFromLead(member)) return;
    this.release(slot);
    if (member && this.ready(member))
      await this.port(member)
        .request({ method: "POST", path: "/stop", query: { profile: slot } })
        .catch(() => {});
    if (directory) removeProfile(directory);
  }
  /**
   * Makes room for one more visible browser and calls `reserve` in the same
   * synchronous step as the final count, so two calls never pass the limit together.
   * Returns null, the name of the browser to stop for it (already released), or
   * false when every visible browser is busy and nothing was reserved.
   */
  async roomForVisible(reserve, name) {
    const visible = [...this.running.entries()].filter(([, e]) => !e.headless);
    if (visible.length < this.limit) {
      reserve();
      return null;
    }
    const idle = [];
    for (const [name, e] of visible.sort((a, b) => a[1].lastUse - b[1].lastUse)) {
      const unused = this.now() - e.lastUse;
      if (unused < this.busyMs || this.busy(e.assistantId)) continue;
      // An open window holds its browser at most `idleCapMs` long, as in the sweep.
      if (unused < this.idleCapMs && (await e.keeper?.inUse?.().catch(() => false)))
        continue;
      idle.push(name);
    }
    // Recounted after the awaits: another call may have taken or freed a place, or
    // launched this very profile already.
    if (this.running.has(name)) {
      reserve();
      return null;
    }
    const now = [...this.running.values()].filter((e) => !e.headless).length;
    if (now < this.limit) {
      reserve();
      return null;
    }
    const victim = idle.find((name) => this.running.has(name));
    if (!victim) return false;
    this.release(victim);
    reserve();
    return victim;
  }
  /** A launching call: the browser runs from now on, watched until it ends. */
  launched(name, entry, assistantId) {
    const current = this.running.get(name);
    if (current) {
      current.lastUse = this.now();
      return;
    }
    const record = {
      lastUse: this.now(),
      headless: entry.headless,
      assistantId,
      own: !!entry.own,
    };
    record.keeper = this.keeper(entry.cdpPort, {
      windows: !entry.headless,
      // A browser that ended (stopped elsewhere, crashed, never came up) is gone.
      onClose: () => {
        if (this.running.get(name) === record) this.release(name);
      },
    });
    this.running.set(name, record);
    record.keeper.start().catch(() => {});
    this.onChange();
  }
  release(name) {
    const entry = this.running.get(name);
    if (!entry) return;
    entry.keeper?.close();
    this.running.delete(name);
    this.onChange();
  }
  /** Stops the Gateway's browser for `name`; a failure leaves nothing running here. */
  async stop(name) {
    const owner = this.owner(name);
    this.release(name);
    if (!this.ready(owner)) return;
    await this.port(owner)
      .request({ method: "POST", path: "/stop", query: { profile: name } })
      .catch(() => {});
  }
  /** Idle stops, and the slots of members that ended. */
  async sweep() {
    for (const [name, entry] of [...this.running]) {
      const idle = this.now() - entry.lastUse;
      if (idle < this.idleMs) continue;
      // A window the owner has open keeps its browser, at most `idleCapMs` long.
      if (idle < this.idleCapMs && (await entry.keeper?.inUse?.().catch(() => false)))
        continue;
      if (this.running.get(name) === entry) await this.stop(name);
    }
    for (const [memberId, slot] of [...this.slots]) {
      let member = null;
      try {
        member = this.store.getAssistant(memberId);
      } catch {
        /* Removed. */
      }
      if (member && inheritsFromLead(member)) continue;
      // Held until its data is gone, so no other member gets it meanwhile.
      this.releasing.add(slot);
      this.slots.delete(memberId);
      try {
        if (this.ownSlots.has(slot)) {
          await this.releaseOwnSlot(member, slot);
          continue;
        }
        await this.stop(slot);
        const target =
          member && personalEligible(member) ? agentProfileName(member.id) : null;
        // A promoted member keeps its logins; any other end discards them.
        if (target && !fs.existsSync(this.profileDir(target)))
          moveProfile(this.profileDir(slot), this.profileDir(target));
        else removeProfile(this.profileDir(slot));
      } finally {
        this.releasing.delete(slot);
      }
    }
    // Slot data no member holds any more, for example after AgentPier restarted.
    const unheld = (name) =>
      slotPattern.test(name) &&
      ![...this.slots.values()].includes(name) &&
      !this.releasing.has(name) &&
      !this.running.has(name);
    for (const name of listProfiles(this.browserRoot()))
      if (unheld(name)) {
        this.releasing.add(name);
        try {
          if (this.ready()) await this.stop(name);
          // Checked again: a member may have taken the slot during the stop.
          this.releasing.delete(name);
          if (unheld(name)) removeProfile(this.profileDir(name));
        } finally {
          this.releasing.delete(name);
        }
      }
  }
  /** What the agent's settings show. */
  status(id) {
    const assistant = this.store.getAssistant(id);
    const name = inheritsFromLead(assistant)
      ? this.slots.get(assistant.id) || null
      : ownsProfile(assistant)
        ? agentProfileName(assistant.id)
        : null;
    const entry = name && this.profiles()[name];
    return {
      running: !!name && this.running.has(name),
      visible: !!entry && entry.headless === false,
      stored: !!name && fs.existsSync(this.profileDir(name)),
      resettable: !inheritsFromLead(assistant) && ownsProfile(assistant),
    };
  }
  /** Whether the agent's browser runs now, for the agents list. */
  isRunning(id) {
    const slot = this.slots.get(id);
    if (slot) return this.running.has(slot);
    const name = agentProfileName(id);
    return !!name && this.running.has(name);
  }
  /** Stops the agent's own browser, if it runs: its open tabs close, its profile stays. */
  async stopAgent(id) {
    const name = agentProfileName(id);
    if (name && this.running.has(name)) await this.stop(name);
  }
  /**
   * Stops the agent's browser and deletes its profile: logins, cookies, history.
   * An archived agent keeps its profile (archiving can be undone) and may reset it.
   */
  async reset(id) {
    const assistant = this.store.getAssistant(id);
    if (inheritsFromLead(assistant) || !ownsProfile(assistant))
      throw assistantProblem("invalid");
    const name = agentProfileName(assistant.id);
    if (!name) throw assistantProblem("invalid");
    await this.stop(name);
    removeProfile(this.profileDir(name));
    return this.status(id);
  }
}

function listProfiles(root) {
  try {
    return fs.readdirSync(root);
  } catch {
    return [];
  }
}
function removeProfile(directory) {
  fs.rmSync(directory, { recursive: true, force: true });
}
function moveProfile(from, to) {
  try {
    fs.renameSync(from, to);
  } catch (error) {
    if (error.code !== "ENOENT") removeProfile(from);
  }
}
