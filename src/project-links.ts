import type { Project } from "./project";
import { workspace } from "./window-workspace";

const itemLink = /^inknb:\/\/(task|topic|document)\/([\da-f-]{36})$/i;

export async function openItem(link: string, project: Project): Promise<boolean> {
  if (link === "inknb://boundary") {
    await workspace.openBoundary();
    return true;
  }
  const match = link.match(itemLink);
  if (!match) return false;
  const [, kind, id] = match;
  if (kind === "document") await workspace.activate(id);
  if (kind === "task") {
    if (!project.tasks.some((task) => task.id === id)) throw Error("This task was deleted.");
    workspace.showProject("tasks", id);
  }
  if (kind === "topic") {
    if (!project.topics.some((topic) => topic.id === id)) throw Error("This topic was deleted.");
    workspace.showProject("understanding", id);
  }
  return true;
}
