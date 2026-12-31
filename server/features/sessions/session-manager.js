import { removeSession } from "./session-removal.js";
import { recordManualInput } from "./manual-input-guard.js";
import { prepareModelViewport } from "../models/model-viewport.js";
import {
  drainSessionLists,
  getSessionList,
  getSessions,
  listSessionNames,
} from "./session-list.js";
import { SessionOperations } from "./session-operations.js";
import { SessionMetadataCache } from "./session-metadata-cache.js";
import { sendSlashCommand } from "./session-slash-command.js";
import { inputChat, withChatInput } from "./session-chat-input.js";
import { serverMessages } from "../../lib/i18n/de.js";
import { buildSessionLaunch } from "./session-creation.js";
import { assertInteractiveSession } from "../pipelines/native-session.js";
import { validId, validName, dimensions, textInput } from "./session-validation.js";
import {
  safeEnvironment,
  execute,
  privateWrite,
  resolveCommand,
} from "./session-process-runtime.js";
import { replaceSession, blocksTerminalInput } from "./session-replacement.js";
import {
  readTmuxServer,
  sameTmuxServer,
  tmuxServerGone,
} from "./tmux-server-identity.js";
import { captureStyled, legacyTmux, styledScreen } from "./styled-screen.js";
import { SESSION_PREFIX, tmuxFormatLiteral, tmuxSocketPath } from "./tmux-naming.js";
import { PANE_STATE_FORMAT, paneStatus, snapshotConfirms } from "./tmux-pane-state.js";
import { randomUUID } from "node:crypto";
import { chmod, lstat, mkdir, readFile, rm } from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";
import * as pty from "node-pty";
const launcher = fileURLToPath(new URL("../../terminal-launcher.js", import.meta.url));
const failure = (message, status = 400) => Object.assign(new Error(message), { status });
/** Creates a private directory owned by this user, or refuses an unsafe one. */
async function privateDirectory(directory) {
  await mkdir(directory, { recursive: true, mode: 0o700 });
  const info = await lstat(directory);
  if (!info.isDirectory() || (process.getuid && info.uid !== process.getuid()))
    throw new Error("Unsafe terminal storage directory");
  await chmod(directory, 0o700);
}
/** One private tmux server per data directory. Closing a manager only detaches its clients. */
export class SessionManager {
  constructor({
    dataDir,
    tmuxPath = "tmux",
    onStopped = () => {},
    onRemoving = () => {},
  }) {
    if (typeof dataDir !== "string" || !path.isAbsolute(dataDir))
      throw failure("Invalid data directory");
    this.directory = path.join(path.resolve(dataDir), "sessions");
    this.socketPath = tmuxSocketPath(dataDir);
    this.tmuxPath = resolveCommand(tmuxPath);
    this.configPath = path.join(this.directory, "tmux.conf");
    this.clients = new Set();
    this.onStopped = onStopped;
    this.onRemoving = onRemoving;
    this.onInterrupted = () => {};
    this.reconciledStops = new Set();
    this.replacing = new Set();
    this.pendingTerminalInput = new Set();
    this.operations = new SessionOperations(() => this.ready);
    this.records = new SessionMetadataCache();
    this.ready = this.initialize();
  }
  async initialize() {
    for (const directory of [this.directory, path.dirname(this.socketPath)])
      await privateDirectory(directory);
    await privateWrite(
      this.directory,
      "tmux.conf",
      // Enable OSC 52 clipboard; cap shared history (50000 lines exhausted RAM).
      // Touch scrolling in terminal-touch.js assumes tmux's default wheel bindings.
      'set -g remain-on-exit on\nset -g default-shell /bin/sh\nset -g prefix None\nset -g history-limit 10000\nset -g status off\nset -g mouse on\nset -g default-terminal "tmux-256color"\nset -g set-clipboard on\nset -as terminal-features ",*:clipboard"\nset -g exit-empty off\nset -g escape-time 0\n',
    );
    // The program's release, until a server says its own: one that is already running may
    // be older than the program after an upgrade.
    this.legacyTmux = legacyTmux(await execute(this.tmuxPath, ["-V"]).catch(() => ""));
    await readTmuxServer(this).catch(() => {});
  }
  /** Ends the session's tmux session; only with `strict` can a failure surface. */
  async killSession(id, { strict = false } = {}) {
    try {
      await this.tmux(["kill-session", "-t", this.target(id)]);
    } catch (error) {
      if (strict) throw error;
    }
  }
  sessionName(id) {
    return `${SESSION_PREFIX}${validId(id)}`;
  }
  serial(operation, id) {
    return this.operations.run(operation, id);
  }
  target(id) {
    return `=${this.sessionName(id)}`;
  }
  file(id) {
    return path.join(this.directory, `${validId(id)}.json`);
  }
  tmux(args, options) {
    return execute(
      this.tmuxPath,
      // -u: a title comes back as it is, without a UTF-8 locale too.
      ["-u", "-S", this.socketPath, "-f", this.configPath, ...args],
      { cwd: this.directory, ...options },
    );
  }
  async metadata(id) {
    try {
      return await this.records.read(this.file(id));
    } catch (error) {
      if (error.code === "ENOENT") throw failure(serverMessages.sessions.notFound, 404);
      throw error;
    }
  }
  async save(session) {
    const filename = `${validId(session.id)}.json`;
    await privateWrite(this.directory, filename, JSON.stringify(session, null, 2));
    this.records.forget(this.file(session.id));
  }
  /** The visible screen of a pane with its styles, as the CLIs' readers expect it. */
  async styledScreen(target) {
    return styledScreen(this, await this.tmux(captureStyled(this, target)));
  }
  async capture(id) {
    return this.tmux(["capture-pane", "-p", "-t", `${this.target(id)}:0.0`, "-S", "-"]);
  }
  async remember(id) {
    const text = await this.capture(id);
    await privateWrite(this.directory, `${id}.screen`, text);
    return text;
  }
  async reconcileStopped(session) {
    if (this.reconciledStops.has(session.id)) return;
    await this.onStopped(session);
    this.reconciledStops.add(session.id);
  }
  async serverLost(session, error) {
    if (session.status !== "running") return false;
    if (tmuxServerGone(error.message)) return true;
    if (!session.tmuxServer) return false;
    // Only a successfully read, different identity means a replaced server. An empty
    // answer (live server, no sessions) or a failing probe is not evidence of loss.
    const current = await readTmuxServer(this).catch(() => null);
    return !!current && !sameTmuxServer(session.tmuxServer, current);
  }
  /** The pane state tmux reports now, and whether a missing pane means a lost server. */
  async readPaneState(session, id) {
    const readState = async () =>
      (
        await this.tmux([
          "list-panes",
          "-t",
          `${this.target(id)}:`,
          "-F",
          PANE_STATE_FORMAT,
        ])
      ).trim();
    try {
      let state = await readState();
      if (state === "1||") {
        // tmux 3.4 + utempter can lose SIGCHLD. A no-output job wakes its reaper.
        // https://github.com/tmux/tmux/issues/4559
        await this.tmux(["run-shell", "-t", `${this.target(id)}:0.0`, ":"]);
        state = await readState();
      }
      return { state, lost: false };
    } catch (error) {
      // Only a missing pane/server means stopped; executable/permission failures must surface.
      if (
        !tmuxServerGone(error.message) &&
        !/can't find|no current target/i.test(error.message)
      )
        throw error;
      return { state: null, lost: await this.serverLost(session, error) };
    }
  }
  /**
   * The session with its status reconciled against tmux. `panes`, a list's shared
   * snapshot, spares the tmux process when it only confirms the stored status.
   */
  async current(id, panes) {
    const session = await this.metadata(id);
    const snapshot = panes?.get(this.sessionName(id)) ?? null;
    const { state, lost } =
      panes && snapshotConfirms(session, snapshot)
        ? { state: snapshot, lost: false }
        : await this.readPaneState(session, id);
    const { status, exit } = paneStatus(state);
    let interrupted = false;
    // A live pane disproves a transient interruption; a later self-exit must not resume.
    if (status === "running" && session.interruption) {
      delete session.interruption;
      await this.save(session);
    }
    if (session.status !== status || (exit !== undefined && session.exitCode !== exit)) {
      // A waiting or running reload is the owner's own relaunch: it brings the
      // session back, so automatic resume must not start a second one.
      if (
        lost &&
        status === "stopped" &&
        !["waiting", "reloading"].includes(session.reload?.state)
      ) {
        session.interruption = {
          cause: "tmux-server-lost",
          at: new Date().toISOString(),
          resume: "pending",
        };
        interrupted = true;
      }
      session.status = status;
      if (exit !== undefined && Number.isFinite(exit)) session.exitCode = exit;
      if (state !== null && status === "stopped") await this.remember(id);
      await this.save(session);
    }
    if (interrupted) {
      // Never call back inside the per-session lock: the callback reads sessions.
      const copy = structuredClone(session);
      setImmediate(() => Promise.resolve(this.onInterrupted(copy)).catch(() => {}));
    }
    if (
      status === "stopped" &&
      !["waiting", "reloading", "failed"].includes(session.reload?.state)
    )
      await this.reconcileStopped(session);
    return session;
  }
  async create(options) {
    return this.serial(async () => {
      const { id, launchFile, session } = await buildSessionLaunch(this, options);
      try {
        // Execute the launcher directly: an old tmux daemon may retain a deleted
        // release cwd, which makes an intermediate shell emit getcwd errors.
        // Arguments and credentials stay in the private, one-use payload.
        await this.tmux([
          "new-session",
          "-d",
          "-s",
          this.sessionName(id),
          "-c",
          tmuxFormatLiteral(session.cwd),
          "-x",
          "120",
          "-y",
          "35",
          process.execPath,
          launcher,
          launchFile,
        ]);
      } catch (error) {
        await rm(launchFile, { force: true });
        await rm(this.file(id), { force: true });
        throw error;
      }
      const server = await readTmuxServer(this).catch(() => null);
      if (server) {
        session.tmuxServer = server;
        await this.save(session);
      }
      return session;
    });
  }
  updateReload(id, reload) {
    return this.serial(async () => {
      const session = await this.metadata(id);
      session.reload = reload;
      await this.save(session);
    }, id);
  }
  setInterruption(id, interruption) {
    return this.serial(async () => {
      const session = await this.metadata(id);
      if (interruption) session.interruption = interruption;
      else delete session.interruption;
      await this.save(session);
      return session;
    }, id);
  }
  /**
   * The managed tools (session-tools.js) session `id` is granted from its next launch
   * on: a reload attaches them. An empty list removes the grant.
   */
  setToolAccess(id, tools) {
    return this.serial(async () => {
      const session = await this.metadata(id);
      if (tools.length) session.toolAccess = [...tools];
      else delete session.toolAccess;
      await this.save(session);
      return session;
    }, id);
  }
  /** Records a missing start commit (legacy sessions); never overwrites one. */
  setStartCommit(id, sha, source) {
    return this.serial(async () => {
      const session = await this.metadata(id);
      if (!session.startCommit) {
        session.startCommit = sha;
        session.startCommitSource = source;
        await this.save(session);
      }
      return session;
    }, id);
  }
  replace(id, prepare, beforeStop) {
    this.replacing.add(id);
    return this.serial(() => replaceSession(this, id, prepare, beforeStop)).finally(() =>
      this.replacing.delete(id),
    );
  }
  list() {
    return getSessionList(this);
  }
  /** The sessions of `ids` as list() shows them; unknown ones are left out. */
  some(ids) {
    return getSessions(this, ids);
  }
  /** IDs and names from stored metadata only (artifact search). */
  names() {
    return listSessionNames(this.directory);
  }
  get(id) {
    return this.serial(() => this.current(id), id);
  }
  rename(id, name) {
    return this.serial(async () => {
      const session = await this.current(id);
      session.name = validName(name);
      // The owner's own name: no longer the generated one in another language.
      delete session.nameKey;
      delete session.nameArgs;
      await this.save(session);
      return session;
    }, id);
  }
  stop(id) {
    return this.serial(async () => {
      const session = await this.current(id);
      try {
        await this.remember(id);
      } catch (error) {
        if (session.status === "running") throw error;
      }
      await this.killSession(id, { strict: session.status === "running" });
      this.pendingTerminalInput.delete(id);
      session.status = "stopped";
      delete session.interruption;
      if (session.reload)
        session.reload = { ...session.reload, state: "idle", nativeId: null };
      await this.reconcileStopped(session);
      await this.save(session);
      return session;
    }, id);
  }
  remove(id) {
    return removeSession(this, id).finally(() =>
      this.records.forget(path.join(this.directory, `${id}.json`)),
    );
  }
  screen(id) {
    return this.serial(async () => {
      await this.current(id);
      try {
        return await this.remember(id);
      } catch (error) {
        try {
          return await readFile(path.join(this.directory, `${id}.screen`), "utf8");
        } catch (readError) {
          if (readError.code === "ENOENT") return "";
          throw readError;
        }
      }
    }, id);
  }
  // `reloading`: also while a reload waits for its CLI (account-switch-startup.js).
  control(id, operation, { allowStopped = false, reloading = false } = {}) {
    return this.serial(async () => {
      const session = await this.current(id);
      assertInteractiveSession(session);
      if (!reloading && session.reload?.state === "reloading")
        throw failure(serverMessages.sessions.reloading, 409);
      if (session.tool === "shell")
        throw failure(serverMessages.sessions.shellModelPickerUnavailable, 409);
      if (session.purpose === "login")
        throw failure(serverMessages.sessions.loginModelPickerUnavailable, 409);
      if (!allowStopped && session.status !== "running")
        throw failure(serverMessages.sessions.stopped, 409);
      const target = `${this.target(id)}:0.0`;
      return operation({
        session,
        prepareModelPicker: () => prepareModelViewport(this, target),
        screen: () =>
          this.styledScreen(target).catch((error) => {
            if (session.status === "stopped") return "";
            throw error;
          }),
        keys: async (keys) => {
          if (
            !Array.isArray(keys) ||
            keys.length > 100 ||
            keys.some(
              (key) =>
                ![
                  "M-p",
                  "C-x",
                  "m",
                  "Up",
                  "Down",
                  "Enter",
                  "Escape",
                  "s",
                  "t",
                  "C-e",
                  "C-u",
                ].includes(key),
            )
          )
            throw failure(serverMessages.sessions.invalidControlKeys);
          if (keys.length) await this.tmux(["send-keys", "-t", target, ...keys]);
        },
        type: async (text) => {
          textInput(text);
          if (text) await this.tmux(["send-keys", "-l", "-t", target, "--", text]);
        },
      });
    }, id);
  }
  withChatInput(id, operation) {
    return withChatInput(this, id, operation);
  }
  inputChat(id, text, beforeInput, options) {
    return inputChat(this, id, text, beforeInput, options);
  }
  input(id, text, submit = false, beforeInput) {
    if (this.replacing.has(id))
      return Promise.reject(failure(serverMessages.sessions.reloading, 409));
    return this.serial(async () => {
      textInput(text);
      if (typeof submit !== "boolean")
        throw failure(serverMessages.sessions.invalidSubmitFlag);
      const session = await this.current(id);
      if (session.reload?.state === "reloading")
        throw failure(serverMessages.sessions.reloading, 409);
      if (session.status !== "running")
        throw failure(serverMessages.sessions.stopped, 409);
      assertInteractiveSession(session);
      if (beforeInput)
        await beforeInput(session, await this.styledScreen(`${this.target(id)}:0.0`));
      if (await sendSlashCommand(this, session, text, submit)) return;
      if (text) {
        const buffer = `${SESSION_PREFIX}${randomUUID()}`;
        await this.tmux(["load-buffer", "-b", buffer, "-"], { input: text });
        try {
          await this.tmux([
            "paste-buffer",
            "-d",
            "-p",
            "-r",
            "-b",
            buffer,
            "-t",
            `${this.target(id)}:0.0`,
          ]);
        } catch (error) {
          await this.tmux(["delete-buffer", "-b", buffer]).catch(() => {});
          throw error;
        }
      }
      if (submit) await this.tmux(["send-keys", "-t", `${this.target(id)}:0.0`, "Enter"]);
    }, id);
  }
  attach(id, { cols = 120, rows = 35, onData = () => {}, onExit = () => {} } = {}) {
    return this.serial(async () => {
      dimensions(cols, rows);
      const session = await this.current(id);
      const present = await this.tmux(["has-session", "-t", this.target(id)]).then(
        () => true,
        () => false,
      );
      if (session.status === "stopped") {
        const text = present
          ? await this.tmux([
              "capture-pane",
              "-e",
              "-p",
              "-t",
              `${this.target(id)}:0.0`,
              "-S",
              "-",
            ])
          : await readFile(path.join(this.directory, `${id}.screen`), "utf8").catch(
              () => "",
            );
        queueMicrotask(() => {
          onData(text.replaceAll("\n", "\r\n"));
          onExit({ exitCode: session.exitCode ?? 0 });
        });
        return { write() {}, resize() {}, dispose() {} };
      }
      // The browser always speaks UTF-8, even when launchd supplies no locale.
      const terminal = pty.spawn(
        this.tmuxPath,
        ["-u", "-S", this.socketPath, "attach-session", "-t", this.target(id)],
        {
          name: "xterm-256color",
          cols,
          rows,
          cwd: this.directory,
          env: { ...safeEnvironment(), TERM: "xterm-256color" },
        },
      );
      let disposed = false;
      const inputState = {};
      // Until the tmux client draws, the PTY is still in line mode and would turn
      // Enter (CR) into Ctrl-J (NL) and echo the keys: hold input until then.
      let drawn = false;
      let open;
      const opened = new Promise((resolve) => (open = resolve));
      // Registered before any held write, so the order of writes never changes.
      opened.then(() => (drawn = true));
      const first = terminal.onData(() => {
        first.dispose();
        open();
      });
      // A client that draws nothing must not swallow the keyboard for good.
      const patience = setTimeout(open, 3000);
      patience.unref();
      opened.then(() => clearTimeout(patience));
      const data = terminal.onData(onData);
      const exit = terminal.onExit((event) => {
        open();
        this.clients.delete(client);
        data.dispose();
        onExit(event);
      });
      const client = {
        sessionId: id,
        write: (text) => {
          textInput(text);
          assertInteractiveSession(session);
          if (this.replacing.has(id))
            return Promise.reject(failure(serverMessages.sessions.reloading, 409));
          const send = () =>
            this.serial(async () => {
              if (disposed) return;
              if (blocksTerminalInput(await this.metadata(id)))
                throw failure(serverMessages.sessions.reloading, 409);
              await recordManualInput(this, session, text, inputState);
              terminal.write(text);
            }, id);
          return drawn ? send() : opened.then(send);
        },
        resize: (nextCols, nextRows) => {
          dimensions(nextCols, nextRows);
          if (!disposed) terminal.resize(nextCols, nextRows);
        },
        dispose: () => {
          if (disposed) return;
          disposed = true;
          open();
          first.dispose();
          data.dispose();
          exit.dispose();
          this.clients.delete(client);
          terminal.kill();
        },
      };
      this.clients.add(client);
      return client;
    }, id);
  }
  async close() {
    await drainSessionLists(this);
    await this.operations.drain();
    for (const client of [...this.clients]) client.dispose();
  }
}
