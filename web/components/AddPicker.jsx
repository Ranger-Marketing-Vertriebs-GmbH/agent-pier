import React, { useEffect, useId, useReducer, useRef, useState } from "react";
import AnchoredSelect from "./AnchoredSelect.jsx";
import ErrorMessage from "./ErrorMessage.jsx";
import Icon from "./Icon.jsx";
import {
  defaultRowLimit,
  enterRow,
  filterCandidates,
  initialPickerState,
  isSelectable,
  itemsToAdd,
  keyIntent,
  markGranted,
  pickerReducer,
  searchDelay,
  visibleRows,
  withTyped,
} from "./add-picker.js";
import { addPickerCopy as copy } from "../lib/i18n/messages/components.js";
import { commonCopy } from "../lib/i18n/messages/common.js";
import "./add-picker.css";

// How long the list waits for the click of a press that ended outside it. Browsers
// deliver a tap's click within a few milliseconds of its end; 350 ms also covers an
// engine that still waits for a second tap.
const clickWait = 350;

const asResult = (result) =>
  Array.isArray(result)
    ? { items: result, total: result.length }
    : { items: result?.items ?? [], total: result?.total ?? result?.items?.length ?? 0 };

/**
 * The inline add field: the last row of a list card (docs/ui-guide.md#rows-and-controls).
 * Typing filters `candidates` ({ id, name, sub?, group?, granted? }) or, with an async
 * `search(query, { signal })` (stable identity, returns items or { items, total }), asks
 * the server after a short pause. Rows are checked in an attached listbox; already
 * `granted` ids stay visible but disabled. `modes` ({ value, label }) offers one mode
 * for all new items. `onAdd(items, mode)` hands the choice to the caller's draft.
 * With `direct` a click, Space or Enter adds the row at once, the typed text is
 * cleared and the list stays open: no checking first and no footer, for a caller
 * whose own Save confirms the change.
 * `custom(text)` lets the owner add what the list does not hold: it returns the
 * candidate the typed text stands for, or null while it is not a valid one. `onQuery`
 * tells the caller what is typed, so its Save can refuse text that was never added.
 */
