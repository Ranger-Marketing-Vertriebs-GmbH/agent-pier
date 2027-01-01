import React from "react";
import ErrorMessage from "../../components/ErrorMessage.jsx";
import useLiveTopic from "../../lib/live/useLiveTopic.js";
import ProjectTab from "./ProjectTab.jsx";
import QueueSettings from "./QueueSettings.jsx";
import QueueItems from "./QueueItems.jsx";
import useDraftGuard from "./useDraftGuard.jsx";
import useDraftParts from "./useDraftParts.js";
import { pipelineQueueCopy as copy } from "../../lib/i18n/messages/pipeline-queue.js";

/** Pipelines › Queue: a registered project's run queue and its concurrency limit. */
export default function QueuePage({ route, navigate, home }) {
  const projectId = route.pipelineItem || "",
    // The live `pipeline.queue` topic pushes the queue and the runs it started.
    queue = useLiveTopic(projectId ? `pipeline.queue:${projectId}` : null);
  const draft = useDraftGuard(copy.discardDraft, route);
  const parts = useDraftParts(draft, ["settings"]);
  const settings = queue.data?.settings;
  return (
    <>
      <ProjectTab {...{ route, navigate, home }} guarded={draft.guarded}>
        {(project) => (
          <>
            <ErrorMessage error={queue.error} />
            {queue.loading && !queue.data && <p role="status">{copy.loading}</p>}
            {settings && (
              <QueueSettings
                key={projectId + JSON.stringify(settings)}
                projectId={projectId}
                initial={settings}
                saved={queue.refresh}
                {...parts.settings}
              />
            )}
            {queue.data && (
              <QueueItems
                project={project}
                items={queue.data.items}
                refresh={queue.written}
                onOpenRun={(id) =>
                  draft.guarded(() =>
                    navigate({ pipelineTab: "runs", pipelineItem: id, projectId: "" }),
                  )
                }
              />
            )}
          </>
        )}
      </ProjectTab>
      {draft.confirm}
    </>
  );
}
