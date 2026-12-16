import React from "react";
import ListCard from "../../components/ListCard.jsx";
import { CheckboxRow, NumberRow, ToggleRow } from "../../components/ListRow.jsx";
import SaveBar from "../../components/SaveBar.jsx";
import api from "../../lib/api.js";
import { modsCopy } from "../../lib/i18n/messages/mods.js";
import useTabDraft from "../../lib/settings/useTabDraft.js";
import useBrowserProjects from "../browsers/useBrowserProjects.js";

const keys = ["appliesTo", "projectIds", "developmentMode", "startLimitPerHour", "order"];
const list = (value) => (Array.isArray(value) ? value.map(String) : []);
const toggled = (values, id, on) =>
  on ? [...new Set([...values, id])] : values.filter((value) => value !== id);

/**
 * A mod's settings, saved together through the save bar (PATCH /mods/:id with the
 * changed fields): the CLIs and projects whose sessions get its tools (all, or a
 * selection), development mode with its hint, the session starts per hour (only for
 * a mod with `sessions.start`) and its order. `clis` are the coding CLIs as
 * `{ id, label }`. It is the Settings tab of a mod's detail: `panel` (id, labelling
 * tab, `hidden`) goes on its tab panel, `children` (Roll back, Delete) follow the
 * form. A hidden tab keeps its draft, and the save bar stays in view while it has
 * unsaved changes, so switching tabs loses nothing.
 */
export default function ModSettings({ mod, mods, clis, panel = {}, children }) {
  const copy = modsCopy.detail;
  const draft = useTabDraft({
    server: {
      appliesTo: mod.effectiveAppliesTo === "all" ? "all" : list(mod.effectiveAppliesTo),
      projectIds: mod.projectIds === "all" ? "all" : list(mod.projectIds),
      developmentMode: Boolean(mod.developmentMode),
      startLimitPerHour: mod.startLimitPerHour,
      order: mod.order,
    },
  });
  const projects = useBrowserProjects(
    draft.values.projectIds === "all" ? [] : draft.values.projectIds,
  );
  const steps = [
    {
      id: "mod",
      label: copy.settings,
      keys,
      run: ({ values, changed }) =>
        mods.act(`update:${mod.id}`, () =>
          api(
            `/mods/${encodeURIComponent(mod.id)}`,
            "PATCH",
            Object.fromEntries(
              keys
                .filter((key) => changed.includes(key))
                .map((key) => [key, values[key]]),
            ),
          ),
        ),
    },
  ];
  const { values } = draft;
  const locked = draft.saving;
  const cliIds = clis.map((cli) => cli.id);
  const chosenClis = values.appliesTo === "all" ? cliIds : values.appliesTo;
  const cliRows = [
    ...clis,
    ...chosenClis
      .filter((cli) => !cliIds.includes(cli))
      .map((cli) => ({ id: cli, label: cli })),
  ];
  const chosenProjects = values.projectIds === "all" ? [] : values.projectIds;
  const projectRows = projects.list
    ? [
        ...projects.list.map((project) => ({ id: project.id, label: project.name })),
        ...chosenProjects
          .filter((project) => !projects.list.some((entry) => entry.id === project))
          .map((project) => ({ id: project, label: copy.unknownProject })),
      ]
    : [];
  const permissions = mod.manifest?.permissions ?? [];
  const number = (key, min, max) => (value) => {
    if (value === "" || !Number.isSafeInteger(value)) return;
    draft.set(key, Math.min(max, Math.max(min, value)));
  };
  return (
    <>
      <section role="tabpanel" className="mods-tab" {...panel}>
        <div className="mods-settings">
          <ListCard label={copy.appliesTo}>
            <ToggleRow
              label={copy.allClis}
              sub={copy.allClisSub}
              checked={values.appliesTo === "all"}
              disabled={locked}
              onChange={(on) => draft.set("appliesTo", on ? "all" : cliIds)}
            />
            {values.appliesTo !== "all" &&
              cliRows.map((cli) => {
                const checked = values.appliesTo.includes(cli.id);
                return (
                  <CheckboxRow
                    key={cli.id}
                    label={cli.label}
                    checked={checked}
                    // The server needs at least one CLI; "All CLIs" is the other way.
                    disabled={locked || (checked && values.appliesTo.length === 1)}
                    onChange={(on) =>
                      draft.set("appliesTo", toggled(values.appliesTo, cli.id, on))
                    }
                  />
                );
              })}
          </ListCard>
          <ListCard label={copy.projects}>
            <ToggleRow
              label={copy.allProjects}
              sub={
                values.projectIds !== "all" && projects.list && !projectRows.length
                  ? copy.noProjectsYet
                  : copy.allProjectsSub
              }
              checked={values.projectIds === "all"}
              disabled={locked}
              onChange={(on) => draft.set("projectIds", on ? "all" : [])}
            />
            {values.projectIds !== "all" &&
              projectRows.map((project) => (
                <CheckboxRow
                  key={project.id}
                  label={project.label}
                  checked={chosenProjects.includes(project.id)}
                  disabled={locked}
                  onChange={(on) =>
                    draft.set("projectIds", toggled(chosenProjects, project.id, on))
                  }
                />
              ))}
          </ListCard>
          <ListCard label={copy.developmentMode}>
            <ToggleRow
              label={copy.developmentMode}
              sub={copy.developmentHint}
              checked={values.developmentMode}
              disabled={locked}
              onChange={(on) => draft.set("developmentMode", on)}
            />
            {permissions.includes("sessions.start") && (
              <NumberRow
                label={copy.startLimit}
                sub={copy.startLimitSub}
                value={values.startLimitPerHour}
                min={1}
                max={60}
                disabled={locked}
                onChange={number("startLimitPerHour", 1, 60)}
              />
            )}
            <NumberRow
              label={copy.order}
              sub={copy.orderSub}
              value={values.order}
              min={0}
              step={1}
              disabled={locked}
              onChange={number("order", 0, Number.MAX_SAFE_INTEGER)}
            />
          </ListCard>
        </div>
        {children}
      </section>
      <SaveBar
        draft={draft}
        onSave={() => draft.save(steps)}
        onOverwrite={() => draft.overwrite(steps)}
      />
    </>
  );
}
