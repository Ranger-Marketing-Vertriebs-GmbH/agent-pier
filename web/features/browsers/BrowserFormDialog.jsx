import React, { useId, useState } from "react";
import AsyncForm from "../../components/AsyncForm.jsx";
import GrantPicker from "../../components/GrantPicker.jsx";
import Modal from "../../components/Modal.jsx";
import Switch from "../../components/Switch.jsx";
import { browsersCopy } from "../../lib/i18n/messages/browsers.js";
import useBrowserProjects, { projectEntries } from "./useBrowserProjects.js";

/**
 * **New browser** and a browser's **Edit**: its name, **Headless**, **Allow private
 * networks** and the **Projects** whose owner-started sessions inherit it. The
 * projects are the ones the SSH accesses are owned by (GET /api/ssh-projects, the
 * project picker of the SSH access form, as a stacked GrantPicker for several).
 * `save(fields)` rejects with the refusal in words, shown in the form; the typed
 * values stay.
 */
export default function BrowserFormDialog({ browser = null, save, close }) {
  const copy = browsersCopy.form;
  const hint = useId();
  const [headless, setHeadless] = useState(browser?.headless === true);
  const [privateNetworks, setPrivateNetworks] = useState(
    browser?.allowPrivateNetwork === true,
  );
  const [projectIds, setProjectIds] = useState(browser?.projectIds ?? []);
  const projects = useBrowserProjects(browser?.projectIds);
  return (
    <Modal
      title={browser ? copy.editTitle(browser.name) : copy.createTitle}
      close={close}
      className="browser-form-dialog"
    >
      <AsyncForm
        button={browser ? copy.save : copy.create}
        close={close}
        submit={async (data) => {
          await save({
            name: String(data.get("name") || "").trim(),
            headless,
            allowPrivateNetwork: privateNetworks,
            projectIds,
          });
          close();
        }}
      >
        <label>
          {copy.name}
          <input
            name="name"
            required
            maxLength={60}
            defaultValue={browser?.name ?? ""}
            placeholder={copy.namePlaceholder}
            autoComplete="off"
            aria-describedby={hint}
            data-autofocus
          />
        </label>
        <p id={hint} className="field-description">
          {copy.nameHint}
        </p>
        <div className="browser-form-switches">
          <Switch label={copy.headless} checked={headless} onChange={setHeadless} />
          <p className="field-description">{copy.headlessSub}</p>
          <Switch
            label={copy.privateNetworks}
            checked={privateNetworks}
            onChange={setPrivateNetworks}
          />
          <p className="field-description">{copy.privateNetworksSub}</p>
        </div>
        {projects.error ? (
          <p role="alert">{projects.error}</p>
        ) : !projects.list ? (
          <p role="status">{copy.projectsLoading}</p>
        ) : (
          <div className="browser-form-projects">
            <GrantPicker
              stacked
              entries={projectEntries(projects.list, projectIds)}
              selected={projectIds}
              onChange={setProjectIds}
              typeLabel={copy.projectType}
              listLabel={copy.projects}
              heading={copy.projects}
              emptyText={copy.projectsEmpty}
            />
            <p className="field-description">{copy.projectsHint}</p>
          </div>
        )}
      </AsyncForm>
    </Modal>
  );
}
