import { checkLabel, remedyText, summaryText } from "./diagnostic-labels.js";
import React, { useState } from "react";
import api from "../../lib/api.js";
import useResource from "../../lib/useResource.js";
import { listedProjects, listedProjectsPath } from "../../lib/project-list.js";
import useAsyncAction from "../../lib/useAsyncAction.js";
import ErrorMessage from "../../components/ErrorMessage.jsx";
import AnchoredSelect from "../../components/AnchoredSelect.jsx";
import { formatTimestamp } from "../../lib/i18n/index.js";
import { operationsCopy as copy } from "../../lib/i18n/messages/operations.js";
import Checkbox from "../../components/Checkbox.jsx";
export default function DiagnosticsPage() {
  const resource = useResource("/operations/doctor"),
    // The projects of the Projects page; Doctor checks the same ones.
    projects = useResource(listedProjectsPath),
    action = useAsyncAction();
  const [scope, setScope] = useState("host"),
    [projectId, setProjectId] = useState(""),
    [deep, setDeep] = useState(false);
  const report = resource.data?.report;
  return (
    <section>
      <form
        className="operations-filters"
        onSubmit={(event) => {
          event.preventDefault();
          action.run(async () =>
            resource.update(
              await api("/operations/doctor", "POST", {
                scope,
                ...(scope === "project" ? { projectId } : {}),
                deep,
              }),
            ),
          );
        }}
      >
        <label>
          {copy.scope}
          <AnchoredSelect
            label={copy.scope}
            value={scope}
            disabled={action.busy}
            onChange={setScope}
            options={[
              { value: "host", label: copy.host },
              { value: "project", label: copy.project },
            ]}
          />
        </label>
        {scope === "project" && (
          <label>
            {copy.project}
            <AnchoredSelect
              label={copy.project}
              value={projectId}
              disabled={action.busy}
              required
              onChange={setProjectId}
              options={[
                { value: "", label: copy.chooseProject },
                ...listedProjects(projects.data?.projects, projectId).map((project) => ({
                  value: project.id,
                  label: project.name,
                })),
              ]}
            />
          </label>
        )}
        <Checkbox
          label={copy.deep}
          checked={deep}
          disabled={action.busy}
          onChange={setDeep}
        />
        <button className="button primary" disabled={action.busy}>
          {copy.runChecks}
        </button>
      </form>
      <p className="field-description">{copy.deepHelp}</p>
      <ErrorMessage error={resource.error || projects.error || action.error} />
      {resource.loading && <p role="status">{copy.loading}</p>}
      {!resource.loading && !report && <p>{copy.noReport}</p>}
      {report && (
        <>
          <p>
            {copy.generatedAt}: {formatTimestamp(report.generatedAt)}
          </p>
          {report.checks.map((check) => (
            <article
              className={`operations-card ${check.status === "fail" ? "operations-error" : check.status === "warn" ? "operations-warning" : ""}`}
              key={check.id}
            >
              <header>
                <strong>{checkLabel(check)}</strong>
                <span>{copy.checkStatuses[check.status] || copy.unknown}</span>
              </header>
              <p>{summaryText(check)}</p>
              {remedyText(check) && (
                <>
                  <h2>{copy.remedy}</h2>
                  <p>{remedyText(check)}</p>
                </>
              )}
              {check.details && (
                <details>
                  <summary>{copy.details}</summary>
                  <pre>
                    {typeof check.details === "string"
                      ? check.details
                      : JSON.stringify(check.details, null, 2)}
                  </pre>
                </details>
              )}
            </article>
          ))}
        </>
      )}
    </section>
  );
}
