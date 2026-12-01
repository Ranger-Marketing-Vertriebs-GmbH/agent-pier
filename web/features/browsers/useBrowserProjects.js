import useSshAccesses from "../ssh/useSshAccesses.js";
import { projectChoices, sshProjectsPath } from "../../lib/project-list.js";
import { browsersCopy as copy } from "../../lib/i18n/messages/browsers.js";

/**
 * The projects a browser can belong to: the project registry as the SSH accesses use
 * it (GET /api/ssh-projects; a browser's `projectIds` are these ids, the server's
 * project binding of a session), each folder once (projectChoices): an older entry of
 * a folder only while `keep` (the browser's own projectIds) names it, named as the
 * older entry. Same-named projects are told apart by their folder, as in
 * useSshCatalog.js. `list` is null until loaded.
 */
export default function useBrowserProjects(keep = []) {
  const { data, error } = useSshAccesses(sshProjectsPath);
  const list = data?.projects
    ? projectChoices(data.projects, keep).map((project) => ({
        id: project.id,
        cwd: project.cwd || "",
        name: project.name || project.cwd || project.id,
      }))
    : null;
  return { list, error };
}

/** The name of project `id` in `list`, or a placeholder for one that is gone. */
export const projectName = (list, id) =>
  list?.find((project) => project.id === id)?.name ?? copy.detail.unknownProject;

/**
 * GrantPicker entries of `list` (its folder as `sub`), and one for each chosen id the
 * list no longer has, so it can still be removed.
 */
export const projectEntries = (list, chosen = []) => [
  ...list.map((project) => ({ id: project.id, name: project.name, sub: project.cwd })),
  ...chosen
    .filter((id) => !list.some((project) => project.id === id))
    .map((id) => ({ id, name: copy.detail.unknownProject, sub: id })),
];
