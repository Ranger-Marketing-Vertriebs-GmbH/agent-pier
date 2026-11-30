import useSshAccesses from "../ssh/useSshAccesses.js";
import { sshProjectCopy } from "../../lib/i18n/messages/ssh-projects.js";
import { browsersCopy as copy } from "../../lib/i18n/messages/browsers.js";

/**
 * The projects a browser can belong to: the project registry as the SSH accesses use
 * it (GET /api/ssh-projects; a browser's `projectIds` are these ids, the server's
 * project binding of a session). Same-named projects are told apart by their folder,
 * as in useSshCatalog.js. `list` is null until loaded.
 */
export default function useBrowserProjects() {
  const { data, error } = useSshAccesses("/ssh-projects");
  const known = data?.projects ?? null;
  const list = known
    ? known.map((project) => ({
        id: project.id,
        cwd: project.cwd || "",
        name: known.some(
          (other) => other.id !== project.id && other.name === project.name,
        )
          ? sshProjectCopy.projectLocation(project.name, project.cwd || project.id)
          : project.name || project.cwd || project.id,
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
