import { z } from "zod";

const text = z.string().trim().min(1).max(4000);
const identity = z.string().uuid();
const short = z.string().trim().min(1).max(600);
const result = z.string().trim().min(1).max(320);
const evidence = z.string().trim().max(2000).regex(/^(https?:\/\/|\/)/);

export const taskStepsSchema = z
  .array(z.object({ title: text, done: z.boolean() }))
  .max(50);
const brief = z.string().trim().min(1).max(20_000);
const taskEventSchema = z.object({
  id: identity,
  kind: z.enum(["started", "finished", "closed", "sent-back", "redo", "done", "reopened", "returned"]),
  agentId: z.string().nullable(),
  text: text.nullable(),
  createdAt: z.string(),
});
const taskFieldsSchema = z.object({
  id: identity,
  parentId: identity.nullable().default(null),
  locked: z.boolean().default(false),
  title: text,
  brief: brief.nullable().default(null),
  history: z.array(taskEventSchema).default([]),
  status: z.enum(["todo", "in-progress", "checking", "review", "done"]).default("todo"),
  doneBy: z.enum(["human", "agent"]).nullable().default(null),
  doneWhen: text.nullable().default(null),
  milestone: text.nullable().default(null),
  blockedBy: z.array(identity).default([]),
  topicIds: z.array(identity).nullable().default(null),
  topicsBy: z.enum(["human", "agent"]).nullable().default(null),
  agentId: z.string().nullable().default(null),
  steps: taskStepsSchema.default([]),
  result: text.nullable().default(null),
  evidence: evidence.nullable().default(null),
  check: z
    .object({ agentId: z.string(), passed: z.boolean(), note: result })
    .nullable()
    .default(null),
  sentBack: text.nullable().default(null),
  redoAfter: identity.nullable().default(null),
  hours: z.number().finite().positive().nullable().default(null),
  due: z.string().date().nullable().default(null),
});
const legacyDoneSchema = z.looseObject({ done: z.literal(true) });
export const projectTaskSchema = z.preprocess(
  (value) =>
    legacyDoneSchema.safeParse(value).success
      ? { status: "done", doneBy: "human", ...legacyDoneSchema.parse(value) }
      : value,
  taskFieldsSchema,
);
export const projectTopicSchema = z.object({
  id: identity,
  title: text,
  level: z.number().int().min(0).max(5).nullable().default(null),
  reason: text.nullable().default(null),
});
const passageSchema = z.object({
  from: z.number().int().nonnegative(),
  to: z.number().int().positive(),
  quote: z.string().min(1).max(8000),
}).refine(({ from, to }) => from < to);

export const projectAsideSchema = z.object({
  passage: passageSchema.safeExtend({
    recipient: z.string().nullable(),
    archived: z.boolean().optional(),
  }).optional(),
  id: identity,
  targetId: identity,
  kind: z.enum(["problem", "question", "source", "note"]),
  resolved: z.boolean().default(false),
  messages: z.array(
    z.object({
      id: identity,
      author: z.enum(["human", "agent"]),
      agentId: z.string().nullable().default(null),
      text,
      createdAt: z.string(),
    }),
  ),
});
export const projectAgentSchema = z.object({
  id: z.string().regex(/^[a-zA-Z0-9][a-zA-Z0-9._-]*:.+$/).max(300),
  name: z.string().trim().min(1).max(40),
  role: z.string().trim().max(60).default(""),
});
const chatCommentSchema = z.object({
  messageId: identity,
  quote: z.string().trim().min(1).max(2000),
  text,
});
export const chatMessageSchema = z.object({
  id: identity,
  author: z.enum(["human", "agent"]),
  agentId: z.string().nullable().default(null),
  text: z.string().trim().max(4000),
  comments: z.array(chatCommentSchema).default([]),
  question: text.nullable().default(null),
  to: z.string().nullable().default(null),
  pickedUpAt: z.string().optional(),
  createdAt: z.string(),
});
const itemLink = z
  .string()
  .regex(/^inknb:\/\/(boundary|(task|topic|document)\/[\da-f-]{36})$/i);
