import { expect, test } from "vitest";
import { projectTaskSchema } from "./project";
import { projectTree } from "./project-tree";

function item(title: string, parentId: string | null = null, status = "todo") {
  return projectTaskSchema.parse({ id: crypto.randomUUID(), title, parentId, status });
}

test("active work keeps ancestors visible without promoting siblings or hiding review", () => {
  const goal = item("Release", null, "done");
  const part = item("Manual", goal.id);
  const review = item("Examples", part.id, "review");
  const queued = item("Index", goal.id);
  const archived = item("Old release", null, "done");
  const tree = projectTree([review, goal, part, queued, archived]);
  expect(tree.order).toEqual([goal, part, review, queued, archived]);
  expect(tree.ancestors(review)).toEqual([goal, part]);
  expect(tree.active).toEqual(new Set([goal.id, part.id, review.id]));
  expect(tree.roots.filter(task => tree.unfinished.has(task.id))).toEqual([goal]);
  expect(projectTree([archived], new Set([archived.id])).active.has(archived.id)).toBe(true);
});

test("a large plan keeps its source order, including after a branch finishes", () => {
  const roots = Array.from({ length: 5 }, (_, i) => item(String(i)));
  const tasks = roots.flatMap(root => [root, ...Array.from({length: 20}, (_, i) =>
    item(String(i), root.id, i === 8 ? "in-progress" : "done"))]);
  const tree = projectTree(tasks);
  expect(tree.order).toEqual(tasks);
  expect(tree.active.size).toBe(10);
  expect(tree.roots).toEqual(roots);
});

test("waiting is distinct from active work and clears after the dependency reaches review", () => {
  const first = item("Check report");
  const goal = item("Publish");
  const queued = { ...item("Send", goal.id), blockedBy: [first.id] };
  const tree = projectTree([goal, queued, first]);
  expect(tree.blocked).toEqual(new Set([goal.id, queued.id]));
  expect(tree.summaries.get(goal.id)).toBe("1 blocked");
  expect(tree.active.size).toBe(0);
  const ready = projectTree([goal, queued, { ...first, status: "review" }]);
  expect(ready.blocked.size).toBe(0);
  expect(ready.summaries.get(goal.id)).toBe("1 planned");
});
