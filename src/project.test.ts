import { expect, test } from "vitest";
import {
  agentProjectActionSchema,
  applyAgentAction,
  applyHumanAction,
  awaitsAnswer,
  needsReply,
  openBlockers,
  projectSchema,
  unreviewedSources,
} from "./project";
import { parseDay } from "./dates";
import type { Project } from "./project";
import { Spaces, spacesSchema } from "./spaces";

const empty = projectSchema.parse({});

test("keeps the human's task unchanged by every agent action", () => {
  const planned = applyHumanAction(empty, {
    kind: "task-add",
    id: crypto.randomUUID(),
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
      reason: "You named the layers, but not why drainage matters.",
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
  const planned = applyHumanAction(empty, { kind: "task-add", id: crypto.randomUUID(), title: "Water" });
  const id = planned.tasks[0].id;
  const timed = applyHumanAction(planned, {
    kind: "task-update",
    id,
    patch: { hours: 3, due: "2026-05-01" },
  });
  const done = applyHumanAction(timed, {
    kind: "task-done",
    id,
  });
  expect(done.tasks[0]).toMatchObject({
    title: "Water",
    hours: 3,
    due: "2026-05-01",
    status: "done",
    doneBy: "human",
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
    applyHumanAction(project, { kind: "task-add", id: crypto.randomUUID(), title: "Prune" }),
  );
  spaces.update(id, { title: "Orchard", documentIds: [], homeId: null });
  spaces.setPomodoro(true);
  const restored = spacesSchema.parse(
    JSON.parse(JSON.stringify(spaces.getSnapshot())),
  );
  expect(restored.spaces[0].project.tasks[0].title).toBe("Prune");
  expect(restored.pomodoro).not.toBeNull();
});

const [soil, bed, seeds, harvest] = [1, 2, 3, 4].map(
  (index) => `00000000-0000-4000-8000-00000000000${index}`,
);

function garden(): Project {
  let project = applyAgentAction(
    empty,
    { kind: "topic-set", topicId: soil, title: "Soil", level: null },
    "tutor",
  );
  for (const [id, title] of [
    [bed, "Prepare the bed"],
    [seeds, "Sow the seeds"],
    [harvest, "Plan the harvest"],
  ])
    project = applyHumanAction(project, { kind: "task-add", id, title });
  for (const [id, blocker] of [
    [seeds, bed],
    [harvest, seeds],
  ])
    project = applyHumanAction(project, {
      kind: "task-update",
      id,
      patch: { blockedBy: [blocker] },
    });
  return project;
}

function work(project: Project, taskId: string, topicIds: string[], agent = "digger"): Project {
  const finished = applyAgentAction(
    applyAgentAction(
      project,
      { kind: "task-start", taskId, topicIds, takeOver: false },
      agent,
    ),
    { kind: "task-finish", taskId, result: "Finished", evidence: "/garden/notes.md" },
    agent,
  );
  return applyAgentAction(
    finished,
    { kind: "task-check", taskId, passed: true, note: "The notes show it." },
    "checker",
  );
}

const status = (project: Project) => project.tasks.map((task) => task.status);

test("sends work on the human's topics to review and closes the rest", () => {
  const reviewed = work(garden(), bed, [soil]);
  expect(reviewed.tasks[0]).toMatchObject({ status: "review", doneBy: null });
  const delegated = work(garden(), bed, []);
  expect(delegated.tasks[0]).toMatchObject({ status: "done", doneBy: "agent" });
  const reclaimed = applyHumanAction(delegated, {
    kind: "task-update",
    id: bed,
    patch: { topicIds: [soil] },
  });
  expect(reclaimed.tasks[0]).toMatchObject({ status: "review", doneBy: null });
});

test("keeps the human's topic choice when an agent starts the task", () => {
  const chosen = applyHumanAction(garden(), {
    kind: "task-update",
    id: bed,
    patch: { topicIds: [soil] },
  });
  expect(work(chosen, bed, []).tasks[0].status).toBe("review");
});

test("lets agents build on unreviewed work and redoes it when a result is sent back", () => {
  expect(() => work(garden(), seeds, [])).toThrow();
  let project = work(work(garden(), bed, [soil]), seeds, []);
  expect(status(project)).toEqual(["review", "done", "todo"]);
  expect(openBlockers(project.tasks[2], project.tasks)).toEqual([]);
  expect(unreviewedSources(project.tasks, harvest).map(({ id }) => id)).toEqual([bed]);
  project = applyHumanAction(project, {
    kind: "task-send-back",
    id: bed,
    text: "Too shallow",
  });
  expect(status(project)).toEqual(["todo", "todo", "todo"]);
  expect(project.tasks.map((task) => task.redoAfter)).toEqual([null, bed, null]);
  expect(() => work(project, seeds, [])).toThrow();
  project = work(work(project, bed, [soil]), seeds, []);
  expect(project.tasks[0].sentBack).toBeNull();
  expect(project.tasks[1].redoAfter).toBeNull();
});

test("gives a started task to one agent at a time", () => {
  const start = { kind: "task-start", taskId: bed, topicIds: [] as string[], takeOver: false } as const;
  const started = applyAgentAction(garden(), start, "digger");
  expect(() => applyAgentAction(started, start, "planter")).toThrow();
  expect(() => applyAgentAction(garden(), start, null)).toThrow();
  const taken = applyAgentAction(started, { ...start, takeOver: true }, "planter");
  expect(taken.tasks[0].agentId).toBe("planter");
  expect(() =>
    applyAgentAction(taken, { kind: "task-finish", taskId: bed, result: "Dug", evidence: "/garden/bed.png" }, "digger"),
  ).toThrow();
});

test("rejects tasks that block each other", () => {
  expect(() =>
    applyHumanAction(garden(), {
      kind: "task-update",
      id: bed,
      patch: { blockedBy: [harvest] },
    }),
  ).toThrow();
});

test("reads tasks saved with a done flag", () => {
  const saved = (done: boolean) =>
    projectSchema.parse({ tasks: [{ id: bed, title: "Dig", done }] }).tasks[0];
  expect(saved(true)).toMatchObject({ status: "done", doneBy: "human" });
  expect(saved(false).status).toBe("todo");
});

test("reads the days people type", () => {
  const now = new Date(2026, 11, 26, 9);
  const days = {
    today: "2026-12-26", tom: "2026-12-27", fri: "2027-01-01", sat: "2027-01-02",
    "jan 5": "2027-01-05", "5 january": "2027-01-05", "dec 30": "2026-12-30",
    "3d": "2026-12-29", "in 2 weeks": "2027-01-09", "2027-03-01": "2027-03-01",
  };
  expect(Object.keys(days).map((day) => parseDay(day, now))).toEqual(Object.values(days));
  expect(["", "feb 30", "soon", "99"].map((day) => parseDay(day, now))).toEqual([null, null, null, null]);
});

test("records what happened and lets agents answer the human's note", () => {
  const note = "00000000-0000-4000-8000-000000000009";
  let project = work(garden(), bed, [soil]);
  project = applyHumanAction(project, { kind: "task-send-back", id: bed, text: "Too shallow" });
  expect(project.tasks[0].history.map(({ kind }) => kind)).toEqual(["started", "finished", "sent-back"]);
  project = applyHumanAction(project, { kind: "note-add", id: note, targetId: bed, text: "Use the long spade" });
  project = applyAgentAction(project, { kind: "aside-answer", asideId: note, messageId: crypto.randomUUID(), text: "Will do" }, "digger");
  expect(project.asides[0].messages.map(({ author }) => author)).toEqual(["human", "agent"]);
});

test("holds a result back until another agent has checked it", () => {
  let project = applyAgentAction(
    garden(),
    { kind: "task-start", taskId: bed, topicIds: [soil], takeOver: false },
    "digger",
  );
  const finish = { kind: "task-finish", taskId: bed, result: "Dug", evidence: "/garden/bed.png" } as const;
  const check = { kind: "task-check", taskId: bed, passed: false, note: "The photo shows no bed." } as const;
  project = applyAgentAction(project, finish, "digger");
  expect(project.tasks[0].status).toBe("checking");
  expect(openBlockers(project.tasks[1], project.tasks)).toHaveLength(1);
  expect(() => applyAgentAction(project, check, "digger")).toThrow();
  project = applyAgentAction(project, check, "checker");
  expect(project.tasks[0]).toMatchObject({ status: "in-progress", agentId: "digger", check: { passed: false } });
  project = applyAgentAction(project, { ...finish, result: "Dug again" }, "digger");
  project = applyAgentAction(project, { ...check, passed: true }, "checker");
  expect(project.tasks[0]).toMatchObject({ status: "review", result: "Dug again" });
});

test("limits what agents can put in front of the human", () => {
  const finish = { kind: "task-finish", taskId: bed, result: "Dug", evidence: "/garden/bed.png" };
  const accepts = (action: unknown) => agentProjectActionSchema.safeParse(action).success;
  expect(accepts(finish)).toBe(true);
  expect(accepts({ ...finish, result: "x".repeat(321) })).toBe(false);
  expect(accepts({ ...finish, evidence: "It works" })).toBe(false);
  const ask = (asideId: string) =>
    ({ kind: "aside-add", asideId, targetId: bed, asideKind: "question", text: "How deep?" }) as const;
  let project = applyAgentAction(garden(), ask(soil), "digger");
  expect(() => applyAgentAction(project, ask(seeds), "planter")).toThrow();
  expect(() => applyAgentAction(project, { kind: "aside-close", asideId: soil }, "planter")).toThrow();
  project = applyAgentAction(project, { kind: "aside-close", asideId: soil }, "digger");
  expect(applyAgentAction(project, ask(seeds), "planter").asides).toHaveLength(2);
});

const join = (name: string) => ({ kind: "agent-join", name, role: "" }) as const;

test("keeps at most one unanswered message from the coordinator", () => {
  const say = (messageId: string, text: string) =>
    ({ kind: "chat-reply", messageId, text, question: null }) as const;
  const joined = applyAgentAction(empty, join("Neon"), "gemini:1");
  let project = applyHumanAction(joined, { kind: "chat-send", id: soil, text: "Where are we?", comments: [], to: null });
  project = applyAgentAction(project, say(bed, "Looking."), "gemini:1");
  project = applyAgentAction(project, say(seeds, "The bed is ready."), "gemini:1");
  expect(project.chat.map(({ text }) => text)).toEqual(["Where are we?", "The bed is ready."]);
  project = applyHumanAction(project, { kind: "chat-send", id: harvest, text: "Good", comments: [], to: null });
  expect(applyAgentAction(project, say(bed, "Sowing next."), "gemini:1").chat).toHaveLength(4);
});

test("sends each message to one connected agent and keeps agents' messages apart", () => {
  const reply = (messageId: string, question: string | null) =>
    ({ kind: "chat-reply", messageId, text: "Here", question }) as const;
  expect(() => applyAgentAction(empty, reply(bed, null), "gemini:1")).toThrow();
  let project = applyAgentAction(empty, join("Neon"), "gemini:1");
  project = applyAgentAction(project, join("Digger"), "codex:2");
  project = applyAgentAction(project, join("Neon 2"), "gemini:1");
  expect(project.agents.map(({ name }) => name)).toEqual(["Neon 2", "Digger"]);
  project = applyAgentAction(project, reply(bed, "Is it deep enough?"), "gemini:1");
  project = applyAgentAction(project, reply(seeds, null), "codex:2");
  expect(project.chat).toHaveLength(2);
  const long = { ...reply(harvest, null), text: "word ".repeat(60) };
  expect(() => applyAgentAction(project, long, "gemini:1")).toThrow("Split text");
  expect(awaitsAnswer(project)).toBe(true);
  project = applyAgentAction(project, { kind: "agent-leave" }, "codex:2");
  const later = applyAgentAction(project, reply(harvest, null), "gemini:1");
  expect(later.chat.map(({ agentId }) => agentId)).toEqual(["gemini:1"]);
  const send = { kind: "chat-send" as const, id: soil, text: "Hello", comments: [] };
  expect(() => applyHumanAction(project, { ...send, to: "codex:2" })).toThrow();
  project = applyHumanAction(project, { ...send, to: "gemini:1" });
  expect(project.chat.at(-1)?.to).toBe("gemini:1");
  expect(awaitsAnswer(project)).toBe(false);
});

test("sends comments on passages with or without a message", () => {
  const comment = { messageId: bed, quote: "18 cm", text: "Is that enough?" };
  const send = { kind: "chat-send" as const, id: soil, text: "", comments: [], to: null };
  expect(() => applyHumanAction(empty, send)).toThrow("Write a message");
  const project = applyHumanAction(empty, { ...send, comments: [comment] });
  expect(project.chat[0].comments).toEqual([comment]);
  expect(projectSchema.parse(project)).toEqual(project);
});

test("lets agents link only to tasks and topics that exist", () => {
  const joined = applyAgentAction(empty, join("Neon"), "gemini:1");
  const project = applyHumanAction(joined, { kind: "task-add", id: bed, title: "Dig" });
  const link = (id: string) =>
    ({ kind: "chat-reply", messageId: seeds, text: `See [Dig](inknb://task/${id})`, question: null }) as const;
  expect(applyAgentAction(project, link(bed), "gemini:1").chat).toHaveLength(1);
  expect(() => applyAgentAction(project, link(soil), "gemini:1")).toThrow("names no task");
  const wordy = { ...link(bed), text: "word \n".repeat(80) };
  expect(() => applyAgentAction(project, wordy, "gemini:1")).toThrow("400 characters");
});

test("explains each level and lets topic questions wait", () => {
  const level = { kind: "topic-set", topicId: soil, title: "Soil", level: 2 } as const;
  const reason = "You named the layers, but not why drainage matters.";
  expect(() => applyAgentAction(garden(), level, "tutor")).toThrow("Give the reason");
  let project = applyAgentAction(garden(), { ...level, reason }, "tutor");
  project = applyAgentAction(project, { ...level, title: "Soil health" }, "tutor");
  expect(project.topics[0]).toEqual({ id: soil, title: "Soil health", level: 2, reason });
  expect(() => applyAgentAction(project, { ...level, level: 3 }, "tutor")).toThrow("Give the reason");
  const asideId = crypto.randomUUID();
  project = applyAgentAction(
    project,
    { kind: "aside-add", asideId, targetId: soil, asideKind: "question", text: "Why drain?" },
    "tutor",
  );
  expect(needsReply(soil, project)).toBe(false);
  project = applyHumanAction(project, { kind: "aside-reply", id: asideId, text: "Roots need air." });
  project = applyAgentAction(
    project,
    { kind: "aside-answer", asideId, messageId: crypto.randomUUID(), text: "And in clay?" },
    "tutor",
  );
  expect(needsReply(soil, project)).toBe(true);
});

test("lets agents close the human's notes on topics only", () => {
  const [topicNote, taskNote] = [crypto.randomUUID(), crypto.randomUUID()];
  let project = garden();
  for (const [id, targetId] of [[topicNote, soil], [taskNote, bed]])
    project = applyHumanAction(project, { kind: "note-add", id, targetId, text: "Soil holds water." });
  project = applyAgentAction(project, { kind: "aside-close", asideId: topicNote }, "tutor");
  expect(project.asides[0].resolved).toBe(true);
  expect(() =>
    applyAgentAction(project, { kind: "aside-close", asideId: taskNote }, "tutor"),
  ).toThrow("Only the agent");
});

test("keeps a short to-do list that only the human checks off", () => {
  const todo = (todoId: string, text = "Name the benchmark", link?: string) =>
    ({ kind: "todo-set", todoId, text, link }) as const;
  const first = crypto.randomUUID();
  expect(() => applyAgentAction(garden(), todo(first), "gemini:1")).toThrow("Join the workspace");
  let project = applyAgentAction(garden(), { kind: "agent-join", name: "Neon", role: "" }, "gemini:1");
  expect(() => applyAgentAction(project, todo(first, "Read", `inknb://task/${first}`), "gemini:1")).toThrow("names no task");
  project = applyAgentAction(project, todo(first, "Prepare the bed", `inknb://task/${bed}`), "gemini:1");
  for (let index = 0; index < 4; index += 1)
    project = applyAgentAction(project, todo(crypto.randomUUID()), "gemini:1");
  expect(() => applyAgentAction(project, todo(crypto.randomUUID()), "gemini:1")).toThrow("already has 5");
  project = applyHumanAction(project, { kind: "todo-done", id: first, done: true });
  project = applyAgentAction(project, todo(first, "Prepare one bed"), "gemini:1");
  expect(project.todos[0]).toMatchObject({ text: "Prepare one bed", done: true });
  project = applyAgentAction(project, { kind: "todo-remove", todoId: first }, "gemini:1");
  expect(project.todos).toHaveLength(4);
  expect(agentProjectActionSchema.safeParse({ kind: "todo-done", id: first, done: true }).success).toBe(false);
});

test("lets agents drop a topic nobody relies on", () => {
  const remove = { kind: "topic-remove", topicId: soil } as const;
  expect(applyAgentAction(garden(), remove, "tutor").topics).toEqual([]);
  const linked = applyHumanAction(garden(), { kind: "task-update", id: bed, patch: { topicIds: [soil] } });
  expect(() => applyAgentAction(linked, remove, "tutor")).toThrow("A task depends");
  const noted = applyHumanAction(garden(), { kind: "note-add", id: crypto.randomUUID(), targetId: soil, text: "It drains." });
  expect(() => applyAgentAction(noted, remove, "tutor")).toThrow("The human has written");
});