const todoSchema = z.object({
  id: identity,
  text,
  link: itemLink.nullable().default(null),
  agentId: z.string(),
  done: z.boolean().default(false),
});
const openTodos = 5;
const lessonMessageSchema = z.object({
  id: identity,
  author: z.enum(["human", "agent"]),
  agentId: z.string().nullable().default(null),
  topicId: identity,
  text,
  createdAt: z.string(),
});
const revision = z.number().int().nonnegative();
const structureUndoLimit = 50;
const structureUndoSchema = z.object({
  summary: short,
  created: z.array(z.object({ id: identity, title: text })),
  previous: z.array(z.object({
    id: identity,
    index: z.number().int().nonnegative(),
    parentId: identity.nullable(),
    blockedBy: z.array(identity),
  })),
});
const structureChangeSchema = z.strictObject({
  id: identity,
  parentId: identity.nullable(),
  beforeId: identity.nullable().optional(),
  title: text.optional(),
  blockedBy: z.array(identity).optional(),
});
export const organizeSchema = z.object({
  kind: z.literal("project-organize"),
  revision,
  changes: z.array(structureChangeSchema).min(1),
});
export const projectSchema = z.object({
  structureRevision: revision.default(0),
  structureUndo: z.array(structureUndoSchema).default([]),
  agents: z.array(projectAgentSchema).default([]),
  chat: z.array(chatMessageSchema).default([]),
  earlierChat: z.array(chatMessageSchema).optional(),
  chatReset: z.object({
    id: identity,
    agentId: projectAgentSchema.shape.id,
    count: z.number().int().nonnegative(),
    requestedAt: z.string(),
    status: z.enum(["pending", "failed", "started"]),
  }).optional(),
  tasks: z.array(projectTaskSchema).default([]),
  topics: z.array(projectTopicSchema).default([]),
  lesson: z.array(lessonMessageSchema).default([]),
  todos: z.array(todoSchema).default([]),
  asides: z.array(projectAsideSchema).default([]),
});
export const pomodoroSchema = z.object({ endsAt: z.string() });
export const pomodoroMinutes = 25;
export const boundaryTitle = "BOUNDARY";

export const humanProjectActionSchema = z.discriminatedUnion("kind", [
  z.object({ kind: z.literal("chat-clear"), id: identity, agentId: projectAgentSchema.shape.id }),
  z.object({ kind: z.literal("task-lock"), id: identity, locked: z.boolean() }),
  z.object({ kind: z.literal("project-undo"), revision }),
  z.object({
    kind: z.literal("task-add"),
    id: identity,
    title: text,
    parentId: identity.nullable().optional(),
  }),
  z.object({
    kind: z.literal("task-update"),
    id: identity,
    patch: z
      .object({
        title: text,
        parentId: identity.nullable(),
        beforeId: identity.nullable(),
        brief: brief.nullable(),
        doneWhen: text.nullable(),
        milestone: text.nullable(),
        blockedBy: z.array(identity),
        topicIds: z.array(identity),
        hours: z.number().finite().positive().nullable(),
        due: z.string().date().nullable(),
      })
      .partial()
      .strict(),
  }),
  z.object({
    kind: z.literal("chat-send"),
    id: identity,
    text,
    to: z.string().nullable(),
  }),
  z.object({ kind: z.literal("lesson-answer"), id: identity, topicId: identity, text }),
  z.object({ kind: z.literal("todo-done"), id: identity, done: z.boolean() }),
  z.object({ kind: z.literal("task-done"), id: identity }),
  z.object({ kind: z.literal("task-reopen"), id: identity }),
  z.object({ kind: z.literal("task-send-back"), id: identity, text }),
  z.object({ kind: z.literal("task-remove"), id: identity }),
  z.object({
    kind: z.literal("note-add"),
    passage: passageSchema.optional(),
    id: identity,
    targetId: identity,
    text,
  }),
  z.object({ kind: z.literal("aside-ask"), id: identity, recipient: z.string() }),
  z.object({ kind: z.literal("aside-reply"), id: identity, text }),
  z.object({ kind: z.literal("aside-resolve"), id: identity }),
]);
export const agentProjectActionSchema = z.discriminatedUnion("kind", [
  organizeSchema,
  z.object({ kind: z.literal("chat-reset-result"), requestId: identity, started: z.boolean() }),
  z.object({
    kind: z.literal("task-start"),
    taskId: identity,
    topicIds: z.array(identity),
    takeOver: z.boolean().default(false),
  }),
  z.object({
    kind: z.literal("task-steps"),
    taskId: identity,
    steps: taskStepsSchema,
  }),
  z.object({ kind: z.literal("task-finish"), taskId: identity, result, evidence }),
  z.object({
    kind: z.literal("task-check"),
    taskId: identity,
    passed: z.boolean(),
    note: result,
  }),
  z.object({
    kind: z.literal("chat-reply"),
    messageId: identity,
    text: z.string().trim().min(1).max(2000),
    question: z.string().trim().min(1).max(160).nullable(),
  }),
  z.object({
    kind: z.literal("agent-join"),
    name: projectAgentSchema.shape.name,
    role: projectAgentSchema.shape.role,
  }),
  z.object({ kind: z.literal("agent-leave") }),
  z.object({
    kind: z.literal("todo-set"),
    todoId: identity,
    text: z.string().trim().min(1).max(120),
    link: itemLink.optional(),
  }),
  z.object({ kind: z.literal("todo-remove"), todoId: identity }),
  z.object({ kind: z.literal("aside-close"), asideId: identity }),
  z.object({
    kind: z.literal("topic-set"),
    topicId: identity,
    title: z.string().trim().min(1).max(40),
    level: z.number().int().min(0).max(5).nullable(),
    reason: result.optional(),
  }),
  z.object({
    kind: z.literal("lesson-ask"),
    messageId: identity,
    topicId: identity,
    text: short,
  }),
  z.object({ kind: z.literal("topic-remove"), topicId: identity }),
  z.object({
    kind: z.literal("aside-add"),
    asideId: identity,
    targetId: identity,
    asideKind: projectAsideSchema.shape.kind.exclude(["note"]),
    text: short,
  }),
  z.object({
    kind: z.literal("aside-answer"),
    asideId: identity,
    messageId: identity,
    text: short,
  }),
]);
export type Project = z.infer<typeof projectSchema>;
export type ProjectTask = z.infer<typeof projectTaskSchema>;
export type TaskEvent = z.infer<typeof taskEventSchema>;
export type ChatComment = z.infer<typeof chatCommentSchema>;
export type ProjectAgent = z.infer<typeof projectAgentSchema>;
export type ProjectAside = z.infer<typeof projectAsideSchema>;
export type HumanProjectAction = z.infer<typeof humanProjectActionSchema>;
export type AgentProjectAction = z.infer<typeof agentProjectActionSchema>;