export default function AddPicker({
  typeLabel,
  candidates = [],
  search,
  granted,
  grantedLabel = copy.alreadyGranted,
  modes,
  defaultMode,
  onAdd,
  limit = defaultRowLimit,
  disabled = false,
  direct = false,
  custom,
  onQuery,
}) {
  const id = useId();
  const listId = `${id}-list`;
  const optionId = (index) => `${id}-option-${index}`;
  const root = useRef(null),
    input = useRef(null);
  const [state, dispatch] = useReducer(
    pickerReducer,
    defaultMode ?? modes?.[0]?.value ?? null,
    initialPickerState,
  );
  const [remote, setRemote] = useState({ items: [], total: 0, busy: false, error: "" });

  const matches = markGranted(
    search ? remote.items : filterCandidates(candidates, state.query),
    granted,
  );
  const total = search ? Math.max(remote.total, matches.length) : matches.length;
  const shown = visibleRows(matches, limit).rows;
  const hidden = Math.max(0, total - shown.length);
  const typed = (state.query.trim() && custom?.(state.query.trim())) || null;
  const rows = withTyped(shown, matches, typed);
  const selectedIds = new Set(state.selected.map((item) => item.id));
  const activeRow = state.open ? rows[state.active] : undefined;

  useEffect(() => {
    if (!search || !state.open) return undefined;
    const controller = new AbortController();
    setRemote((current) => ({ ...current, busy: true, error: "" }));
    const timer = setTimeout(async () => {
      try {
        const result = asResult(await search(state.query, { signal: controller.signal }));
        if (!controller.signal.aborted) setRemote({ ...result, busy: false, error: "" });
      } catch {
        if (!controller.signal.aborted)
          setRemote({ items: [], total: 0, busy: false, error: copy.searchFailed });
      }
    }, searchDelay);
    return () => {
      clearTimeout(timer);
      controller.abort();
    };
  }, [search, state.query, state.open]);

  useEffect(() => onQuery?.(state.query), [onQuery, state.query]);

  useEffect(() => {
    if (activeRow)
      document
        .getElementById(optionId(state.active))
        ?.scrollIntoView({ block: "nearest" });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [state.active, state.open]);

  useEffect(() => {
    if (!state.open || state.selected.length) return undefined;
    // A click elsewhere closes an untouched list; checked items keep it open. The
    // list lies in the page's flow, so closing it at once would move a control below
    // it away from under the pointer and that press's click would be lost. It
    // therefore closes after the click of the press was delivered. A touch delivers
    // its click in a later task than its end, so the end of the press only starts a
    // short wait for that click; a press that ends in none (a drag, a long press)
    // closes the list when the wait is over, and one the browser takes over (a
    // scroll) at once.
    let timer = null;
    const closeAfter = (ms) => {
      clearTimeout(timer);
      timer = setTimeout(() => dispatch({ type: "close" }), ms);
    };
    const clicked = () => {
      release();
      closeAfter(0);
    };
    // The click may still come: only the wait for it begins.
    const ended = () => {
      unpress();
      closeAfter(clickWait);
    };
    const unpress = () => {
      document.removeEventListener("pointerup", ended, true);
      document.removeEventListener("pointercancel", clicked, true);
    };
    const release = () => {
      unpress();
      document.removeEventListener("click", clicked, true);
    };
    const outside = (event) => {
      // A new press ends the wait of the one before; inside, the list stays.
      release();
      clearTimeout(timer);
      if (root.current?.contains(event.target)) return;
      document.addEventListener("click", clicked, true);
      document.addEventListener("pointerup", ended, true);
      document.addEventListener("pointercancel", clicked, true);
    };
    document.addEventListener("pointerdown", outside);
    return () => {
      document.removeEventListener("pointerdown", outside);
      release();
      clearTimeout(timer);
    };
  }, [state.open, state.selected.length]);

  function finish(items) {
    if (items?.length) onAdd(items, state.mode);
    dispatch({ type: "reset" });
    input.current?.focus();
  }

  function addNow(row) {
    if (!isSelectable(row)) return;
    onAdd([row], state.mode);
    dispatch({ type: "added" });
  }

  function onKeyDown(event) {
    const intent = keyIntent(event.key, state);
    if (!intent) return;
    if (intent === "clear") {
      if (!state.query && !state.selected.length) return;
      finish();
    } else if (intent === "close") {
      dispatch({ type: "close" });
    } else if (direct && (intent === "toggle" || intent === "add")) {
      addNow(intent === "add" ? enterRow(state, rows, typed) : rows[state.active]);
    } else if (intent === "toggle") {
      dispatch({ type: "toggleActive", rows });
    } else if (intent === "add") {
      const items = itemsToAdd(state, rows);
      const row = enterRow(state, rows, typed);
      if (items.length) finish(items);
      else if (isSelectable(row)) finish([row]);
    } else {
      dispatch({ type: "move", intent, rows });
    }
    event.preventDefault();
    event.stopPropagation();
  }

  function onPanelKeyDown(event) {
    // Escape from the mode select or a footer button closes and returns to the field.
    if (event.key !== "Escape" || event.target === input.current) return;
    event.preventDefault();
    event.stopPropagation();
    dispatch({ type: "close" });
    input.current?.focus();
  }

  const status = remote.busy ? copy.searching : copy.matches(total);

  return (
    <div
      className="add-picker"
      ref={root}
      onKeyDown={onPanelKeyDown}
      // The on-screen keyboard keeps the field and the top of its list in view.
      data-keyboard-reveal=""
    >
      <div className="list-row add-picker-field">
        <Icon name="plus" size={16} className="add-picker-plus" />
        <input
          ref={input}
          type="text"
          role="combobox"
          aria-label={copy.fieldLabel(typeLabel)}
          aria-expanded={state.open}
          aria-controls={listId}
          aria-autocomplete="list"
          aria-activedescendant={activeRow ? optionId(state.active) : undefined}
          placeholder={copy.placeholder(typeLabel)}
          value={state.query}
          disabled={disabled}
          maxLength={200}
          autoComplete="off"
          autoCorrect="off"
          autoCapitalize="none"
          spellCheck={false}
          onChange={(event) => dispatch({ type: "query", query: event.target.value })}
          onClick={() => dispatch({ type: "open" })}
          onKeyDown={onKeyDown}
        />
        <span className="add-picker-count" role="status">
          {state.open ? status : ""}
        </span>
      </div>
      {state.open && (
        <div className="add-picker-panel">
          <div
            id={listId}
            role="listbox"
            aria-multiselectable="true"
            aria-label={copy.listLabel(typeLabel)}
            aria-busy={remote.busy || undefined}
            tabIndex={-1}
            // Clicks keep the focus in the field (active descendant pattern).
            onMouseDown={(event) => event.preventDefault()}
            className="add-picker-options"
          >
            {rows.map((row, index) => {
              const checked = row.granted || selectedIds.has(row.id);
              return (
                <div
                  key={row.id}
                  id={optionId(index)}
                  role="option"
                  aria-selected={checked}
                  aria-disabled={row.granted || undefined}
                  className={[
                    "add-picker-option",
                    index === state.active ? "is-active" : "",
                    row.granted ? "is-granted" : "",
                  ]
                    .filter(Boolean)
                    .join(" ")}
                  onClick={() =>
                    direct ? addNow(row) : dispatch({ type: "toggle", candidate: row })
                  }
                >
                  <span className="add-picker-check" data-checked={checked} />
                  <span className="add-picker-text">
                    <span className="add-picker-name">
                      {row.typed ? copy.addTyped(row.name) : row.name}
                    </span>
                    {row.sub && <span className="add-picker-sub">{row.sub}</span>}
                  </span>
                  {row.granted ? (
                    <span className="add-picker-meta">{grantedLabel}</span>
                  ) : (
                    row.group && <span className="add-picker-meta">{row.group}</span>
                  )}
                </div>
              );
            })}
          </div>
          {!rows.length && !remote.busy && !remote.error && (
            <p className="add-picker-note">{copy.noMatches}</p>
          )}
          {hidden > 0 && <p className="add-picker-note">{copy.more(hidden)}</p>}
          <ErrorMessage error={remote.error} className="error add-picker-note" />
          {!direct && (
            <div className="add-picker-footer">
              {modes?.length > 0 && (
                <div className="add-picker-mode">
                  <span aria-hidden="true">{copy.mode}</span>
                  <AnchoredSelect
                    label={copy.modeLabel}
                    value={state.mode}
                    options={modes}
                    onChange={(mode) => dispatch({ type: "mode", mode })}
                  />
                </div>
              )}
              <div className="add-picker-actions">
                <button
                  type="button"
                  className="button secondary compact"
                  onClick={() => finish()}
                >
                  {commonCopy.cancel}
                </button>
                <button
                  type="button"
                  className="button primary compact"
                  disabled={!state.selected.length}
                  onClick={() => finish(state.selected)}
                >
                  {copy.add(state.selected.length)}
                </button>
              </div>
            </div>
          )}
        </div>
      )}
    </div>
  );
}
