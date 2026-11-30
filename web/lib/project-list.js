import { projectDialogsCopy } from "./i18n/messages/projects.js";
import { sshProjectCopy } from "./i18n/messages/ssh-projects.js";

// The project list of the projects hub and every picker: each folder once (the
// server keeps one row per folder, ProjectDuplicates#listed).
export const listedProjectsPath = "/memory/projects";
// The same with every older row of a folder (`duplicateOf`), for a page that keeps
// the one it opens: listedProjects hides the others.
export const allProjectsPath = "/memory/projects?all=1";
// The agents' workspace catalog: its projects are each folder once, plus older rows
// an agent holds (`duplicateOf`), which listedProjects keeps for that agent only.
export const workspaceCatalogPath = "/assistant-workspace-catalog";
// The owner choices of the SSH and Secrets pickers, each folder once as well.
export const sshProjectsPath = "/ssh-projects";
// The Git projects an Autopilot order can work in, each folder once as well.
export const autopilotProjectsPath = "/autopilot/projects";

/**
 * One row per folder, for every project list and picker: an older row of a folder
 * (`duplicateOf`) stays hidden behind its current row, which the projects hub
 * offers to merge. An older row stays listed while it is open or chosen (`keep`:
 * an ID or a list of IDs, for example from a link, an agent's grants, the SSH access
 * or the secrets it owns), and when it holds pipeline work (verification steps or
 * runs) that its current row lacks, so that work never looks lost. A listed older
 * row is named as the older entry, so no folder appears twice under one name.
 */
export function listedProjects(projects, keep = []) {
  const rows = projects || [];
  const kept = new Set([keep].flat().filter(Boolean));
  const byId = new Map(rows.map((project) => [project.id, project]));
  const seen = new Set();
  return rows
    .filter(
      (project) =>
        !project.duplicateOf ||
        kept.has(project.id) ||
        (project.pipelineWork && !byId.get(project.duplicateOf)?.pipelineWork),
    )
    .filter((project) => !seen.has(project.id) && seen.add(project.id))
    .map((project) =>
      project.duplicateOf
        ? { ...project, name: projectDialogsCopy.olderEntryName(project.name) }
        : project,
    );
}

/**
 * The listed projects of an owner picker (listedProjects), with projects of the same
 * name told apart by their folder (`name · folder`).
 */
export function projectChoices(projects, keep = []) {
  const listed = listedProjects(projects, keep);
  return listed.map((project) =>
    listed.some((other) => other.id !== project.id && other.name === project.name)
      ? {
          ...project,
          name: sshProjectCopy.projectLocation(project.name, project.cwd || project.id),
        }
      : project,
  );
}
