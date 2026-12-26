import { expect, test } from "vitest";
import {
  agentProjectActionSchema,
  applyAgentAction,
  applyHumanAction,
  projectSchema,
} from "./project";
import { Spaces, spacesSchema } from "./spaces";

const empty = projectSchema.parse({});

test("keeps the human's task unchanged by every agent action", () => {
  const planned = applyHumanAction(empty, {
    kind: "task-add",
    title: "Plant tomatoes",
  });
  const task = planned.tasks[0];
  const asideId = crypto.randomUUID();
  let project = applyAgentAction(
    planned,
    {
      kind: "topic-set",
      topicId: crypto.randomUUID(),
      title: "Soil",
      level: 2,
    },
    "tutor",
  );
  const aside = {
    kind: "aside-add",
    asideId,
    targetId: task.id,
    asideKind: "question",
    text: "Why tomatoes first?",
  } as const;
  project = applyAgentAction(project, aside, "tutor");
  project = applyAgentAction(project, aside, "tutor");
  project = applyHumanAction(project, {
    kind: "aside-reply",
    id: asideId,
    text: "They need the longest season.",
  });
  expect(project.tasks).toEqual([task]);
  expect(project.asides).toHaveLength(1);
  expect(project.asides[0].messages.map((message) => message.author)).toEqual([
    "agent",
    "human",
  ]);
  expect(
    agentProjectActionSchema.safeParse({
      kind: "task-update",
      id: task.id,
      patch: { title: "Plant peppers" },
    }).success,
  ).toBe(false);
  expect(() =>
    applyAgentAction(
      project,
      { ...aside, asideId: crypto.randomUUID(), targetId: crypto.randomUUID() },
      null,
    ),
  ).toThrow();
});

test("updates one planned field without clearing the others", () => {
  const planned = applyHumanAction(empty, { kind: "task-add", title: "Water" });
  const id = planned.tasks[0].id;
  const timed = applyHumanAction(planned, {
    kind: "task-update",
    id,
    patch: { hours: 3, due: "2026-05-01" },
  });
  const done = applyHumanAction(timed, {
    kind: "task-update",
    id,
    patch: { done: true },
  });
  expect(done.tasks[0]).toMatchObject({
    title: "Water",
    hours: 3,
    due: "2026-05-01",
    done: true,
  });
});

test("reads spaces saved before workspaces and keeps plans through membership changes", () => {
  const id = crypto.randomUUID();
  const legacy = {
    version: 1,
    defaultSpaceId: id,
    spaces: [
      { id, title: "Garden", documentIds: [], pinnedIds: [], homeId: null },
    ],
    windows: [],
    lastWindowId: null,
  };
  const spaces = new Spaces(legacy, () => undefined);
  expect(spaces.space(id).project).toEqual(empty);
  spaces.editProject(id, (project) =>
    applyHumanAction(project, { kind: "task-add", title: "Prune" }),
  );
  spaces.update(id, { title: "Orchard", documentIds: [], homeId: null });
  spaces.setPomodoro(true);
  const restored = spacesSchema.parse(
    JSON.parse(JSON.stringify(spaces.getSnapshot())),
  );
  expect(restored.spaces[0].project.tasks[0].title).toBe("Prune");
  expect(restored.pomodoro).not.toBeNull();
});