function replace<Item extends { id: string }>(
  items: Item[],
  id: string,
  change: (item: Item) => Item,
): Item[] {
  if (!items.some((item) => item.id === id))
    throw Error("This item is no longer in the workspace.");
  return items.map((item) => (item.id === id ? change(item) : item));
}

export function agentProject(
  project: Project,
  agentId?: string | null,
  includePassageNotes = false,
): Project {
  return {
    ...project,
    earlierChat: undefined,
    asides: project.asides.filter(({ passage, resolved, messages }) => {
      if (!passage) return true;
      if (passage.recipient && passage.recipient !== agentId) return false;
      if (includePassageNotes) return true;
      return !!passage.recipient && !resolved && !passage.archived && messages.at(-1)?.author === "human";
    }),
  };
}

export function passageEvent(project: Project, action: HumanProjectAction | AgentProjectAction) {
  if (action.kind !== "note-add" && action.kind !== "aside-ask" &&
      action.kind !== "aside-reply" && action.kind !== "aside-resolve") return {};
  const passage = project.asides.find(aside => aside.id === action.id)?.passage;
  if (!passage) return {};
  if (!passage.recipient || action.kind === "aside-resolve") return null;
  return { to: passage.recipient, change: action.kind === "aside-ask" ? "note-add" : action.kind };
}

export function awaitsHuman(aside: ProjectAside): boolean {
  return !aside.resolved && aside.messages.at(-1)?.author === "agent";
}

export function pendingChat(chat: Project["chat"]) {
  const pending = new Map<string | null, Project["chat"][number]>();
  for (const message of chat) {
    if (message.author === "human") pending.set(message.to, message);
    else {
      pending.delete(message.agentId);
      pending.delete(null);
    }
  }
  return pending;
}

export function acknowledgeChat(project: Project, agentId: string): Project {
  if (!project.agents.some(agent => agent.id === agentId)) return project;
  const message = pendingChat(project.chat).get(agentId);
  if (!message || message.pickedUpAt) return project;
  return {
    ...project,
    chat: project.chat.map(item => item === message ? { ...item, pickedUpAt: new Date().toISOString() } : item),
  };
}

export function awaitsAnswer(project: Project): boolean {
  const lastSent = project.chat.map(({ author }) => author).lastIndexOf("human");
  return project.chat.slice(lastSent + 1).some(({ question }) => question !== null);
}

function record(
  task: ProjectTask,
  kind: TaskEvent["kind"],
  agentId: string | null = null,
  text: string | null = null,
): TaskEvent[] {
  return [
    ...task.history,
    { id: crypto.randomUUID(), kind, agentId, text, createdAt: new Date().toISOString() },
  ];
}

export function isFinished(task: ProjectTask): boolean {
  return task.status === "review" || task.status === "done";
}

export function openBlockers(task: ProjectTask, tasks: ProjectTask[]): ProjectTask[] {
  return tasks.filter(
    (candidate) => task.blockedBy.includes(candidate.id) && !isFinished(candidate),
  );
}

function follow(
  tasks: ProjectTask[],
  id: string,
  next: (task: ProjectTask) => string[],
): ProjectTask[] {
  const found = new Set([id]);
  const pending = [id];
  while (pending.length) {
    const task = tasks.find((candidate) => candidate.id === pending.at(-1));
    pending.pop();
    for (const candidate of task ? next(task) : [])
      if (!found.has(candidate)) {
        found.add(candidate);
        pending.push(candidate);
      }
  }
  found.delete(id);
  return tasks.filter((task) => found.has(task.id));
}

export function dependents(tasks: ProjectTask[], id: string): ProjectTask[] {
  return follow(tasks, id, (task) =>
    tasks
      .filter((candidate) => candidate.blockedBy.includes(task.id))
      .map((candidate) => candidate.id),
  );
}

export function unreviewedSources(tasks: ProjectTask[], id: string): ProjectTask[] {
  return follow(tasks, id, (task) => task.blockedBy).filter(
    (task) => task.status === "review",
  );
}

function requireKnown(ids: string[], items: { id: string }[], name: string): void {
  if (ids.some((id) => !items.some((item) => item.id === id)))
    throw Error(`This ${name} is no longer in the workspace.`);
}

function requireRevision(project: Project, expected: number): void {
  if (expected !== project.structureRevision)
    throw Error("The project changed. Read the current revision and try again.");
}

