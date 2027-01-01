import React, { useState } from "react";
import api from "../../lib/api.js";
import AnchoredSelect from "../../components/AnchoredSelect.jsx";
import AsyncForm from "../../components/AsyncForm.jsx";
import ErrorMessage from "../../components/ErrorMessage.jsx";
import Modal from "../../components/Modal.jsx";
import Segment from "../../components/Segment.jsx";
import useResource from "../../lib/useResource.js";
import { pipelineCopy } from "../../lib/i18n/messages/pipelines.js";
import { pipelineQueueCopy } from "../../lib/i18n/messages/pipeline-queue.js";
import { pipelineSchedulesCopy as copy } from "../../lib/i18n/messages/pipeline-schedules.js";
import PipelineField from "./PipelineField.jsx";
import { scheduleBody, schedulesPath, weekdayName } from "./schedule-text.js";
import "./run-dialog.css";

/**
 * Adds a schedule to `project`, or edits `schedule`: the pipeline, its task and when it
 * runs, in the host's `timeZone`. Whether it is paused stays as it is (the ⋯ menu).
 */
export default function ScheduleDialog({ project, schedule, timeZone, close, onSaved }) {
  const definitions = useResource("/pipelines");
  const [pipelineId, setPipelineId] = useState(schedule?.pipelineId || ""),
    [task, setTask] = useState(schedule?.task || ""),
    [repeat, setRepeat] = useState(schedule?.when.repeat || "daily"),
    [weekday, setWeekday] = useState(schedule?.when.weekday || 1),
    [time, setTime] = useState(schedule?.when.time || "07:00");
  return (
    <Modal
      title={schedule ? copy.editTitle : copy.add}
      className="run-dialog"
      close={close}
    >
      <AsyncForm
        close={close}
        button={schedule ? copy.save : copy.add}
        submit={async () => {
          const body = scheduleBody({
            pipelineId,
            task,
            when: { repeat, time, ...(repeat === "weekly" ? { weekday } : {}) },
            paused: schedule?.paused === true,
          });
          if (schedule) await api(schedulesPath(project.id, schedule.id), "PUT", body);
          else await api(schedulesPath(project.id), "POST", body);
          await onSaved();
          close();
        }}
      >
        <PipelineField
          definitions={definitions}
          value={pipelineId}
          onChange={setPipelineId}
        />
        <p className="run-dialog-help">{pipelineQueueCopy.dialogProject(project.name)}</p>
        <label>
          {pipelineCopy.task}
          <textarea
            rows={5}
            required
            value={task}
            onChange={(event) => setTask(event.target.value)}
          />
        </label>
        <div className="run-dialog-field">
          <span>{copy.repeat}</span>
          <Segment
            label={copy.repeat}
            value={repeat}
            onChange={setRepeat}
            options={["daily", "weekdays", "weekly"].map((value) => ({
              value,
              label: copy.repeats[value],
            }))}
          />
        </div>
        {repeat === "weekly" && (
          <label>
            {copy.weekday}
            <AnchoredSelect
              label={copy.weekday}
              value={String(weekday)}
              onChange={(value) => setWeekday(Number(value))}
              options={[1, 2, 3, 4, 5, 6, 7].map((day) => ({
                value: String(day),
                label: weekdayName(day),
              }))}
            />
          </label>
        )}
        <div>
          <label>
            {copy.time}
            <input
              type="time"
              required
              value={time}
              aria-describedby="schedule-time-help"
              onChange={(event) => setTime(event.target.value)}
            />
          </label>
          <small id="schedule-time-help" className="run-dialog-help">
            {copy.timeHelp(timeZone)}
          </small>
        </div>
        <ErrorMessage error={definitions.error} />
      </AsyncForm>
    </Modal>
  );
}
