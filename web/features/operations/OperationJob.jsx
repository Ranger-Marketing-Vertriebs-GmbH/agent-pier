import React, { useEffect, useState } from "react";
import useLiveTopic from "../../lib/live/useLiveTopic.js";
import ErrorMessage from "../../components/ErrorMessage.jsx";
import { operationsCopy as copy } from "../../lib/i18n/messages/operations.js";
import { serverText } from "../../lib/server-messages.js";
import { elsewhereRows, reportRows, reportValue } from "./restore-report.js";
import { terminalJob } from "./operation-job-status.js";
import RestoreSettingsReport from "./RestoreSettingsReport.jsx";

/**
 * The job `id` follows the live `job.operation:<id>` topic (without the channel, its
 * route every 1.5 s) until it reaches a terminal status: an ended job never changes,
 * so it is kept and nothing more is read.
 */
export default function OperationJob({ id, onComplete, onState }) {
  const [ended, setEnded] = useState(null);
  const done = ended?.id === id ? ended : null;
  const resource = useLiveTopic(id && !done ? `job.operation:${id}` : null);
  const job = done || resource.data?.job;
  useEffect(() => {
    if (terminalJob(resource.data?.job) && resource.data.job.id === id)
      setEnded(resource.data.job);
  }, [resource.data, id]);
  useEffect(() => {
    if (job?.status === "succeeded") onComplete?.();
  }, [job?.id, job?.status, onComplete]);
  useEffect(() => {
    if (job?.id) onState?.({ id: job.id, status: job.status, kind: job.kind });
  }, [job?.id, job?.status, job?.kind, onState]);
  if (!id) return null;
  return (
    <section
      className={`operations-card ${job?.status === "failed" ? "operations-error" : ""}`}
      aria-label={copy.job}
    >
      <h2>{copy.job}</h2>
      <p className="field-description">{copy.jobHelp}</p>
      {!done && resource.loading && <p role="status">{copy.loading}</p>}
      {!done && resource.error && (
        <>
          <p role="status">{copy.reconnecting}</p>
          <ErrorMessage error={resource.error} />
        </>
      )}
      {job && (
        <>
          <p role="status">{copy.jobStatuses[job.status] || copy.unknown}</p>
          <ErrorMessage
            error={copy.cleanupErrors[job.errorCode] || serverText(job.error)}
          />
          {job.result?.targetDataDir && (
            <>
              <h3>{copy.restored}</h3>
              <p>{job.result.targetDataDir}</p>
              <dl className="operations-metadata">
                {reportRows(job.result).map(([key, value]) => (
                  <React.Fragment key={key}>
                    <dt>
                      {key === "credentialsNeedingLogin" ? copy.needsLogin : copy[key]}
                    </dt>
                    <dd>{reportValue(key, value)}</dd>
                  </React.Fragment>
                ))}
                {elsewhereRows(job.result).map(([label, text]) => (
                  <React.Fragment key={label}>
                    <dt>{label}</dt>
                    <dd>{text}</dd>
                  </React.Fragment>
                ))}
              </dl>
              {/* Fixed: these never travel, so the restore cannot bring them back. */}
              {job.result.secretsNeverInBackup && (
                <p className="field-description">{copy.neverInBackup}</p>
              )}
              <RestoreSettingsReport settings={job.result.settings} />
              {job.status === "succeeded" && (
                <>
                  <h3>{copy.restoreNextSteps}</h3>
                  <ol>
                    <li>{copy.restoreStepStop}</li>
                    <li>{copy.restoreStepStart(job.result.targetDataDir)}</li>
                    <li>{copy.restoreStepOwner}</li>
                  </ol>
                </>
              )}
            </>
          )}
          {job.status === "succeeded" && job.result?.activated === true && (
            <p>{copy.healthConfirmed}</p>
          )}
          {job.kind === "release-migrate" && job.status === "succeeded" && (
            <p>{copy.migrateSucceeded(job.result?.reloadedSessions?.length || 0)}</p>
          )}
          {job.result?.failedSessions?.length > 0 && (
            <>
              <h3>{copy.migrateFailedSessions}</h3>
              <ul>
                {job.result.failedSessions.map((item) => (
                  <li key={item.id}>
                    {item.id.slice(0, 8)}
                    {item.error ? `: ${serverText(item.error)}` : ""}
                  </li>
                ))}
              </ul>
            </>
          )}
          {job.result?.remaining?.length > 0 && (
            <>
              <h3>{copy.migrateRemaining}</h3>
              <ul>
                {job.result.remaining.map((item, index) => (
                  <li key={`${item.reference}-${index}`}>{item.reference}</li>
                ))}
              </ul>
            </>
          )}
          {job.result?.rolledBack && <p>{copy.rolledBack}</p>}
          {job.result && (
            <details>
              <summary>{copy.details}</summary>
              <pre>{JSON.stringify(job.result, null, 2)}</pre>
            </details>
          )}
        </>
      )}
    </section>
  );
}