function validateLinks(
  tasks: Map<string, ProjectTask>,
  links: (task: ProjectTask) => string[],
  cycleMessage: string,
): void {
  const incoming = new Map([...tasks.keys()].map((id) => [id, 0]));
  for (const task of tasks.values()) {
    for (const id of links(task)) {
      const count = incoming.get(id);
      if (count === undefined) throw Error("This task is no longer in the workspace.");
      incoming.set(id, count + 1);
    }
  }
  const pending = [...tasks.values()].filter(({ id }) => incoming.get(id) === 0);
  let visited = 0;
  while (pending.length) {
    const task = pending.pop()!;
    visited++;
    for (const id of links(task)) {
      const count = incoming.get(id)! - 1;
      incoming.set(id, count);
      if (!count) pending.push(tasks.get(id)!);
    }
  }
  if (visited !== tasks.size) throw Error(cycleMessage);
}

type StructureChange = z.infer<typeof structureChangeSchema>;

function organize(project: Project, changes: StructureChange[], actor: string): Project {
  const items = new Map(project.tasks.map((task) => [task.id, task]));
  if (items.size !== project.tasks.length) throw Error("Task IDs must be unique.");
  const changed = new Set<string>();
  const placed = new Set<string>();
  const before = new Map<string | null, string[]>();
  const created: { id: string; title: string }[] = [];
  for (const { id, parentId, beforeId, title, blockedBy } of changes) {
    if (changed.has(id)) throw Error("List each task only once.");
    changed.add(id);
    const task = items.get(id);
    if (!task) {
      if (!title) throw Error("A new task needs a title.");
      if (project.topics.some((topic) => topic.id === id))
        throw Error("This ID already names a topic.");
      const added = projectTaskSchema.parse({ id, title, parentId, blockedBy });
      items.set(id, added);
      created.push({ id, title: added.title });
    } else if (title !== undefined) {
      throw Error("Only the human can edit an existing task title.");
    } else {
      items.set(id, { ...task, parentId, blockedBy: blockedBy ?? task.blockedBy });
    }
    if (blockedBy && new Set(blockedBy).size !== blockedBy.length)
      throw Error("List each blocker only once.");
    if (beforeId === undefined && task?.parentId === parentId) continue;
    placed.add(id);
    const anchor = beforeId ?? null;
    const group = before.get(anchor) ?? [];
    group.push(id);
    before.set(anchor, group);
  }

  validateLinks(items, (task) => task.parentId ? [task.parentId] : [], "A task cannot contain itself.");
  validateLinks(items, (task) => task.blockedBy, "These tasks would block each other.");
  for (const { id, parentId, beforeId } of changes)
    if (beforeId && (beforeId === id || items.get(beforeId)?.parentId !== parentId))
      throw Error("Place the task before another sibling.");

  const pending = project.tasks.map(({ id }) => id).filter((id) => !placed.has(id));
  pending.push(...(before.get(null) ?? []));
  const tasks: ProjectTask[] = [];
  while (pending.length) {
    const id = pending.pop()!;
    tasks.push(items.get(id)!);
    pending.push(...(before.get(id) ?? []));
  }
  if (tasks.length !== items.size) throw Error("These sibling positions form a cycle.");
  tasks.reverse();
  if (tasks.every((task, index) => {
    const old = project.tasks[index];
    return old?.id === task.id && old.parentId === task.parentId &&
      old.blockedBy.length === task.blockedBy.length &&
      old.blockedBy.every((id, i) => id === task.blockedBy[i]);
  })) return project;

  const previous = project.tasks.flatMap(({ id, parentId, blockedBy }, index) =>
    changed.has(id) ? [{ id, index, parentId, blockedBy }] : [],
  );
  const verb = created.length === changes.length ? "added" : "organized";
  const subject = changes.length === 1
    ? items.get(changes[0].id)!.title
    : `${changes.length} items`;
  const description = `${actor} ${verb} ${subject}`.replace(/\s+/g, " ").trim();
  const summary = description.length <= 600 ? description
    : description.slice(0, 599).replace(/[\uD800-\uDBFF]$/, "").trimEnd() + "…";
  return {
    ...project,
    tasks,
    structureRevision: project.structureRevision + 1,
    structureUndo: [...project.structureUndo.slice(1 - structureUndoLimit), { summary, created, previous }],
  };
}

function hasWork(project: Project, task: ProjectTask, originalTitle: string): boolean {
  const link = `inknb://task/${task.id}`;
  return task.locked || task.title !== originalTitle || task.status !== "todo" || task.history.length > 0 ||
    task.steps.length > 0 || task.result !== null || task.check !== null ||
    task.agentId !== null || task.evidence !== null || task.sentBack !== null ||
    task.redoAfter !== null || task.doneBy !== null || task.topicsBy !== null ||
    task.brief !== null || task.doneWhen !== null || task.milestone !== null ||
    task.hours !== null || task.due !== null || task.topicIds !== null ||
    project.asides.some((aside) => aside.targetId === task.id) ||
    project.tasks.some((other) => other.redoAfter === task.id) ||
    project.todos.some((todo) => todo.link?.toLowerCase() === link.toLowerCase()) ||
    project.chat.some((message) => message.text.toLowerCase().includes(link.toLowerCase()));
}

