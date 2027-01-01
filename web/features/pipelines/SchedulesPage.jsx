import React from "react";
import ErrorMessage from "../../components/ErrorMessage.jsx";
import useLiveTopic from "../../lib/live/useLiveTopic.js";
import ProjectTab from "./ProjectTab.jsx";
import ScheduleList from "./ScheduleList.jsx";
import { pipelineSchedulesCopy as copy } from "../../lib/i18n/messages/pipeline-schedules.js";

/** Pipelines › Schedules: the pipelines a registered project starts by itself. */
export default function SchedulesPage({ route, navigate, home }) {
  const projectId = route.pipelineItem || "",
    schedules = useLiveTopic(projectId ? `pipeline.schedules:${projectId}` : null);
  return (
    <ProjectTab {...{ route, navigate, home }}>
      {(project) => (
        <>
          <ErrorMessage error={schedules.error} />
          {schedules.loading && !schedules.data && <p role="status">{copy.loading}</p>}
          {schedules.data && (
            <ScheduleList
              key={projectId}
              project={project}
              view={schedules.data}
              written={schedules.written}
              onOpenRun={(id) =>
                navigate({ pipelineTab: "runs", pipelineItem: id, projectId: "" })
              }
            />
          )}
        </>
      )}
    </ProjectTab>
  );
}
