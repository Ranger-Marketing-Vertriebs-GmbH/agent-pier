import React, { useEffect, useRef, useState } from "react";
import ErrorMessage from "../../components/ErrorMessage.jsx";
import Icon from "../../components/Icon.jsx";
import ListDetail from "../../components/ListDetail.jsx";
import { returnFocus } from "../../components/return-focus.js";
import api from "../../lib/api.js";
import { requestNavigation } from "../../lib/navigation-guard.js";
import { commonCopy } from "../../lib/i18n/messages/common.js";
import { secretsCopy as copy } from "../../lib/i18n/messages/secrets.js";
import { projectChoices, sshProjectsPath } from "../../lib/project-list.js";
import SecretForm from "./SecretForm.jsx";
import { usePageAction } from "../../app/page-action.js";
import "./secrets.css";

const byName = (a, b) => a.name.localeCompare(b.name) || a.id.localeCompare(b.id);

/**
 * Zugänge › Geheimnisse: values go to the server and never come back. `usedBy(secret)`
 * renders who uses the open secret; `emptyState` replaces the empty sentence; `onChanged`
 * hears every create, edit and delete (to reload counts and usage); `marker(secret)` adds
 * a mark beside a secret's name. `item` (the
 * address's `item=<id|new>`) opens that secret, or the empty form, once the list is in.
 */
export default function SecretsSettings({
  usedBy,
  emptyState,
  onChanged,
  marker,
  item = "",
}) {
  const [secrets, setSecrets] = useState(null);
  const [projects, setProjects] = useState([]);
  const [error, setError] = useState("");
  const [revision, setRevision] = useState(0);
  // "" shows the list (and the hint on desktop), "new" the empty form.
  const [selectedId, setSelectedId] = useState("");
  // A just created secret's form mounts anew; its heading takes the focus.
  const [createdId, setCreatedId] = useState("");
  const addButton = useRef(null);
  // A deleted secret's confirmation closes with its form, and its opener is gone:
  // the add button takes the focus. In an effect, which runs after the dialog closed;
  // an animation frame can come before React renders the deletion, while the
  // confirmation is still open and the page behind it inert.
  const [removals, setRemovals] = useState(0);
  useEffect(() => {
    if (removals) returnFocus(addButton.current);
  }, [removals]);
  // Switching secrets asks the open form's unsaved-changes guard first.
  const select = (id) =>
    requestNavigation({
      reason: "application",
      commit: () => {
        setCreatedId("");
        setSelectedId(id);
      },
    });
  useEffect(() => {
    const controller = new AbortController();
    setError("");
    // The same project list the SSH owner field uses.
    Promise.all([
      api("/secrets", "GET", undefined, controller.signal),
      api(sshProjectsPath, "GET", undefined, controller.signal),
    ])
      .then(([secretData, projectData]) => {
        setSecrets(secretData.secrets);
        setProjects(projectData.projects);
      })
      .catch((err) => {
        if (!controller.signal.aborted) setError(err.message);
      });
    return () => controller.abort();
  }, [revision]);
  // Each folder once (an older entry only while a secret names it); same-named
  // projects are told apart by their folder, as in the SSH settings.
  const named = projectChoices(
    projects,
    (secrets || []).map((secret) => secret.projectId),
  );
  // ⌘K "Geheimnis hinzufügen" opens the empty form once the list is there.
  usePageAction("secret-add", () => select("new"), Boolean(secrets));
  // The address names a secret (⌘K, a link): it opens once per address.
  const opened = useRef("");
  const known =
    Boolean(secrets) && (item === "new" || secrets.some((s) => s.id === item));
  useEffect(() => {
    if (!item || !known || opened.current === item) return;
    opened.current = item;
    select(item);
  }, [item, known]);
  const missing = (secrets || [])
    .map((secret) => secret.projectId)
    .filter(
      (id, index, ids) =>
        id && ids.indexOf(id) === index && !named.some((project) => project.id === id),
    )
    .map((id) => ({ id, name: copy.unavailableProject(id) }));
  const owners = [...named, ...missing];
  const ownerName = (secret) =>
    owners.find((project) => project.id === secret.projectId)?.name || copy.global;
  const items = [...(secrets || [])].sort(byName);
  const selected = items.find((secret) => secret.id === selectedId);
  const detailId = selected || selectedId === "new" ? selectedId : "";
  return (
    <div className="secrets-page">
      <header className="connections-intro">
        <p>{copy.notice}</p>
        {/* An empty list offers adding in its empty state. */}
        {!(emptyState && secrets && !items.length && !detailId) && (
          <button
            type="button"
            className="button primary"
            ref={addButton}
            disabled={!secrets}
            onClick={() => select("new")}
          >
            <Icon name="plus" />
            {copy.add}
          </button>
        )}
      </header>
      {error && (
        <div className="secrets-load-error">
          <ErrorMessage error={error} />
          <button
            type="button"
            className="button secondary"
            onClick={() => setRevision((value) => value + 1)}
          >
            {commonCopy.retry}
          </button>
        </div>
      )}
      {!secrets && !error && <p role="status">{copy.loading}</p>}
      {secrets &&
        !items.length &&
        !detailId &&
        (emptyState ? emptyState(() => select("new")) : <p>{copy.empty}</p>)}
      {secrets && (
        <ListDetail
          className="secrets-list-detail"
          listLabel={copy.title}
          count={items.length}
          items={items}
          selectedId={detailId}
          onSelect={select}
          mobileBackLabel={copy.back}
          renderItem={(secret) => (
            <span className="secrets-item">
              <strong>{secret.name}</strong>
              {marker?.(secret)}
              {secret.description && <small>{secret.description}</small>}
              <small>{ownerName(secret)}</small>
            </span>
          )}
          detail={
            detailId ? (
              <>
                <SecretForm
                  key={detailId}
                  secret={selected || null}
                  projects={owners}
                  focusHeading={detailId === createdId}
                  saved={(result) => {
                    if (!selected) setCreatedId(result.id);
                    setSecrets((current) => [
                      ...current.filter((secret) => secret.id !== result.id),
                      result,
                    ]);
                    setSelectedId(result.id);
                    onChanged?.();
                  }}
                  removed={(id) => {
                    setSecrets((current) => current.filter((secret) => secret.id !== id));
                    setSelectedId("");
                    setRemovals((count) => count + 1);
                    onChanged?.();
                  }}
                />
                {selected && usedBy?.(selected)}
              </>
            ) : (
              items.length > 0 && <p className="secrets-placeholder">{copy.choose}</p>
            )
          }
        />
      )}
    </div>
  );
}
