import { expect, test } from "vitest";
import {
  acknowledgeChat,
  agentProject,
  passageEvent,
  pendingChat,
  agentProjectActionSchema,
  applyAgentAction,
  applyHumanAction,
  awaitsAnswer,
  openBlockers,
  projectSchema,
  unreviewedSources,
} from "./project";
import { parseDay } from "./dates";
import type { AgentProjectAction, Project } from "./project";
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
  let project = applyHumanAction(joined, { kind: "chat-send", id: soil, text: "Where are we?", to: null });
  project = applyAgentAction(project, say(bed, "Looking."), "gemini:1");
  project = applyAgentAction(project, say(seeds, "The bed is ready."), "gemini:1");
  expect(project.chat.map(({ text }) => text)).toEqual(["Where are we?", "The bed is ready."]);
  project = applyHumanAction(project, { kind: "chat-send", id: harvest, text: "Good", to: null });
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
  const send = { kind: "chat-send" as const, id: soil, text: "Hello" };
  expect(() => applyHumanAction(project, { ...send, to: "codex:2" })).toThrow();
  project = applyHumanAction(project, { ...send, to: "gemini:1" });
  expect(project.chat.at(-1)?.to).toBe("gemini:1");
  expect(awaitsAnswer(project)).toBe(false);
});

test("only the selected recipient can acknowledge a pending chat, once per message", () => {
  const first = "codex:1";
  const second = "gemini:2";
  let p = applyAgentAction(empty, join("Robin"), first);
  p = applyAgentAction(p, join("Sam"), second);
  const send = (id: string, to: string) => applyHumanAction(p, { kind: "chat-send", id, to, text: "Hi" });
  p = send(soil, first);
  expect(acknowledgeChat(p, second)).toBe(p);
  p = projectSchema.parse(acknowledgeChat(p, first));
  expect(pendingChat(p.chat).get(first)?.pickedUpAt).toBeTruthy();
  expect(acknowledgeChat(p, first)).toBe(p);
  p = send(bed, first);
  p = send(seeds, second);
  expect(pendingChat(p.chat).get(first)?.pickedUpAt).toBeUndefined();
  expect(pendingChat(p.chat).size).toBe(2);
  p = applyAgentAction(p, { kind: "chat-reply", messageId: harvest, text: "Hello", question: null }, second);
  expect([...pendingChat(p.chat).keys()]).toEqual([first]);
  expect(acknowledgeChat(p, second)).toBe(p);
  p = applyAgentAction(p, { kind: "agent-leave" }, first);
  expect(acknowledgeChat(p, first)).toBe(p);
});

test("lets agents look up notes without attaching them to the next prompt or requesting a reply", () => {
  const author = "codex:1";
  const joined = applyAgentAction(empty, { ...join("Robin"), role: "Coordinator" }, author);
  const reply = { kind: "chat-reply", messageId: bed, text: "Use 18 cm.", question: null } as const;
  const original = applyAgentAction(joined, reply, author);
  const note = {
    kind: "note-add", id: soil, targetId: bed, text: "Is that enough?",
    passage: { from: 4, to: 9, quote: "18 cm" },
  } as const;
  expect(() => applyHumanAction(empty, note)).toThrow("no longer available");
  let project = projectSchema.parse(applyHumanAction(original, note));
  expect(project.chat).toEqual(original.chat);
  expect(pendingChat(project.chat).size).toBe(0);
  expect(passageEvent(project, note)).toBeNull();
  expect(agentProject(project, author).asides).toEqual([]);
  expect(agentProject(project, author, true).asides[0]).toMatchObject({
    passage: { ...note.passage, recipient: null },
    messages: [{ text: note.text }],
  });
  const next = applyHumanAction(project, { kind: "chat-send", id: harvest, text: "Next topic", to: author });
  expect(next.chat.at(-1)).toMatchObject({ text: "Next topic", comments: [], to: author });
  expect(JSON.stringify(agentProject(next, author))).not.toContain(note.text);
  expect(agentProject(next, author, true).asides).toEqual(project.asides);
  const answer = { kind: "aside-answer", asideId: soil, messageId: seeds, text: "Yes." } as const;
  expect(() => applyAgentAction(project, answer, author)).toThrow("unavailable");
  const ask = { kind: "aside-ask", id: soil, recipient: author } as const;
  expect(() => applyHumanAction(project, { ...ask, recipient: "codex:2" })).toThrow();
  project = applyHumanAction(project, ask);
  expect(passageEvent(project, ask)).toEqual({ change: "note-add", to: author });
  expect(agentProject(project).asides).toEqual([]);
  expect(agentProject(project, "codex:2").asides).toEqual([]);
  expect(agentProject(project, author).asides[0].passage?.quote).toBe("18 cm");
  expect(() => applyAgentAction(project, answer, "codex:2")).toThrow("unavailable");
  project = applyAgentAction(project, answer, author);
  expect(project.chat).toEqual(original.chat);
  expect(project.asides[0].messages.map(m => m.text)).toEqual(["Is that enough?", "Yes."]);
  expect(agentProject(project, author).asides).toEqual([]);
  expect(agentProject(project, author, true).asides).toEqual(project.asides);
  expect(agentProject(project, "codex:2", true).asides).toEqual([]);
  project = applyAgentAction(project, { ...reply, messageId: harvest, text: "Updated." }, author);
  expect(project.chat[0]).toEqual(original.chat[0]);
  project = applyHumanAction(project, { kind: "chat-clear", id: seeds, agentId: author });
  project = applyAgentAction(project, { kind: "chat-reset-result", requestId: seeds, started: true }, author);
  expect(project.earlierChat?.[0]).toEqual(original.chat[0]);
  expect(project.asides[0].messages).toHaveLength(2);
  expect(agentProject(project, author).asides).toEqual([]);
  expect(agentProject(project, author, true).asides).toEqual(project.asides);
  const followup = { kind: "aside-reply", id: soil, text: "Why?" } as const;
  project = applyHumanAction(project, followup);
  expect(passageEvent(project, followup)).toEqual({ change: "aside-reply", to: author });
  expect(agentProject(project, author).asides[0].messages).toHaveLength(3);
  expect(project.chat).toEqual([]);
  project = applyHumanAction(project, { kind: "aside-resolve", id: soil });
  expect(agentProject(project, author).asides).toEqual([]);
});

