import { serverMessages } from "../../lib/i18n/de.js";
import { problem } from "../../lib/storage.js";
import { cliDriver } from "../clis/drivers.js";
import {
  parseModelPicker,
  currentModel,
  modelPromptReady,
  moreModelsRow,
  unsupportedModelPicker,
} from "./model-parser.js";
export { parseModelPicker, currentModel, modelPromptReady } from "./model-parser.js";
/** For a read while the session lock is held. */
const LOCKED_READ_TIMEOUT_MS = 1000;
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
const sameOption = (a, b) =>
  a && b && a.label === b.label && a.description === b.description;
/** An option's place in the arrow-key order; an expander row may sit in between. */
const position = (option) => option.position ?? Number(option.id);
const selectedOption = (menu) => menu?.options.find((x) => x.id === menu.selected);

/** A control bridge to the existing native picker, never a second model process. */
export class ModelController {
  /**
   * `apis`: by tool, the model control of a CLI that is not driven through its
   * terminal picker (opencode-models.js).
   */
  constructor({ sessions, timeout = 2200, apis = {} }) {
    this.sessions = sessions;
    this.apis = apis;
    this.timeout = timeout;
    this.known = new Map();
    this.pending = new Set();
    this.lists = new Map();
  }
  /**
   * A list the CLI shows a part of (`menu.window`, Codex) with the rows seen before
   * under the same title, in the list's order. Any other menu is returned as it is.
   */
  whole(id, menu) {
    if (!menu?.window) {
      this.lists.delete(id);
      return menu;
    }
    let list = this.lists.get(id);
    const differs = (option) => {
      const seen = list.rows.get(option.id);
      return seen && !sameOption(seen, option);
    };
    if (list?.title !== menu.title || menu.options.some(differs))
      this.lists.set(id, (list = { title: menu.title, rows: new Map() }));
    for (const option of menu.options) list.rows.set(option.id, option);
    const options = [...list.rows.values()].sort((a, b) => position(a) - position(b));
    return { ...menu, options };
  }
  state(id, tool, raw) {
    const menu = this.whole(id, parseModelPicker(tool, raw));
    const live = menu?.currentModel || (!menu ? currentModel(tool, raw) : null);
    if (live) this.known.set(id, live);
    if (menu || unsupportedModelPicker(tool, raw)) this.pending.add(id);
    else if (modelPromptReady(tool, raw)) this.pending.delete(id);
    return {
      currentModel: live || this.known.get(id) || null,
      currentSource: live ? "cli" : this.known.has(id) ? "confirmed" : null,
      picker: menu
        ? {
            token: menu.signature,
            title: menu.title,
            kind: menu.kind,
            options: menu.options,
            selected: menu.selected,
            searchable: menu.searchable,
          }
        : null,
      pending: !!menu || this.pending.has(id),
      notice:
        this.pending.has(id) && !menu
          ? serverMessages.models.additionalSelectionPending
          : null,
    };
  }
  /**
   * The model `session` shows right now, or null when the CLI does not say or only names
   * its default. For a caller that holds the session lock, with the screen `raw`: a
   * server gets a short limit.
   */
  async shown(session, raw) {
    const api = this.apis[session.tool];
    if (!api) return currentModel(session.tool, raw);
    const state = await api.state(session, { timeoutMs: LOCKED_READ_TIMEOUT_MS });
    return state.currentSource === "cli" && !state.isDefault ? state.currentModel : null;
  }
  assertModelChangeAllowed(session) {
    if (session.provider?.modelChangeRequiresRestart) {
      throw problem(serverMessages.models.providerContextAtStartup, 409);
    }
  }
  /**
   * Runs `native(tx)` under the lock all sessions share, or `remote(api, session)` for
   * a CLI with a model API: only its session is read under the lock, as its server may
   * take seconds to answer.
   */
  async control(id, { native, remote }, options) {
    let call = null;
    const result = await this.sessions.control(
      id,
      async (tx) => {
        const api = this.apis[tx.session.tool];
        if (!api) return native(tx);
        call = () => remote(api, tx.session);
      },
      options,
    );
    return call ? call() : result;
  }
  read(id) {
    const shown = ({ provider }, state) =>
      provider
        ? {
            ...state,
            configuration: provider,
            modelChangeRequiresRestart: provider.modelChangeRequiresRestart === true,
          }
        : state;
    return this.control(
      id,
      {
        native: async (tx) =>
          shown(tx.session, this.state(id, tx.session.tool, await tx.screen())),
        remote: async (api, session) => shown(session, await api.state(session)),
      },
      { allowStopped: true },
    );
  }
  async wait(tx, accept) {
    const end = Date.now() + this.timeout;
    let raw,
      previous,
      stable = 0;
    do {
      await sleep(50);
      raw = await tx.screen();
      const menu = parseModelPicker(tx.session.tool, raw);
      if (accept(menu, raw)) {
        stable = raw === previous ? stable + 1 : 0;
        if (stable >= 2) return raw;
      } else stable = 0;
      previous = raw;
    } while (Date.now() < end);
    return raw;
  }
  open(id) {
    const remote = (api, session) => {
      this.assertModelChangeAllowed(session);
      return api.open(session);
    };
    const native = async (tx) => {
      this.assertModelChangeAllowed(tx.session);
      const tool = tx.session.tool;
      const resized = tool === "claude" && (await tx.prepareModelPicker?.());
      const raw = resized
        ? await this.wait(tx, (menu, screen) => !!menu || modelPromptReady(tool, screen))
        : await tx.screen();
      const menu = parseModelPicker(tool, raw);
      if (menu)
        return this.state(
          id,
          tool,
          await this.reveal(id, tx, await this.expand(tx, raw)),
        );
      if (!modelPromptReady(tool, raw))
        throw problem(serverMessages.models.checkActionOrDraft, 409);
      this.state(id, tool, raw);
      this.pending.add(id);
      for (const step of cliDriver(tool).tui.modelPicker.openKeys) {
        if (step.type) await tx.type(step.type);
        if (step.pauseMs) await sleep(step.pauseMs);
        if (step.keys) await tx.keys(step.keys);
      }
      const shown = await this.wait(tx, (menu) => !!menu);
      const result = this.state(
        id,
        tool,
        await this.reveal(id, tx, await this.expand(tx, shown)),
      );
      if (!result.picker) result.notice = serverMessages.models.nativePickerNotRecognized;
      return result;
    };
    return this.control(id, { native, remote });
  }
  /**
   * Opens a collapsed "More models" row so the chat lists every model: arrows to
   * the row, Enter only once the row has the focus, and back to the model that was
   * selected. Any step the screen does not confirm stops with the screen as it is.
   */
  async expand(tx, raw) {
    const tool = tx.session.tool;
    const menu = parseModelPicker(tool, raw);
    const more = moreModelsRow(tool, raw);
    const origin = selectedOption(menu);
    if (!origin || !more || more.expanded || more.position <= position(origin))
      return raw;
    const steps = more.position - position(origin);
    const focused = (screen) => moreModelsRow(tool, screen)?.focused === true;
    await tx.keys(Array(steps).fill("Down"));
    let screen = await this.wait(tx, (_, next) => focused(next));
    // Enter on any other row would save that model as the default.
    if (!focused(screen) || !focused(await tx.screen())) return screen;
    await tx.keys(["Enter"]);
    const opened = (next) => focused(next) && moreModelsRow(tool, next).expanded;
    screen = await this.wait(tx, (_, next) => opened(next));
    if (!opened(screen)) return screen;
    await tx.keys(Array(steps).fill("Up"));
    return this.wait(tx, (next) => sameOption(selectedOption(next), origin));
  }
  /**
   * Walks a list the CLI shows a part of to both ends, so the chat lists every row,
   * and back to the row that was selected. The way down ends where the CLI would no
   * longer show which rows it lists (`window.last`: Codex's 16th). A step the screen
   * does not confirm stops with the screen as it is.
   */
  async reveal(id, tx, raw) {
    const tool = tx.session.tool;
    let menu = parseModelPicker(tool, raw);
    const origin = selectedOption(menu);
    if (!menu?.window || !origin) return raw;
    const { title } = menu;
    let screen = raw;
    /** Moves the selection to the row at `target`; false when the screen does not show it there. */
    const move = async (target) => {
      const steps = target - position(selectedOption(menu));
      if (!steps) return true;
      const reached = (next) =>
        next?.title === title && position(selectedOption(next) || {}) === target;
      await tx.keys(Array(Math.abs(steps)).fill(steps > 0 ? "Down" : "Up"));
      screen = await this.wait(tx, reached);
      const next = parseModelPicker(tool, screen);
      if (!reached(next)) return false;
      this.whole(id, (menu = next));
      return true;
    };
    this.whole(id, menu);
    for (const [edge, step] of [
      ["below", 1],
      ["above", -1],
    ])
      for (
        let rounds = 0;
        menu.window?.[edge] && !(step > 0 && menu.window.last) && rounds < 20;
        rounds++
      )
        if (!(await move(position(menu.options.at(step > 0 ? -1 : 0)) + step)))
          return screen;
    await move(position(origin));
    return screen;
  }
  select(id, { token, optionId } = {}) {
    const remote = (api, session) => {
      this.assertModelChangeAllowed(session);
      return api.select(session, { token, optionId });
    };
    const native = async (tx) => {
      this.assertModelChangeAllowed(tx.session);
      const tool = tx.session.tool;
      let raw = await tx.screen();
      let menu = parseModelPicker(tool, raw);
      if (!menu || typeof token !== "string" || menu.signature !== token)
        throw problem(serverMessages.models.pickerChangedReopen, 409);
      const option = this.whole(id, menu).options.find((x) => x.id === optionId);
      if (!option || menu.selected === null)
        throw problem(serverMessages.models.invalidSelection);
      this.state(id, tool, raw);
      const steps = position(option) - position(selectedOption(menu));
      if (steps) {
        await tx.keys(Array(Math.abs(steps)).fill(steps > 0 ? "Down" : "Up"));
        raw = await this.wait(
          tx,
          (next) =>
            next?.title === menu.title &&
            sameOption(
              next.options.find((x) => x.id === next.selected),
              option,
            ),
        );
        const next = parseModelPicker(tool, raw);
        if (
          !next ||
          next.title !== menu.title ||
          !sameOption(
            next.options.find((x) => x.id === next.selected),
            option,
          )
        )
          throw problem(serverMessages.models.pickerChangedReopen, 409);
        menu = next;
      }
      if (parseModelPicker(tool, await tx.screen())?.signature !== menu.signature)
        throw problem(serverMessages.models.pickerChangedReopen, 409);
      // Exactly one confirmation. A subsequent effort or consent dialog is a separate action.
      await tx.keys([menu.selectKey]);
      this.pending.add(id);
      return this.state(
        id,
        tool,
        await this.wait(
          tx,
          (next, screen) =>
            next?.signature !== menu.signature &&
            (!!next || modelPromptReady(tool, screen)),
        ),
      );
    };
    return this.control(id, { native, remote });
  }
  cancel(id, { token } = {}) {
    const remote = (api, session) => api.cancel(session, { token });
    const native = async (tx) => {
      const raw = await tx.screen();
      const menu = parseModelPicker(tx.session.tool, raw);
      if (!menu || menu.signature !== token)
        throw problem(serverMessages.models.pickerChangedCheckTerminal, 409);
      await tx.keys(["Escape"]);
      const shown = await this.wait(
        tx,
        (next, screen) =>
          next?.signature !== menu.signature &&
          (!!next || modelPromptReady(tx.session.tool, screen)),
      );
      // Esc in a reasoning list leads back to the model list.
      return this.state(id, tx.session.tool, await this.reveal(id, tx, shown));
    };
    return this.control(id, { native, remote });
  }
  search(id, { token, query } = {}) {
    const remote = (api, session) => {
      this.assertModelChangeAllowed(session);
      return api.search(session, { token, query });
    };
    const native = async (tx) => {
      this.assertModelChangeAllowed(tx.session);
      const raw = await tx.screen();
      const menu = parseModelPicker(tx.session.tool, raw);
      if (!menu?.searchable || menu.signature !== token)
        throw problem(serverMessages.models.pickerChangedReopen, 409);
      if (typeof query !== "string" || query.length > 80 || /[\x00-\x1f\x7f]/.test(query))
        throw problem(serverMessages.models.invalidSearch);
      this.pending.add(id);
      await tx.keys(["C-e", "C-u"]);
      if (query) await tx.type(query);
      return this.state(
        id,
        tx.session.tool,
        await this.wait(tx, (next) => !!next?.searchable),
      );
    };
    return this.control(id, { native, remote });
  }
  /**
   * `nativeMenus`: the caller handles a picker opened in the terminal (close
   * or wait); only a selection AgentPier started still has to finish first.
   */
  guardInput(id, session, raw, { nativeMenus = false } = {}) {
    const menu =
      !nativeMenus &&
      (parseModelPicker(session.tool, raw) || unsupportedModelPicker(session.tool, raw));
    if (menu || (this.pending.has(id) && !modelPromptReady(session.tool, raw)))
      throw problem(serverMessages.models.completeSelectionFirst, 409);
    this.pending.delete(id);
  }
  remove(id) {
    this.known.delete(id);
    this.pending.delete(id);
    this.lists.delete(id);
    for (const api of Object.values(this.apis)) api.remove(id);
  }
}
