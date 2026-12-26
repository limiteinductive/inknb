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
export const projectAsideSchema = z.object({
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
export const projectSchema = z.object({
  agents: z.array(projectAgentSchema).default([]),
  chat: z.array(chatMessageSchema).default([]),
  tasks: z.array(projectTaskSchema).default([]),
  topics: z.array(projectTopicSchema).default([]),
  lesson: z.array(lessonMessageSchema).default([]),
  todos: z.array(todoSchema).default([]),
  asides: z.array(projectAsideSchema).default([]),
});
export const pomodoroSchema = z.object({ endsAt: z.string() });
export const pomodoroMinutes = 25;
export const boundaryTitle = "BOUNDARY";
export const boundaryText = "# Boundary\n\n## I review\n\n## Agents handle\n";

export const humanProjectActionSchema = z.discriminatedUnion("kind", [
  z.object({ kind: z.literal("task-add"), id: identity, title: text }),
  z.object({
    kind: z.literal("task-update"),
    id: identity,
    patch: z
      .object({
        title: text,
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
    text: z.string().trim().max(4000),
    comments: z.array(chatCommentSchema).max(50).default([]),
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
    id: identity,
    targetId: identity,
    text,
  }),
  z.object({ kind: z.literal("aside-reply"), id: identity, text }),
  z.object({ kind: z.literal("aside-resolve"), id: identity }),
]);
export const agentProjectActionSchema = z.discriminatedUnion("kind", [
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

export function awaitsHuman(aside: ProjectAside): boolean {
  return !aside.resolved && aside.messages.at(-1)?.author === "agent";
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

export function applyHumanAction(
  project: Project,
  action: HumanProjectAction,
): Project {
  if (action.kind === "chat-send") {
    if (!action.text && !action.comments.length) throw Error("Write a message or a comment.");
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
          comments: action.comments,
          question: null,
          to: action.to,
          createdAt: new Date().toISOString(),
        },
      ],
    };
  }
  if (action.kind === "task-add")
    return {
      ...project,
      tasks: [
        ...project.tasks,
        projectTaskSchema.parse({
          id: action.id,
          title: action.title,
        }),
      ],
    };
  if (action.kind === "task-update") {
    const { blockedBy, topicIds } = action.patch;
    if (topicIds) requireKnown(topicIds, project.topics, "topic");
    if (blockedBy) {
      requireKnown(blockedBy, project.tasks, "task");
      const later = dependents(project.tasks, action.id);
      if (
        blockedBy.includes(action.id) ||
        later.some((task) => blockedBy.includes(task.id))
      )
        throw Error("These tasks would block each other.");
    }
    return {
      ...project,
      tasks: replace(project.tasks, action.id, (task) => ({
        ...task,
        ...action.patch,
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
    requireKnown([action.targetId], [...project.tasks, ...project.topics], "item");
    return {
      ...project,
      asides: [
        ...project.asides,
        {
          id: action.id,
          targetId: action.targetId,
          kind: "note",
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
  if (action.kind === "task-remove")
    return {
      ...project,
      tasks: project.tasks
        .filter((task) => task.id !== action.id)
        .map((task) => ({
          ...task,
          blockedBy: task.blockedBy.filter((id) => id !== action.id),
          redoAfter: task.redoAfter === action.id ? null : task.redoAfter,
        })),
      asides: project.asides.filter((aside) => aside.targetId !== action.id),
    };
  return {
    ...project,
    asides: replace(project.asides, action.id, (aside) =>
      action.kind === "aside-resolve"
        ? { ...aside, resolved: true }
        : {
            ...aside,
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
    if (!current && project.todos.filter(({ done }) => !done).length >= openTodos)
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
    if (project.chat.some((message) => message.id === action.messageId && message.author === "human"))
      throw Error("messageId already names the human's message.");
    const visible = action.text.replace(/\]\([^)\s]*\)/g, "]");
    if (visible.length > 400) throw Error("Keep text to at most 400 characters, not counting link addresses.");
    if (visible.split("\n").some((line) => line.length > 200))
      throw Error("Split text into paragraphs or list items of at most 200 characters.");
    requireLinked(action.text, project);
    const lastSent = project.chat.map(({ author }) => author).lastIndexOf("human");
    const answered = project.chat.filter(
      (message, index) =>
        index <= lastSent ||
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
    asides: replace(project.asides, action.asideId, (aside) =>
      aside.messages.some((entry) => entry.id === action.messageId)
        ? aside
        : { ...aside, messages: [...aside.messages, message(action.messageId)] },
    ),
  };
}