test("retains historical comments but rejects empty new chat messages", () => {
  const comment = { messageId: bed, quote: "18 cm", text: "Is that enough?" };
  const send = { kind: "chat-send" as const, id: soil, text: "", to: null };
  expect(() => applyHumanAction(empty, send)).toThrow("Write a message");
  const project = projectSchema.parse({ chat: [
    { ...send, author: "human", comments: [comment], createdAt: new Date().toISOString() },
  ] });
  expect(project.chat[0].comments).toEqual([comment]);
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

test("explains each level", () => {
  const level = { kind: "topic-set", topicId: soil, title: "Soil", level: 2 } as const;
  const reason = "You named the layers, but not why drainage matters.";
  expect(() => applyAgentAction(garden(), level, "tutor")).toThrow("Give the reason");
  let project = applyAgentAction(garden(), { ...level, reason }, "tutor");
  project = applyAgentAction(project, { ...level, title: "Soil health" }, "tutor");
  expect(project.topics[0]).toEqual({ id: soil, title: "Soil health", level: 2, reason });
  expect(() => applyAgentAction(project, { ...level, level: 3 }, "tutor")).toThrow("Give the reason");
});

test("teaches in one conversation with one open question", () => {
  const ask = (messageId: string, text: string) =>
    ({ kind: "lesson-ask", messageId, topicId: soil, text }) as const;
  const [first, second, third] = [1, 2, 3].map(() => crypto.randomUUID());
  let project = applyAgentAction(garden(), { kind: "agent-join", name: "Neon", role: "" }, "gemini:1");
  expect(() => applyAgentAction(project, ask(first, "Why drain?"), "gemini:2")).toThrow("Join the workspace");
  project = applyAgentAction(project, ask(first, "Why drain?"), "gemini:1");
  project = applyAgentAction(project, ask(second, "What does drainage do?"), "gemini:1");
  project = applyHumanAction(project, { kind: "lesson-answer", id: crypto.randomUUID(), topicId: soil, text: "Roots need air." });
  project = applyAgentAction(project, ask(third, "And in clay?"), "gemini:1");
  expect(project.lesson.map(({ text }) => text)).toEqual(["What does drainage do?", "Roots need air.", "And in clay?"]);
  expect(() =>
    applyAgentAction(
      project,
      { kind: "aside-add", asideId: crypto.randomUUID(), targetId: soil, asideKind: "question", text: "Why?" },
      "gemini:1",
    ),
  ).toThrow("project_lesson_ask");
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

const plannerId = "gemini:planner";
const plan = (project: Project, changes: Extract<AgentProjectAction, { kind: "project-organize" }>["changes"]) =>
  applyAgentAction(project, { kind: "project-organize", revision: project.structureRevision, changes }, plannerId);
const undo = (project: Project) =>
  applyHumanAction(project, { kind: "project-undo", revision: project.structureRevision });
const siblings = (project: Project, parentId: string | null) =>
  project.tasks.filter((task) => task.parentId === parentId).map(({ id }) => id);

test("defaults old plans to editable roots and protects legacy wording", () => {
  const legacy = projectSchema.parse({
    tasks: [{ id: bed, title: "Dig", brief: "By hand", doneWhen: "Level" }],
  });
  expect(legacy).toMatchObject({ structureRevision: 0, structureUndo: [], tasks: [{ parentId: null, locked: false }] });
  const joined = applyAgentAction(legacy, join("Planner"), plannerId);
  expect(() => plan(joined, [{ id: bed, parentId: null, title: "Dig deeper" }])).toThrow("title");
  for (const extra of [{ brief: "New" }, { doneWhen: "New" }, { remove: true }])
    expect(agentProjectActionSchema.safeParse({
      kind: "project-organize", revision: 0, changes: [{ id: bed, parentId: null, ...extra }],
    }).success).toBe(false);
});

test("requires membership and a current revision, and respects a human lock", () => {
  const original = garden();
  const action = {
    kind: "project-organize", revision: original.structureRevision, changes: [{ id: seeds, parentId: bed }],
  } as const;
  const organize = (project: Project) =>
    applyAgentAction(project, { ...action, changes: [...action.changes] }, plannerId);
  expect(() => organize(original)).toThrow("Join");
  const joined = applyAgentAction(original, join("Planner"), plannerId);
  const frozen = applyHumanAction(joined, { kind: "task-lock", id: bed, locked: true });
  expect(() => plan(frozen, [...action.changes])).toThrow("locked");
  const moved = applyHumanAction(frozen, { kind: "task-update", id: seeds, patch: { parentId: bed } });
  expect(siblings(moved, bed)).toEqual([seeds]);
  expect(undo(moved).tasks).toEqual(frozen.tasks);
  const thawed = applyHumanAction(frozen, { kind: "task-lock", id: bed, locked: false });
  expect(() => organize(thawed)).toThrow("revision");
  const planned = organize(joined);
  expect(() => organize(planned)).toThrow("revision");
  expect(() => applyHumanAction(planned, { kind: "project-undo", revision: action.revision })).toThrow("revision");
  expect(() => organize(undo(planned))).toThrow("revision");
});

test("organizes new and existing tasks atomically with forward references and one persisted undo", () => {
  const project = applyAgentAction(garden(), join("Planner"), plannerId);
  const parent = crypto.randomUUID();
  const child = crypto.randomUUID();
  const changed = plan(project, [
    { id: bed, parentId: parent, beforeId: child, blockedBy: [seeds] },
    { id: child, title: "Water", parentId: parent, beforeId: seeds },
    { id: seeds, parentId: parent, blockedBy: [] },
    { id: parent, title: "Spring", parentId: null, beforeId: harvest },
  ]);
  expect(siblings(changed, parent)).toEqual([bed, child, seeds]);
  expect(siblings(changed, null)).toEqual([parent, harvest]);
  expect(changed.tasks.find(({ id }) => id === bed)?.blockedBy).toEqual([seeds]);
  expect(changed.structureRevision).toBe(project.structureRevision + 1);
  expect(changed.structureUndo).toHaveLength(project.structureUndo.length + 1);
  expect(changed.structureUndo.at(-1)?.summary).toMatch(/^Planner .*4 items$/);
  const restored = undo(projectSchema.parse(JSON.parse(JSON.stringify(changed))));
  expect(restored.tasks).toEqual(project.tasks);
  expect(restored.structureUndo).toEqual(project.structureUndo);
});

test("rejects duplicate, missing, cyclic or inconsistent changes without partial writes", () => {
  const project = applyAgentAction(garden(), join("Planner"), plannerId);
  const snapshot = structuredClone(project);
  const fresh = { id: crypto.randomUUID(), title: "Water", parentId: null };
  const root = { id: bed, parentId: null };
  const unknown = crypto.randomUUID();
  for (const changes of [
    [root, root],
    [{ id: unknown, parentId: null }],
    [{ ...root, parentId: unknown }],
    [{ ...root, beforeId: unknown }],
    [{ ...root, blockedBy: [unknown] }],
    [{ ...root, blockedBy: [fresh.id, fresh.id] }],
    [{ ...root, blockedBy: [harvest] }],
    [{ ...root, parentId: seeds }, { id: seeds, parentId: bed }],
    [{ ...root, beforeId: seeds }, { id: seeds, parentId: null, beforeId: bed }],
    [{ ...root, beforeId: seeds }, { id: seeds, parentId: fresh.id }],
    [{ ...root, beforeId: bed }],
    [{ ...root, id: "bad-id", title: "Invalid" }],
  ]) expect(() => plan(project, [fresh, ...changes])).toThrow();
  expect(project).toEqual(snapshot);
});

test("keeps work, notes and human edits at the root while removing unused additions", () => {
  const project = applyAgentAction(empty, join("Planner"), plannerId);
  let planned = plan(project, [
    { id: bed, title: "Spring", parentId: null },
    { id: seeds, title: "Sow", parentId: bed },
    { id: soil, title: "Prepare", parentId: bed, blockedBy: [bed] },
    { id: harvest, title: "Pick", parentId: bed },
  ]);
  planned = applyHumanAction(planned, { kind: "task-update", id: soil, patch: { title: "Prepare by hand" } });
  planned = applyHumanAction(planned, { kind: "note-add", id: crypto.randomUUID(), targetId: harvest, text: "In July" });
  const finished = work(planned, seeds, []);
  const restored = undo(finished);
  expect(siblings(restored, null)).toEqual([seeds, soil, harvest]);
  expect(restored.tasks[0]).toEqual({ ...finished.tasks.find(({ id }) => id === seeds), parentId: null });
  expect(restored.tasks[1]).toMatchObject({ title: "Prepare by hand", blockedBy: [] });
  expect(restored.asides).toEqual(finished.asides);
  expect(() => undo(restored)).toThrow();
});

test("keeps long change descriptions readable and marks truncated summaries", () => {
  const add = (title: string) => projectSchema.parse(applyHumanAction(garden(), {
    kind: "task-add", id: crypto.randomUUID(), title,
  })).structureUndo.at(-1)!.summary;
  const title = "Prepare the soil and check drainage. ".repeat(5).trim();
  expect(add(title)).toContain(title);
  expect(add(title.repeat(5))).toMatch(/…$/);
});

test("undoes human creates and sibling moves while preserving later edits to existing tasks", () => {
  const project = garden();
  const addition = applyHumanAction(project, { kind: "task-add", id: crypto.randomUUID(), parentId: bed, title: "Dig\ndeep" });
  expect(addition.structureUndo.at(-1)?.summary).not.toContain("\n");
  expect(undo(addition).tasks).toEqual(project.tasks);
  expect(() => applyHumanAction(project, { kind: "task-add", id: bed, title: "Duplicate" })).toThrow();
  const moved = applyHumanAction(project, { kind: "task-update", id: harvest, patch: { beforeId: seeds } });
  expect(siblings(moved, null)).toEqual([bed, harvest, seeds]);
  const last = applyHumanAction(moved, { kind: "task-update", id: harvest, patch: { beforeId: null } });
  expect(siblings(last, null)).toEqual([bed, seeds, harvest]);
  const edited = applyHumanAction(last, { kind: "task-update", id: harvest, patch: { brief: "Pick ripe fruit" } });
  expect(undo(undo(edited)).tasks).toEqual(project.tasks.map((task) =>
    task.id === harvest ? { ...task, brief: "Pick ripe fruit" } : task));
});

test("deleting a parent promotes children in place and prevents undo from restoring references", () => {
  const project = applyAgentAction(garden(), join("Planner"), plannerId);
  const extra = crypto.randomUUID();
  const nested = plan(project, [
    { id: seeds, parentId: bed },
    { id: harvest, parentId: seeds },
    { id: extra, title: "Winter", parentId: bed },
  ]);
  const removed = applyHumanAction(nested, { kind: "task-remove", id: seeds });
  expect(siblings(removed, bed)).toEqual([harvest, extra]);
  expect(removed.tasks.find(({ id }) => id === harvest)?.blockedBy).toEqual([]);
  expect(() => undo(removed)).toThrow();
});

test("undoing older moves preserves root tasks retained by later links or work", () => {
  const project = applyAgentAction(garden(), join("Planner"), plannerId);
  const moved = plan(project, [{ id: harvest, parentId: bed }]);
  const child = crypto.randomUUID();
  const added = plan(moved, [{ id: child, title: "Water", parentId: harvest }]);
  const linked = applyAgentAction(added, {
    kind: "todo-set", todoId: crypto.randomUUID(), text: "Water today", link: `inknb://task/${child}`,
  }, plannerId);
  const completed = work(linked, bed, []);
  const restored = undo(undo(completed));
  expect(siblings(restored, null)).toEqual([bed, seeds, harvest, child]);
  expect(restored.tasks[0]).toEqual(completed.tasks.find(({ id }) => id === bed));
  expect(restored.todos).toEqual(linked.todos);
});

test("a lock protects only this item, its blockers and direct children", () => {
  const joined = applyAgentAction(empty, join("Planner"), plannerId);
  const original = plan(joined, [
    { id: bed, title: "Garden", parentId: null },
    { id: seeds, title: "Plant", parentId: bed },
    { id: soil, title: "Water", parentId: bed },
    { id: harvest, title: "Party", parentId: null },
  ]);
  const locked = projectSchema.parse(applyHumanAction(original, { kind: "task-lock", id: bed, locked: true }));
  const extra = { id: crypto.randomUUID(), title: "Pick dates", parentId: harvest };
  for (const change of [
    { id: bed, parentId: harvest },
    { id: bed, parentId: null, beforeId: null },
    { id: bed, parentId: null, blockedBy: [harvest] },
    { id: seeds, parentId: null },
    { id: soil, parentId: bed, beforeId: seeds },
    { id: crypto.randomUUID(), title: "Weed", parentId: bed },
  ]) expect(() => plan(locked, [extra, change])).toThrow("locked");
  expect(locked.tasks).toHaveLength(4);
  const deeper = { id: crypto.randomUUID(), title: "Sort seeds", parentId: seeds };
  const organized = plan(locked, [extra, deeper, { id: soil, parentId: bed, blockedBy: [seeds] }]);
  expect(siblings(organized, harvest)).toEqual([extra.id]);
  expect(siblings(organized, seeds)).toEqual([deeper.id]);
  expect(work(organized, bed, []).tasks.find(task => task.id === bed)).toMatchObject({ locked: true, status: "done" });
  expect(undo(locked).tasks.map(task => task.id)).toEqual([bed]);
  const unlocked = applyHumanAction(locked, { kind: "task-lock", id: bed, locked: false });
  expect(siblings(plan(unlocked, [{ id: bed, parentId: harvest }]), harvest)).toEqual([bed]);
});

test("a fresh chat keeps project work, lessons, earlier chat and messages sent during reset", () => {
  const agent = "codex:1";
  const start = applyAgentAction(garden(), { ...join("Sam"), role: "Coordinator" }, agent);
  const original = applyAgentAction(start, { kind: "chat-reply", messageId: soil, text: "Old", question: "Ready?" }, agent);
  original.lesson.push({ id: bed, author: "agent", agentId: agent, topicId: seeds, text: "Why?", createdAt: "now" });
  const clear = { kind: "chat-clear", id: harvest, agentId: agent } as const;
  const ack = { kind: "chat-reset-result", requestId: harvest, started: true } as const;
  const pending = applyHumanAction(original, clear);
  expect(pending.chat).toEqual(original.chat);
  expect(() => applyAgentAction(pending, ack, "codex:2")).toThrow();
  expect(() => applyAgentAction(pending, { ...ack, requestId: soil }, agent)).toThrow();
  const failed = applyAgentAction(pending, { ...ack, started: false }, agent);
  expect(failed.chat).toEqual(original.chat);
  expect(failed.earlierChat).toBeUndefined();
  const next = applyHumanAction(pending, { kind: "chat-send", id: seeds, to: agent, text: "Next" });
  const fresh = projectSchema.parse(applyAgentAction(next, ack, agent));
  expect(fresh.tasks).toEqual(original.tasks);
  expect(fresh.lesson).toEqual(original.lesson);
  expect(fresh.chat.map(message => message.text)).toEqual(["Next"]);
  expect(fresh.earlierChat).toEqual(original.chat);
  expect(awaitsAnswer(fresh)).toBe(false);
  expect(applyAgentAction(fresh, ack, agent)).toBe(fresh);
  const again = applyHumanAction(fresh, { ...clear, id: soil });
  const restarted = applyAgentAction(again, { ...ack, requestId: soil }, agent);
  expect(restarted.earlierChat?.map(message => message.text)).toEqual(["Old", "Next"]);
  expect(restarted.chat).toEqual([]);
});

test("only a coordinator can be reset and internal review links stay out of new replies", () => {
  const agent = "codex:1";
  const p = applyAgentAction(empty, join("Sam"), agent);
  expect(() => applyHumanAction(p, { kind: "chat-clear", agentId: agent, id: bed })).toThrow();
  expect(() => applyAgentAction(p, {
    kind: "chat-reply", messageId: soil, text: "Open [settings](inknb://boundary)", question: null,
  }, agent)).toThrow("internal");
});
