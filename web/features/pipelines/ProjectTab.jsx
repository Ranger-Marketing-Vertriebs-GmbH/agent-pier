import React from "react";
import Icon from "../../components/Icon.jsx";
import useMobileLayout from "../../lib/useMobileLayout.js";
import useResource from "../../lib/useResource.js";
import useSettledReplace from "../../lib/useSettledReplace.js";
import ProjectRegistration from "./ProjectRegistration.jsx";
import VerificationList from "./VerificationList.jsx";
import { pipelineRoutePath } from "./routes.js";
import { allProjectsPath, listedProjects } from "../../lib/project-list.js";
import { pipelineCopy } from "../../lib/i18n/messages/pipelines.js";
import "./definitions.css";
import "./profiles.css";
import "./verification.css";
import "./queue.css";

/**
 * A pipelines tab with one page per registered project (Queue, Schedules): the project
 * list beside the chosen project's content, which `children(project)` renders.
 * `guarded(run)` asks about unsaved changes before the project changes.
 */
export default function ProjectTab({
  route,
  navigate,
  home,
  guarded = (run) => run(),
  children,
}) {
  const projects = useResource(allProjectsPath),
    projectId = route.pipelineItem || "";
  const mobile = useMobileLayout();
  const all = projects.data?.projects || [],
    items = listedProjects(all, projectId),
    project = all.find((p) => p.id === projectId);
  // Desktop opens the first project; mobile shows the list first.
  const target =
    projects.data && !projectId && !mobile && items.length
      ? { ...route, pipelineItem: items[0].id }
      : null;
  useSettledReplace({
    target,
    targetPath: target ? pipelineRoutePath(target) : "",
    currentPath: pipelineRoutePath(route),
    navigate: (next, replace) => navigate({ pipelineItem: next.pipelineItem }, replace),
  });
  const open = (id) => id !== projectId && guarded(() => navigate({ pipelineItem: id }));
  return (
    <section className="verification-page queue-page">
      <div className={`list-detail verification-layout${projectId ? " has-detail" : ""}`}>
        <div className="list-detail-list">
          <ProjectRegistration
            className="verification-register"
            resource={projects}
            home={home}
            onRegistered={(registered) => open(registered.id)}
          />
          {projects.loading && !projects.data && (
            <p role="status">{pipelineCopy.loading}</p>
          )}
          <nav aria-label={pipelineCopy.projects}>
            <p className="list-detail-caps" aria-hidden="true">
              {pipelineCopy.projects}
            </p>
            <VerificationList projects={items} selectedId={projectId} onSelect={open} />
          </nav>
        </div>
        <div className="list-detail-detail">
          {projectId && (
            <button
              type="button"
              className="list-detail-back"
              onClick={() => guarded(() => navigate({ pipelineItem: "" }))}
            >
              <Icon name="back" size={16} />
              {pipelineCopy.allProjects}
            </button>
          )}
          {projectId && children({ id: projectId, name: project?.name || projectId })}
        </div>
      </div>
    </section>
  );
}
