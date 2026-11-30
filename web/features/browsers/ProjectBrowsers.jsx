import React, { useId, useState } from "react";
import ErrorMessage from "../../components/ErrorMessage.jsx";
import GrantPicker, { grantDialogClass } from "../../components/GrantPicker.jsx";
import GroupLabel from "../../components/GroupLabel.jsx";
import ListCard from "../../components/ListCard.jsx";
import ListRow from "../../components/ListRow.jsx";
import Modal from "../../components/Modal.jsx";
import { routePath } from "../../app/routes.js";
import { commonCopy } from "../../lib/i18n/messages/common.js";
import { browsersCopy } from "../../lib/i18n/messages/browsers.js";
import { browserStatus } from "./browser-view.js";
import { browserRoute } from "./routes.js";
import useBrowsers from "./useBrowsers.js";
import "./browsers.css";

/**
 * **Assign browser**: which browsers belong to the project, chosen in a GrantPicker
 * and saved with the dialog's Save (a PATCH of each changed browser's `projectIds`).
 * It closes only once every change was applied; a refused one (also a change of the
 * same browser still running elsewhere) stays open with the refusal.
 */
function AssignDialog({ browsers, projectId, close }) {
  const copy = browsersCopy.project;
  const all = browsers.view.browsers;
  const [selected, setSelected] = useState(() =>
    all.filter((browser) => browser.projectIds.includes(projectId)).map((b) => b.id),
  );
  const [busy, setBusy] = useState(false),
    [error, setError] = useState("");
  const save = async () => {
    setBusy(true);
    setError("");
    try {
      for (const browser of browsers.view.browsers) {
        const has = browser.projectIds.includes(projectId);
        const wants = selected.includes(browser.id);
        if (has === wants) continue;
        await browsers.update(browser.id, {
          projectIds: wants
            ? [...browser.projectIds, projectId]
            : browser.projectIds.filter((other) => other !== projectId),
        });
      }
      close();
    } catch (failure) {
      setError(failure.message);
      setBusy(false);
    }
  };
  return (
    <Modal
      title={copy.assign}
      close={() => {
        if (!busy) close();
      }}
      closeDisabled={busy}
      className={`project-browsers-dialog ${grantDialogClass}`}
      footer={
        <>
          {error && (
            <p className="dialog-actions-note error" role="alert">
              {error}
            </p>
          )}
          <button className="button primary" disabled={busy} onClick={save}>
            {commonCopy.save}
          </button>
        </>
      }
    >
      <GrantPicker
        entries={all.map((browser) => ({ id: browser.id, name: browser.name }))}
        selected={selected}
        onChange={setSelected}
        typeLabel={browsersCopy.session.typeLabel}
        listLabel={copy.group}
        heading={copy.group}
        disabled={busy}
        emptyText={copy.noBrowsers}
        autoFocus
      />
    </Modal>
  );
}

/**
 * A project's **Browsers** (its Overview tab): the browsers its owner-started sessions
 * inherit, each linking to its page with a remove button, and **Assign browser**.
 * Changes show over the live topic `browsers`. `projectId` is the project registry's
 * id (the project's memory id), as a browser's `projectIds` hold it.
 */
export default function ProjectBrowsers({ projectId, navigate, mobile }) {
  const copy = browsersCopy.project;
  const id = useId();
  const browsers = useBrowsers();
  const [assigning, setAssigning] = useState(false),
    [error, setError] = useState("");
  if (!browsers.view) return null;
  const all = browsers.view.browsers;
  const own = all.filter((browser) => browser.projectIds.includes(projectId));
  const remove = async (browser) => {
    setError("");
    try {
      await browsers.update(browser.id, {
        projectIds: browser.projectIds.filter((other) => other !== projectId),
      });
    } catch (failure) {
      setError(failure.message);
    }
  };
  return (
    <section className="project-browsers" aria-labelledby={`${id}-label`}>
      <GroupLabel
        id={`${id}-label`}
        as={mobile ? "h2" : "h3"}
        action={{ label: copy.assign, onClick: () => setAssigning(true) }}
      >
        {copy.group}
      </GroupLabel>
      {own.length ? (
        <ListCard labelledBy={`${id}-label`}>
          {own.map((browser) => (
            <ListRow
              key={browser.id}
              label={browser.name}
              sub={browserStatus(browser).text}
              href={routePath(browserRoute(browser.id))}
              onClick={() => navigate(browserRoute(browser.id))}
              onDelete={() => remove(browser)}
              deleteLabel={copy.remove(browser.name)}
              disabled={browsers.pending.has(`update:${browser.id}`)}
            />
          ))}
        </ListCard>
      ) : (
        <p className="project-empty">{all.length ? copy.none : copy.noBrowsers}</p>
      )}
      <ErrorMessage error={error} />
      {assigning && (
        <AssignDialog
          browsers={browsers}
          projectId={projectId}
          close={() => setAssigning(false)}
        />
      )}
    </section>
  );
}
