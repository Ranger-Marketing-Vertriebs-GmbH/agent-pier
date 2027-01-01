import React, { useState } from "react";
import api from "../../lib/api.js";
import { usePageAction } from "../../app/page-action.js";
import ConfirmDialog from "../../components/ConfirmDialog.jsx";
import ErrorMessage from "../../components/ErrorMessage.jsx";
import Icon from "../../components/Icon.jsx";
import StatusChip from "../../components/StatusChip.jsx";
import useAsyncAction from "../../lib/useAsyncAction.js";
import { serverText } from "../../lib/server-messages.js";
import { commonCopy } from "../../lib/i18n/messages/common.js";
import { pipelineQueueCopy } from "../../lib/i18n/messages/pipeline-queue.js";
import { pipelineSchedulesCopy as copy } from "../../lib/i18n/messages/pipeline-schedules.js";
import { RowMenu, useRowMenu } from "../extensions/RowMenu.jsx";
import ScheduleDialog from "./ScheduleDialog.jsx";
import { runStatusLabel } from "./run-codes.js";
import { runTitle } from "./run-title.js";
import {
  scheduleBody,
  scheduleState,
  schedulesPath,
  scheduleTime,
  scheduleTone,
  whenText,
} from "./schedule-text.js";

const runResult = (run) =>
  run.status
    ? runStatusLabel(run.status)
    : run.state === "deleted"
      ? copy.runDeleted
      : pipelineQueueCopy.states[run.state];

function ScheduleRow({ schedule, timeZone, busy, actions, onOpenRun }) {
  const menu = useRowMenu();
  const { lastRun, nextRunAt, skippedAt, error } = schedule;
  const time = (at) => scheduleTime(at, timeZone);
  const label = copy.rowActions(schedule.pipelineName);
  return (
    <li className="queue-item">
      <div className="queue-item-text">
        <strong>{schedule.pipelineName}</strong>
        <small>
          {[whenText(schedule.when), nextRunAt && copy.nextRun(time(nextRunAt))]
            .filter(Boolean)
            .join(" · ")}
        </small>
        <small>{runTitle(schedule)}</small>
        {lastRun && <small>{copy.lastRun(time(lastRun.at), runResult(lastRun))}</small>}
        {skippedAt && <small>{copy.skipped(time(skippedAt))}</small>}
        {error && (
          <p className="queue-item-error">
            {copy.failed(time(error.at), serverText(error.message))}
          </p>
        )}
      </div>
      <div className="queue-item-footer">
        <StatusChip tone={scheduleTone(schedule)}>
          {copy.states[scheduleState(schedule)]}
        </StatusChip>
        <div className="queue-item-actions row-menu-anchor">
          {lastRun?.status && (
            <button
              type="button"
              className="button secondary compact"
              onClick={() => onOpenRun(lastRun.id)}
            >
              {copy.openLastRun}
            </button>
          )}
          <button
            type="button"
            className="icon-button"
            aria-label={label}
            aria-haspopup="menu"
            aria-expanded={menu.open}
            disabled={busy}
            onClick={menu.toggle}
          >
            <Icon name="more" />
          </button>
          <RowMenu
            label={label}
            state={menu}
            items={[
              { id: "start", label: copy.startNow, run: () => actions.start(schedule) },
              {
                id: "pause",
                label: schedule.paused ? copy.resume : copy.pause,
                run: () => actions.toggle(schedule),
              },
              { id: "edit", label: commonCopy.edit, run: () => actions.edit(schedule) },
              {
                id: "delete",
                label: commonCopy.delete,
                danger: true,
                run: () => actions.remove(schedule),
              },
            ]}
          />
        </div>
      </div>
    </li>
  );
}

/**
 * A project's schedules (the `pipeline.schedules` topic's `view`): each with when it
 * runs, its next and last run, and why one was skipped or failed. `written` is the
 * topic's, so an action stays busy until the pushed list shows it.
 */
export default function ScheduleList({ project, view, written, onOpenRun }) {
  // `{}` adds a schedule, `{ schedule }` edits one.
  const [editing, setEditing] = useState(null),
    [deleting, setDeleting] = useState(null);
  const action = useAsyncAction();
  const call = (path, method, body) =>
    action.run(async () => {
      await api(path, method, body);
      await written();
    });
  const open = () => setEditing({});
  usePageAction("schedule-add", open);
  const actions = {
    start: ({ id }) => call(`${schedulesPath(project.id, id)}/start`, "POST"),
    toggle: (schedule) =>
      call(
        schedulesPath(project.id, schedule.id),
        "PUT",
        scheduleBody(schedule, { paused: !schedule.paused }),
      ),
    edit: (schedule) => setEditing({ schedule }),
    remove: setDeleting,
  };
  return (
    <section className="verification-card queue-card" aria-labelledby="schedules-heading">
      <header className="verification-head">
        <div>
          <h2 id="schedules-heading">{copy.heading}</h2>
          <p>{copy.help(view.timeZone)}</p>
        </div>
        <button type="button" className="button primary" onClick={open}>
          {copy.add}
        </button>
      </header>
      <ErrorMessage error={action.error} />
      {view.schedules.length ? (
        <ul className="queue-items">
          {view.schedules.map((schedule) => (
            <ScheduleRow
              key={schedule.id}
              schedule={schedule}
              timeZone={view.timeZone}
              busy={action.busy}
              actions={actions}
              onOpenRun={onOpenRun}
            />
          ))}
        </ul>
      ) : (
        <p className="queue-empty">{copy.empty}</p>
      )}
      {editing && (
        <ScheduleDialog
          project={project}
          schedule={editing.schedule}
          timeZone={view.timeZone}
          close={() => setEditing(null)}
          onSaved={written}
        />
      )}
      {deleting && (
        <ConfirmDialog
          destructive
          title={copy.deleteTitle(deleting.pipelineName)}
          body={copy.deleteBody}
          confirmLabel={commonCopy.delete}
          onCancel={() => setDeleting(null)}
          onConfirm={async () => {
            await api(schedulesPath(project.id, deleting.id), "DELETE");
            await written();
            setDeleting(null);
          }}
        />
      )}
    </section>
  );
}