function undoStructure(project: Project): Project {
  const entry = project.structureUndo.at(-1);
  if (!entry) throw Error("There is no change to undo.");
  const items = new Map(project.tasks.map((task) => [task.id, task]));
  const restored = new Set(entry.previous.map(({ id }) => id));
  const created = new Map(entry.created.map(({ id, title }) => [id, title]));
  const tasks = project.tasks.filter(({ id }) => !restored.has(id) && !created.has(id));
  for (const { id, index, parentId, blockedBy } of entry.previous) {
    const task = items.get(id);
    if (task) tasks.splice(index, 0, { ...task, parentId, blockedBy });
  }
  for (const [id, title] of created) {
    const task = items.get(id);
    if (task && hasWork(project, task, title))
      tasks.push({ ...task, parentId: null, blockedBy: [] });
  }
  return {
    ...project,
    tasks,
    structureRevision: project.structureRevision + 1,
    structureUndo: project.structureUndo.slice(0, -1),
  };
}

export function applyHumanAction(
  project: Project,
  action: HumanProjectAction,
): Project {
  if (action.kind === "chat-clear") {
    const agent = project.agents.find(item => item.id === action.agentId);
    if (agent?.role.toLowerCase() !== "coordinator") throw Error("Choose the coordinator first.");
    if (project.chatReset?.id === action.id) return project;
    return {
      ...project,
      chatReset: {
        id: action.id, agentId: action.agentId, count: project.chat.length,
        requestedAt: new Date().toISOString(), status: "pending",
      },
    };
  }
  if (action.kind === "chat-send") {
    if (!action.text.trim()) throw Error("Write a message.");
    if (action.to && !project.agents.some(({ id }) => id === action.to))
      throw Error("This agent has left the workspace. Choose another one.");
    return {
      ...project,
      chat: [
        ...project.chat,
        {
          id: action.id,
          author: "human",
          agentId: null,
          text: action.text,
          comments: [],
          question: null,
          to: action.to,
          createdAt: new Date().toISOString(),
        },
      ],
    };
  }
  if (action.kind === "task-lock")
    return {
      ...project,
      tasks: replace(project.tasks, action.id, task => ({ ...task, locked: action.locked })),
      structureRevision: project.structureRevision + 1,
    };
  if (action.kind === "project-undo") {
    requireRevision(project, action.revision);
    return undoStructure(project);
  }
  if (action.kind === "task-add") {
    const { id, title, parentId = null } = action;
    if (project.tasks.some((task) => task.id === id)) throw Error("This task already exists.");
    return organize(project, [{ id, title, parentId }], "You");
  }
  if (action.kind === "task-update") {
    const { parentId, beforeId, blockedBy, ...fields } = action.patch;
    const { topicIds } = fields;
    if (topicIds) requireKnown(topicIds, project.topics, "topic");
    const task = project.tasks.find(({ id }) => id === action.id);
    if (!task) throw Error("This task is no longer in the workspace.");
    const moved = parentId !== undefined || beforeId !== undefined || blockedBy !== undefined
      ? organize(project, [{
          id: action.id,
          parentId: parentId === undefined ? task.parentId : parentId,
          beforeId,
          blockedBy,
        }], "You")
      : project;
    if (!Object.keys(fields).length) return moved;
    return {
      ...moved,
      structureRevision: project.structureRevision + 1,
      tasks: replace(moved.tasks, action.id, (task) => ({
        ...task,
        ...fields,
        ...(topicIds ? { topicsBy: "human" as const } : {}),
        ...(topicIds?.length && task.doneBy === "agent"
          ? { status: "review" as const, doneBy: null }
          : {}),
      })),
    };
  }
  if (action.kind === "task-done")
    return {
      ...project,
      tasks: replace(project.tasks, action.id, (task) => ({
        ...task,
        status: "done",
        doneBy: "human",
        sentBack: null,
        redoAfter: null,
        history: record(task, "done"),
      })),
    };
  if (action.kind === "task-reopen")
    return {
      ...project,
      tasks: replace(project.tasks, action.id, (task) => ({
        ...task,
        status: task.result ? "review" : "todo",
        doneBy: null,
        history: record(task, "reopened"),
      })),
    };
  if (action.kind === "task-send-back") {
    const affected = new Set(
      dependents(project.tasks, action.id)
        .filter((task) => task.status !== "todo")
        .map((task) => task.id),
    );
    return {
      ...project,
      tasks: replace(project.tasks, action.id, (task) => ({
        ...task,
        status: "todo" as const,
        doneBy: null,
        agentId: null,
        sentBack: action.text,
        history: record(task, "sent-back", null, action.text),
      })).map((task) =>
        affected.has(task.id)
          ? {
              ...task,
              status: "todo" as const,
              doneBy: null,
              agentId: null,
              redoAfter: action.id,
              history: record(task, "redo"),
            }
          : task,
      ),
    };
  }
  if (action.kind === "lesson-answer") {
    requireKnown([action.topicId], project.topics, "topic");
    return {
      ...project,
      lesson: [
        ...project.lesson,
        {
          id: action.id,
          author: "human",
          agentId: null,
          topicId: action.topicId,
          text: action.text,
          createdAt: new Date().toISOString(),
        },
      ],
    };
  }
  if (action.kind === "todo-done")
    return {
      ...project,
      todos: replace(project.todos, action.id, (todo) => ({ ...todo, done: action.done })),
    };
  if (action.kind === "note-add") {
    if (project.asides.some(aside => aside.id === action.id)) throw Error("This note already exists.");
    if (action.passage) {
      const source = [...project.chat, ...(project.earlierChat ?? [])].find(item => item.id === action.targetId);
      if (source?.author !== "agent") throw Error("This message is no longer available.");
    } else requireKnown([action.targetId], [...project.tasks, ...project.topics], "item");
    return {
      ...project,
      asides: [
        ...project.asides,
        {
          id: action.id,
          targetId: action.targetId,
          kind: "note",
          ...(action.passage && { passage: { ...action.passage, recipient: null } }),
          resolved: false,
          messages: [
            {
              id: action.id,
              author: "human",
              agentId: null,
              text: action.text,
              createdAt: new Date().toISOString(),
            },
          ],
        },
      ],
    };
  }
  if (action.kind === "aside-ask" || action.kind === "aside-reply") {
    const aside = project.asides.find(item => item.id === action.id);
    if (action.kind === "aside-ask") {
      const source = [...project.chat, ...(project.earlierChat ?? [])].find(item => item.id === aside?.targetId);
      if (!aside?.passage || aside.resolved || aside.passage.recipient || !source?.agentId ||
          source.agentId !== action.recipient || !project.agents.some(agent => agent.id === action.recipient))
        throw Error("This note cannot be sent to that author.");
      const passage = { ...aside.passage, recipient: action.recipient };
      return { ...project, asides: replace(project.asides, aside.id, item => ({ ...item, passage })) };
    }
    if (aside?.passage && (aside.resolved || !project.agents.some(agent => agent.id === aside.passage?.recipient)))
      throw Error("This conversation is unavailable.");
  }
  if (action.kind === "task-remove") {
    const removed = project.tasks.find(({ id }) => id === action.id);
    if (!removed) return project;
    const children = project.tasks.filter((task) => task.parentId === removed.id);
    return {
      ...project,
      structureRevision: project.structureRevision + 1,
      structureUndo: [],
      tasks: project.tasks
        .filter((task) => task.parentId !== removed.id)
        .flatMap((task) => task.id === removed.id ? children : [task])
        .map((task) => ({
          ...task,
          parentId: task.parentId === removed.id ? removed.parentId : task.parentId,
          blockedBy: task.blockedBy.filter((id) => id !== removed.id),
          redoAfter: task.redoAfter === removed.id ? null : task.redoAfter,
        })),
      asides: project.asides.filter((aside) => aside.targetId !== removed.id),
    };
  }
  return {
    ...project,
    asides: replace(project.asides, action.id, (aside) =>
      action.kind === "aside-resolve"
        ? { ...aside, resolved: true }
        : {
            ...aside,
            ...(aside.passage && { passage: { ...aside.passage, archived: false } }),
            messages: [
              ...aside.messages,
              {
                id: crypto.randomUUID(),
                author: "human",
                agentId: null,
                text: action.text,
                createdAt: new Date().toISOString(),
              },
            ],
          },
    ),
  };
}

