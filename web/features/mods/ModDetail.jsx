import React, { useCallback, useEffect, useId, useState } from "react";
import ConfirmDialog from "../../components/ConfirmDialog.jsx";
import ErrorMessage from "../../components/ErrorMessage.jsx";
import GroupLabel from "../../components/GroupLabel.jsx";
import ListCard from "../../components/ListCard.jsx";
import ListRow, { CheckboxRow } from "../../components/ListRow.jsx";
import StatusDot from "../../components/StatusDot.jsx";
import Switch from "../../components/Switch.jsx";
import UnderlineTabs from "../../components/UnderlineTabs.jsx";
import api from "../../lib/api.js";
import { modsCopy } from "../../lib/i18n/messages/mods.js";
import { useModFailures } from "../../lib/mods/registry.js";
import ModSettings from "./ModSettings.jsx";
import ModWebPart from "./ModWebPart.jsx";
import {
  capabilityItems,
  logLine,
  isWebOnly,
  modName,
  modState,
  shownManifest,
  statusLabel,
} from "./mods-model.js";

const LOG_LINES = 200;
const one = (id) => `/mods/${encodeURIComponent(id)}`;

/** The last 200 log lines of mod `id` (null until read), read on open and on `read`. */
function useModLog(id, active) {
  const [lines, setLines] = useState(null),
    [loading, setLoading] = useState(false),
    [error, setError] = useState("");
  const read = useCallback(async () => {
    setLoading(true);
    setError("");
    try {
      const answer = await api(`${one(id)}/logs?tail=${LOG_LINES}`);
      setLines(Array.isArray(answer?.lines) ? answer.lines.map(logLine) : []);
    } catch (failure) {
      setError(failure.message);
    } finally {
      setLoading(false);
    }
  }, [id]);
  useEffect(() => {
    if (active) read();
  }, [active, read]);
  return { lines, loading, error, read };
}

// One log line as text: local time, AgentPier's muted label (set by the server, never
// by the mod's text) and the text exactly as written.
function LogLine({ line }) {
  return (
    <>
      {line.time ? `${line.time} ` : ""}
      {line.agentpier && (
        <span className="mods-log-source">{modsCopy.detail.logSource}</span>
      )}
      {line.agentpier ? " " : ""}
      {line.text}
    </>
  );
}

/** The Log tab: the lines with local times and Refresh. */
function ModLog({ log }) {
  const copy = modsCopy.detail;
  const headingId = useId();
  const { lines, loading, error, read } = log;
  return (
    <section aria-labelledby={headingId}>
      <GroupLabel
        id={headingId}
        as="h3"
        hint={copy.logSub}
        action={{ label: copy.refresh, disabled: loading, onClick: read }}
      >
        {copy.log}
      </GroupLabel>
      <ErrorMessage error={error} />
      {lines === null ? (
        loading && (
          <p className="mods-muted" role="status">
            {copy.logLoading}
          </p>
        )
      ) : lines.length ? (
        // Written by the mod: plain text only.
        <pre className="mods-log" tabIndex={0} aria-labelledby={headingId}>
          {lines.map((line, index) => (
            <React.Fragment key={index}>
              {index ? "\n" : ""}
              <LogLine line={line} />
            </React.Fragment>
          ))}
        </pre>
      ) : (
        <p className="mods-muted">{copy.logEmpty}</p>
      )}
    </section>
  );
}

/** What a mod may do: permissions and events in plain words, sensitive ones first. */
function MayDo({ manifest, hookNotes, openDocs }) {
  const id = useId();
  const items = capabilityItems(manifest, modsCopy, [], hookNotes);
  const hasHooks = items.some((item) => item.kind === "hook");
  return (
    <section aria-labelledby={id}>
      <GroupLabel
        id={id}
        as="h3"
        action={
          hasHooks &&
          openDocs && {
            label: modsCopy.docs.aboutEvents,
            onClick: () => openDocs("hooks"),
          }
        }
      >
        {modsCopy.detail.mayDo}
      </GroupLabel>
      {items.length ? (
        <ListCard labelledBy={id}>
          {items.map((item) => (
            <ListRow
              key={item.key}
              className={item.sensitive ? "mods-sensitive" : ""}
              label={item.label}
              sub={[item.detail, item.note].filter(Boolean).join(" ") || undefined}
              status={item.sensitive ? { tone: "warn", text: modsCopy.sensitive } : null}
            />
          ))}
        </ListCard>
      ) : (
        <p className="mods-muted">{modsCopy.detail.noPermissions}</p>
      )}
    </section>
  );
}

