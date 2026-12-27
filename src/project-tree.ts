import type { ProjectTask } from "./project";

export function projectTree(tasks: ProjectTask[], waiting: Set<string> = new Set()) {
  const children = new Map<string | null, ProjectTask[]>();
  const byId = new Map(tasks.map(task => [task.id, task]));
  for (const task of tasks) {
    const parent = task.parentId && byId.has(task.parentId) ? task.parentId : null;
    const siblings = children.get(parent) ?? [];
    siblings.push(task);
    children.set(parent, siblings);
  }
  const active = new Set<string>();
  const blocked = new Set<string>();
  const unfinished = new Set<string>();
  const summaries = new Map<string, string>();
  const order: ProjectTask[] = [];
  const seen = new Set<string>();
  const visit = (task: ProjectTask) => {
    if (seen.has(task.id)) return;
    seen.add(task.id);
    order.push(task);
    const items = children.get(task.id) ?? [];
    items.forEach(visit);
    if ((task.status === "todo" && task.blockedBy.some(id => {
      const dependency = byId.get(id);
      return dependency && dependency.status !== "review" && dependency.status !== "done";
    })) || items.some(item => blocked.has(item.id))) blocked.add(task.id);
    if (waiting.has(task.id) || task.sentBack || task.redoAfter ||
        (task.status !== "todo" && task.status !== "done") ||
        items.some(item => active.has(item.id))) active.add(task.id);
    if (task.status === "todo" && items.length) {
      const running = items.filter(item => active.has(item.id)).length;
      const stopped = items.filter(item => blocked.has(item.id)).length;
      const done = items.filter(item => item.status === "done").length;
      if (running) summaries.set(task.id, `${running} active`);
      else if (stopped) summaries.set(task.id, `${stopped} blocked`);
      else if (done) summaries.set(task.id, `${done} of ${items.length} done`);
      else summaries.set(task.id, `${items.length} planned`);
    }
    if (active.has(task.id) || task.status !== "done" ||
        items.some(item => unfinished.has(item.id))) unfinished.add(task.id);
  };
  const roots = children.get(null) ?? [];
  roots.forEach(visit);
  for (const task of tasks) {
    if (seen.has(task.id)) continue;
    roots.push(task);
    visit(task);
  }
  function ancestors(task: ProjectTask) {
    const path: ProjectTask[] = [];
    const visited = new Set([task.id]);
    let parent = task.parentId && byId.get(task.parentId);
    while (parent && !visited.has(parent.id)) {
      path.push(parent);
      visited.add(parent.id);
      parent = parent.parentId && byId.get(parent.parentId);
    }
    return path.reverse();
  }
  return { roots, children, active, blocked, summaries, unfinished, order, ancestors };
}