function requireLinked(source: string, project: Project): void {
  for (const [link, kind, id] of source.matchAll(/inknb:\/\/(task|topic)\/([\da-f-]{36})/gi)) {
    const items = kind.toLowerCase() === "task" ? project.tasks : project.topics;
    if (!items.some((item) => item.id === id)) throw Error(`${link} names no ${kind} in this workspace.`);
  }
}

export function applyAgentAction(
  project: Project,
  action: AgentProjectAction,
  agentId: string | null,
): Project {
  if (action.kind === "chat-reset-result") {
    const request = project.chatReset;
    if (!request || request.id !== action.requestId || request.agentId !== agentId)
      throw Error("This session request does not match the coordinator.");
    if (request.status !== "pending") return project;
    if (!action.started) return { ...project, chatReset: { ...request, status: "failed" } };
    return {
      ...project,
      chatReset: { ...request, status: "started" },
      asides: project.asides.map(aside => aside.passage?.recipient
        ? { ...aside, passage: { ...aside.passage, archived: true } } : aside),
      earlierChat: [...(project.earlierChat ?? []), ...project.chat.slice(0, request.count)],
      chat: project.chat.slice(request.count),
    };
  }
  if (action.kind === "agent-join") {
    const agent = projectAgentSchema.parse({ id: agentId, name: action.name, role: action.role });
    return {
      ...project,
      agents: project.agents.some(({ id }) => id === agent.id)
        ? replace(project.agents, agent.id, () => agent)
        : [...project.agents, agent],
    };
  }
  if (action.kind === "agent-leave")
    return { ...project, agents: project.agents.filter(({ id }) => id !== agentId) };
  if (action.kind === "project-organize") {
    const agent = project.agents.find(({ id }) => id === agentId);
    if (!agent) throw Error("Join the workspace with project_agent_join before organizing tasks.");
    requireRevision(project, action.revision);
    const next = organize(project, organizeSchema.parse(action).changes, agent.name);
    const locked = project.tasks.filter(task => task.locked);
    if (!locked.length) return next;
    const byId = new Map(next.tasks.map(task => [task.id, task]));
    const children = (tasks: ProjectTask[], id: string) =>
      tasks.filter(task => task.parentId === id).map(task => task.id);
    const sameIds = (left: string[], right: string[]) =>
      left.length === right.length && left.every((id, index) => id === right[index]);
    for (const task of locked) {
      const updated = byId.get(task.id)!;
      if (updated.parentId !== task.parentId ||
          action.changes.some(change => change.id === task.id && change.beforeId !== undefined) ||
          !sameIds(task.blockedBy, updated.blockedBy) ||
          !sameIds(children(project.tasks, task.id), children(next.tasks, task.id)))
        throw Error(`“${task.title}” is locked. Leave its placement, blockers and sub-items unchanged.`);
    }
    return next;
  }
  if (["chat-reply", "todo-set", "todo-remove", "lesson-ask"].includes(action.kind)) {
    if (!agentId || !project.agents.some(({ id }) => id === agentId))
      throw Error("Join the workspace with project_agent_join before writing here.");
  }
  if (action.kind === "lesson-ask") {
    requireKnown([action.topicId], project.topics, "topic");
    if (project.lesson.some(({ id }) => id === action.messageId)) return project;
    const unanswered = project.lesson.at(-1)?.author === "agent";
    return {
      ...project,
      lesson: [
        ...(unanswered ? project.lesson.slice(0, -1) : project.lesson),
        {
          id: action.messageId,
          author: "agent",
          agentId,
          topicId: action.topicId,
          text: action.text,
          createdAt: new Date().toISOString(),
        },
      ],
    };
  }
  if (action.kind === "todo-remove")
    return { ...project, todos: project.todos.filter(({ id }) => id !== action.todoId) };
  if (action.kind === "todo-set") {
    requireLinked(action.link ?? "", project);
    const current = project.todos.find(({ id }) => id === action.todoId);
    if (action.link === "inknb://boundary") throw Error("Discuss review preferences in Chat.");
    if (!current && project.todos.filter(({ done, link }) => !done && link !== "inknb://boundary").length >= openTodos)
      throw Error(`The human already has ${openTodos} open to-dos. Remove or merge one first.`);
    const todo = {
      id: action.todoId,
      text: action.text,
      link: action.link ?? null,
      agentId: agentId!,
      done: current?.done ?? false,
    };
    return {
      ...project,
      todos: current ? replace(project.todos, todo.id, () => todo) : [...project.todos, todo],
    };
  }
  if (action.kind === "chat-reply") {
    if (project.earlierChat?.some(message => message.id === action.messageId)) return project;
    if (project.chat.some((message) => message.id === action.messageId && message.author === "human"))
      throw Error("messageId already names the human's message.");
    if (/inknb:\/\/boundary/i.test(action.text + (action.question ?? "")))
      throw Error("Keep review preferences internal. Organize the project without requiring setup.");
    const visible = action.text.replace(/\]\([^)\s]*\)/g, "]");
    if (visible.length > 400) throw Error("Keep text to at most 400 characters, not counting link addresses.");
    if (visible.split("\n").some((line) => line.length > 200))
      throw Error("Split text into paragraphs or list items of at most 200 characters.");
    requireLinked(action.text, project);
    const lastSent = project.chat.map(({ author }) => author).lastIndexOf("human");
    const protectedCount = project.chatReset?.status === "pending" ? project.chatReset.count : 0;
    const answered = project.chat.filter(
      (message, index) =>
        index < protectedCount || index <= lastSent ||
        project.asides.some(aside => aside.passage && aside.targetId === message.id) ||
        (message.agentId !== agentId && project.agents.some(({ id }) => id === message.agentId)),
    );
    if (answered.some((message) => message.id === action.messageId)) return project;
    return {
      ...project,
      chat: [
        ...answered,
        {
          id: action.messageId,
          author: "agent",
          agentId: agentId!,
          text: action.text,
          comments: [],
          question: action.question,
          to: null,
          createdAt: new Date().toISOString(),
        },
      ],
    };
  }
  if (action.kind === "task-check") {
    if (!agentId) throw Error("Connect with agent_connect before checking a task.");
    return {
      ...project,
      tasks: replace(project.tasks, action.taskId, (task) => {
        if (task.status !== "checking") throw Error("This task has no result to check.");
        if (task.agentId === agentId)
          throw Error("Another agent must check this result.");
        const check = { agentId, passed: action.passed, note: action.note };
        if (!action.passed)
          return {
            ...task,
            status: "in-progress",
            check,
            history: record(task, "returned", agentId, action.note),
          };
        const reviewed = Boolean(task.topicIds?.length);
        return {
          ...task,
          status: reviewed ? "review" : "done",
          doneBy: reviewed ? null : "agent",
          check,
          sentBack: null,
          redoAfter: null,
          history: record(task, reviewed ? "finished" : "closed", task.agentId),
        };
      }),
    };
  }
  if (action.kind === "aside-close")
    return {
      ...project,
      asides: replace(project.asides, action.asideId, (aside) => {
        if (!agentId || aside.messages[0].agentId !== agentId)
          throw Error("Only the agent that opened this aside can close it.");
        return { ...aside, resolved: true };
      }),
    };
  if (
    action.kind === "task-start" ||
    action.kind === "task-steps" ||
    action.kind === "task-finish"
  ) {
    if (!agentId) throw Error("Connect with agent_connect before working on a task.");
    if (action.kind === "task-start")
      requireKnown(action.topicIds, project.topics, "topic");
    return {
      ...project,
      tasks: replace(project.tasks, action.taskId, (task) => {
        if (action.kind === "task-start") {
          if (isFinished(task)) throw Error("This task is already finished.");
          if (task.status === "checking") throw Error("This result is waiting for a check.");
          if (task.status === "in-progress" && task.agentId !== agentId && !action.takeOver)
            throw Error("Another agent is working on this task.");
          const blockers = openBlockers(task, project.tasks);
          if (blockers.length)
            throw Error(`Unfinished tasks block this one: ${blockers.map((blocker) => blocker.id).join(", ")}.`);
          return {
            ...task,
            status: "in-progress",
            agentId,
            history:
              task.status === "in-progress" && task.agentId === agentId
                ? task.history
                : record(task, "started", agentId),
            ...(task.topicsBy === "human"
              ? {}
              : { topicIds: action.topicIds, topicsBy: "agent" as const }),
          };
        }
        if (
          action.kind === "task-finish" &&
          (isFinished(task) || task.status === "checking") &&
          task.agentId === agentId &&
          task.result === action.result
        )
          return task;
        if (task.status !== "in-progress" || task.agentId !== agentId)
          throw Error("Start this task before working on it.");
        if (action.kind === "task-steps") return { ...task, steps: action.steps };
        return {
          ...task,
          status: "checking",
          result: action.result,
          evidence: action.evidence,
          check: null,
        };
      }),
    };
  }
  if (action.kind === "topic-remove") {
    if (project.tasks.some(({ topicIds }) => topicIds?.includes(action.topicId)))
      throw Error("A task depends on this topic for its review. Reword the topic instead.");
    const asides = project.asides.filter(({ targetId }) => targetId === action.topicId);
    if (asides.some(({ messages }) => messages.some(({ author }) => author === "human")))
      throw Error("The human has written on this topic. Reword it instead.");
    return {
      ...project,
      topics: project.topics.filter(({ id }) => id !== action.topicId),
      asides: project.asides.filter((aside) => !asides.includes(aside)),
    };
  }
  if (action.kind === "topic-set") {
    if (project.tasks.some(({ id }) => id === action.topicId))
      throw Error("This ID already names a task.");
    const current = project.topics.find(({ id }) => id === action.topicId);
    const kept = action.level === (current?.level ?? null) ? (current?.reason ?? null) : null;
    const reason = action.reason ?? kept;
    if (action.level !== null && !reason)
      throw Error("Give the reason for this level: what the human showed and what is missing.");
    const topic = {
      id: action.topicId,
      title: action.title,
      level: action.level,
      reason: action.level === null ? null : reason,
    };
    return {
      ...project,
      topics: current
        ? replace(project.topics, topic.id, () => topic)
        : [...project.topics, topic],
    };
  }
  const message = (id: string) => ({
    id,
    author: "agent" as const,
    agentId,
    text: action.text,
    createdAt: new Date().toISOString(),
  });
  if (action.kind === "aside-add") {
    if (project.asides.some((aside) => aside.id === action.asideId))
      return project;
    if (
      ![...project.tasks, ...project.topics].some(
        (item) => item.id === action.targetId,
      )
    )
      throw Error("targetId must name a task or topic in this workspace.");
    if (
      action.asideKind === "question" &&
      project.topics.some(({ id }) => id === action.targetId)
    )
      throw Error("Ask about a topic in the lesson, with project_lesson_ask.");
    if (
      project.asides.some(
        (aside) =>
          aside.targetId === action.targetId && aside.kind !== "note" && !aside.resolved,
      )
    )
      throw Error("This item already has an open aside. Continue there or close it first.");
    return {
      ...project,
      asides: [
        ...project.asides,
        {
          id: action.asideId,
          targetId: action.targetId,
          kind: action.asideKind,
          resolved: false,
          messages: [message(action.asideId)],
        },
      ],
    };
  }
  return {
    ...project,
    asides: replace(project.asides, action.asideId, (aside) => {
      if (aside.passage && (!agentId || aside.passage.recipient !== agentId || aside.resolved || aside.passage.archived))
        throw Error("This aside is unavailable.");
      return aside.messages.some((entry) => entry.id === action.messageId)
        ? aside
        : { ...aside, messages: [...aside.messages, message(action.messageId)] };
    }),
  };
}
