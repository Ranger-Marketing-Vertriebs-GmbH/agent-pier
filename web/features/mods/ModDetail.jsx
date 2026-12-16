import React, { useCallback, useEffect, useId, useState } from "react";
import ConfirmDialog from "../../components/ConfirmDialog.jsx";
import ErrorMessage from "../../components/ErrorMessage.jsx";
import GroupLabel from "../../components/GroupLabel.jsx";
import ListCard from "../../components/ListCard.jsx";
import ListRow, { CheckboxRow, ToggleRow } from "../../components/ListRow.jsx";
import StatusDot from "../../components/StatusDot.jsx";
import api from "../../lib/api.js";
import { modsCopy } from "../../lib/i18n/messages/mods.js";
import { useModFailures } from "../../lib/mods/registry.js";
import ModSettings from "./ModSettings.jsx";
import ModWebPart from "./ModWebPart.jsx";
import {
  hookItems,
  logLine,
  isWebOnly,
  modName,
  modState,
  permissionItems,
  shownManifest,
  statusLabel,
} from "./mods-model.js";

const LOG_LINES = 200;
const one = (id) => `/mods/${encodeURIComponent(id)}`;

/**
 * The last 200 log lines of mod `id`, read on open and on Refresh, with local times;
 * AgentPier's own lines carry a muted AgentPier label the mod's lines cannot have.
 */
function ModLog({ id }) {
  const copy = modsCopy.detail;
  const headingId = useId();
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
    read();
  }, [read]);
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
              {line.time ? `${line.time} ` : ""}
              {/* Set by the server, never by the mod's text. */}
              {line.agentpier && (
                <span className="mods-log-source">{copy.logSource}</span>
              )}
              {line.agentpier ? " " : ""}
              {line.text}
            </React.Fragment>
          ))}
        </pre>
      ) : (
        <p className="mods-muted">{copy.logEmpty}</p>
      )}
    </section>
  );
}

/**
 * One mod beside the list (/mods/<id>): its pending request with **Review request**,
 * the Enabled switch (saved at once), what it is (description, author, permissions in
 * plain words, tools), what its web part does in this tab, its settings (ModSettings,
 * saved through the bar), its log and **Roll back** and **Delete**, both confirmed;
 * Delete asks about the mod's data and deletes it by default. Everything the mod names
 * is rendered as plain text.
 */
export default function ModDetail({
  mod,
  mods,
  clis,
  enabledGlobally = true,
  review,
  removed,
  openDocs,
}) {
  const copy = modsCopy.detail;
  const id = useId();
  const [confirm, setConfirm] = useState(null),
    [deleteData, setDeleteData] = useState(true),
    [enabling, setEnabling] = useState(null),
    [error, setError] = useState("");
  const manifest = shownManifest(mod);
  const name = modName(mod);
  const webFailed = useModFailures().some((failure) => failure.modId === mod.id);
  const status = statusLabel(modState(mod, { webFailed }), modsCopy);
  const permissions = permissionItems(manifest, modsCopy);
  const tools = Array.isArray(manifest.tools) ? manifest.tools : [];
  const hooks = hookItems(manifest, modsCopy, [], mod.hookNotes);
  const installed = Boolean(mod.revision);
  const switchEnabled = async (value) => {
    setError("");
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
  return (
    <article className="mods-detail" aria-labelledby={`${id}-name`}>
      <header className="mods-detail-head">
        <h2 id={`${id}-name`}>{name}</h2>
        <p className="mods-detail-status" role="status">
          <StatusDot tone={status.tone} />
          {status.text}
          {manifest.version ? (
            <span>· {modsCopy.version(String(manifest.version))}</span>
          ) : null}
        </p>
      </header>
      {mod.pending && (
        <section aria-labelledby={`${id}-request`}>
          <GroupLabel id={`${id}-request`} as="h3">
            {copy.request}
          </GroupLabel>
          <ListCard labelledBy={`${id}-request`}>
            <ListRow
              label={copy.review}
              sub={installed ? copy.requestChange : copy.requestNew}
              status="warn"
              onClick={review}
            />
          </ListCard>
        </section>
      )}
      <ListCard label={copy.enabled}>
        <ToggleRow
          label={copy.enabled}
          sub={
            !installed
              ? copy.notInstalled
              : isWebOnly(mod)
                ? copy.enabledSubWebOnly
                : copy.enabledSub
          }
          checked={enabling ?? Boolean(mod.enabled)}
          disabled={!installed || enabling !== null}
          onChange={switchEnabled}
        />
      </ListCard>
      <ErrorMessage error={error} />
      <section aria-labelledby={`${id}-about`}>
        <GroupLabel id={`${id}-about`} as="h3">
          {copy.about}
        </GroupLabel>
        <ListCard labelledBy={`${id}-about`}>
          <ListRow
            label={copy.description}
            sub={String(manifest.description || "") || copy.noDescription}
          />
          <ListRow
            label={copy.author}
            sub={String(manifest.author || "") || copy.unknownAuthor}
          />
        </ListCard>
      </section>
      <section aria-labelledby={`${id}-permissions`}>
        <GroupLabel id={`${id}-permissions`} as="h3">
          {copy.permissions}
        </GroupLabel>
        {permissions.length ? (
          <ListCard labelledBy={`${id}-permissions`}>
            {permissions.map((item) => (
              <ListRow key={item.key} label={item.label} sub={item.detail} />
            ))}
          </ListCard>
        ) : (
          <p className="mods-muted">{copy.noPermissions}</p>
        )}
      </section>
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
          <p className="mods-muted">{copy.toolsReload}</p>
        )}
      </section>
      {hooks.length > 0 && (
        <section aria-labelledby={`${id}-hooks`}>
          <GroupLabel
            id={`${id}-hooks`}
            as="h3"
            action={
              openDocs && {
                label: modsCopy.docs.aboutEvents,
                onClick: () => openDocs("hooks"),
              }
            }
          >
            {modsCopy.hooks.title}
          </GroupLabel>
          <ListCard labelledBy={`${id}-hooks`}>
            {hooks.map((item) => (
              <ListRow
                key={item.key}
                label={item.label}
                sub={[item.detail, item.note].filter(Boolean).join(" ") || undefined}
              />
            ))}
          </ListCard>
        </section>
      )}
      {installed && manifest.web && (
        <ModWebPart mod={mod} enabledGlobally={enabledGlobally} openDocs={openDocs} />
      )}
      {installed && <ModSettings key={mod.id} mod={mod} mods={mods} clis={clis} />}
      {installed && <ModLog id={mod.id} />}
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