/**
 * One mod beside the list (/mods/<id>). The header holds its name, its description
 * (the mod's own words), state, version and author, and the Enabled switch (saved at
 * once); a pending request shows as a notice with **Review request**. Below, the tabs
 * Overview (what it may do, tools, its part in the app, the latest log line), Settings
 * (ModSettings, saved through the bar, then **Roll back** and **Delete**, both
 * confirmed) and Log; a mod not installed yet has only Overview. Everything the mod
 * names is rendered as plain text.
 */
export default function ModDetail({
  mod,
  mods,
  clis,
  enabledGlobally = true,
  enableError = "",
  clearEnableError,
  review,
  removed,
  openDocs,
}) {
  const copy = modsCopy.detail;
  const id = useId();
  const [confirm, setConfirm] = useState(null),
    [deleteData, setDeleteData] = useState(true),
    [enabling, setEnabling] = useState(null),
    [error, setError] = useState(""),
    [tab, setTab] = useState("overview");
  const manifest = shownManifest(mod);
  const name = modName(mod);
  const webFailed = useModFailures().some((failure) => failure.modId === mod.id);
  const status = statusLabel(modState(mod, { webFailed }), modsCopy);
  const tools = Array.isArray(manifest.tools) ? manifest.tools : [];
  const installed = Boolean(mod.revision);
  const log = useModLog(mod.id, installed);
  const description = String(manifest.description || "");
  const author = String(manifest.author || "");
  const tabs = [
    { id: "overview", label: copy.overview },
    ...(installed
      ? [
          { id: "settings", label: copy.settings },
          { id: "log", label: copy.log },
        ]
      : []),
  ];
  const panel = (tabId) => ({
    id: `${id}-tabpanel-${tabId}`,
    "aria-labelledby": `${id}-tab-${tabId}`,
    hidden: tab !== tabId,
  });
  const switchEnabled = async (value) => {
    setError("");
    clearEnableError?.();
    setEnabling(value);
    try {
      await mods.act(`enable:${mod.id}`, () =>
        api(`${one(mod.id)}/${value ? "enable" : "disable"}`, "POST"),
      );
    } catch (failure) {
      setError(failure.message);
    } finally {
      setEnabling(null);
    }
  };
  const latest = log.lines?.at(-1);
  return (
    <article className="mods-detail" aria-labelledby={`${id}-name`}>
      <header className="mods-detail-head">
        <div className="mods-detail-title">
          <h2 id={`${id}-name`}>{name}</h2>
          {/* The mod's own words: plain text. */}
          {description && <p className="mods-detail-description">{description}</p>}
          <p className="mods-detail-status" role="status">
            <StatusDot tone={status.tone} />
            <span>
              {[
                status.text,
                manifest.version ? modsCopy.version(String(manifest.version)) : "",
                author ? copy.by(author) : "",
              ]
                .filter(Boolean)
                .join(" · ")}
            </span>
          </p>
        </div>
        {installed && (
          <div className="mods-detail-switch">
            <Switch
              label={copy.enabled}
              checked={enabling ?? Boolean(mod.enabled)}
              disabled={enabling !== null}
              aria-describedby={`${id}-enabled`}
              onChange={switchEnabled}
            />
            <p className="mods-muted" id={`${id}-enabled`}>
              {isWebOnly(mod) ? copy.enabledSubWebOnly : copy.enabledSub}
            </p>
          </div>
        )}
      </header>
      <ErrorMessage error={error || enableError} />
      {mod.pending && (
        <div className="mods-request" role="group" aria-labelledby={`${id}-request`}>
          <p id={`${id}-request`}>{installed ? copy.requestChange : copy.requestNew}</p>
          <button type="button" className="button primary" onClick={review}>
            {copy.review}
          </button>
        </div>
      )}
      {tabs.length > 1 && (
        <UnderlineTabs
          label={copy.tabs}
          idPrefix={id}
          tabs={tabs}
          selected={tab}
          onSelect={setTab}
        />
      )}
      <div
        className="mods-tab"
        {...(tabs.length > 1 ? { role: "tabpanel", ...panel("overview") } : {})}
      >
        <MayDo manifest={manifest} hookNotes={mod.hookNotes} openDocs={openDocs} />
        <section aria-labelledby={`${id}-tools`}>
          <GroupLabel id={`${id}-tools`} as="h3">
            {copy.tools}
          </GroupLabel>
          {tools.length ? (
            <ListCard labelledBy={`${id}-tools`}>
              {tools.map((tool) => (
                <ListRow
                  key={String(tool.name)}
                  label={String(tool.name)}
                  sub={String(tool.description || "") || undefined}
                />
              ))}
            </ListCard>
          ) : (
            <p className="mods-muted">{copy.noTools}</p>
          )}
          {/* A running session keeps the tool list it started with (stateless MCP). */}
          {tools.length > 0 && installed && (
            <p className="mods-muted mods-tools-reload">{copy.toolsReload}</p>
          )}
        </section>
        {installed && manifest.web && (
          <ModWebPart mod={mod} enabledGlobally={enabledGlobally} openDocs={openDocs} />
        )}
        {installed && (
          <section aria-labelledby={`${id}-latest`}>
            <GroupLabel
              id={`${id}-latest`}
              as="h3"
              action={{ label: copy.openLog, onClick: () => setTab("log") }}
            >
              {copy.latest}
            </GroupLabel>
            {/* Written by the mod: plain text only. */}
            <p className="mods-latest">
              {latest ? <LogLine line={latest} /> : copy.logEmpty}
            </p>
          </section>
        )}
      </div>
      {installed && (
        <ModSettings
          key={mod.id}
          mod={mod}
          mods={mods}
          clis={clis}
          panel={panel("settings")}
        >
          <section aria-labelledby={`${id}-actions`}>
            <GroupLabel id={`${id}-actions`} as="h3">
              {copy.actions}
            </GroupLabel>
            <ListCard labelledBy={`${id}-actions`}>
              {mod.previousRevision && (
                <ListRow
                  label={copy.rollback}
                  sub={copy.rollbackSub}
                  onClick={() => setConfirm("rollback")}
                  chevron={false}
                />
              )}
              <ListRow
                label={copy.remove}
                sub={copy.removeSub}
                onClick={() => {
                  setDeleteData(true);
                  setConfirm("delete");
                }}
                chevron={false}
              />
            </ListCard>
          </section>
        </ModSettings>
      )}
      {installed && (
        <div role="tabpanel" className="mods-tab" {...panel("log")}>
          <ModLog log={log} />
        </div>
      )}
      {confirm === "rollback" && (
        <ConfirmDialog
          title={copy.rollbackTitle(name)}
          body={copy.rollbackBody}
          confirmLabel={copy.rollback}
          focusCancel
          onCancel={() => setConfirm(null)}
          onConfirm={async () => {
            await mods.act(`rollback:${mod.id}`, () =>
              api(`${one(mod.id)}/rollback`, "POST"),
            );
            setConfirm(null);
          }}
        />
      )}
      {confirm === "delete" && (
        <ConfirmDialog
          title={copy.removeTitle(name)}
          body={copy.removeBody}
          confirmLabel={copy.remove}
          destructive
          onCancel={() => setConfirm(null)}
          onConfirm={async () => {
            await mods.act(`delete:${mod.id}`, () =>
              api(`${one(mod.id)}?deleteData=${deleteData ? "true" : "false"}`, "DELETE"),
            );
            setConfirm(null);
            removed();
          }}
        >
          <ListCard label={copy.deleteData}>
            <CheckboxRow
              label={copy.deleteData}
              checked={deleteData}
              onChange={setDeleteData}
            />
          </ListCard>
        </ConfirmDialog>
      )}
    </article>
  );
}
