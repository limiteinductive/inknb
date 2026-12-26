import { z } from "zod";

const text = z.string().trim().min(1).max(4000);
const identity = z.string().uuid();

export const projectTaskSchema = z.object({
  id: identity,
  title: text,
  done: z.boolean().default(false),
  hours: z.number().finite().positive().nullable().default(null),
  due: z.string().date().nullable().default(null),
});
export const projectTopicSchema = z.object({
  id: identity,
  title: text,
  level: z.number().int().min(0).max(5).nullable().default(null),
});
export const projectAsideSchema = z.object({
  id: identity,
  targetId: identity,
  kind: z.enum(["problem", "question", "source"]),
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
export const projectSchema = z.object({
  tasks: z.array(projectTaskSchema).default([]),
  topics: z.array(projectTopicSchema).default([]),
  asides: z.array(projectAsideSchema).default([]),
});
export const pomodoroSchema = z.object({ endsAt: z.string() });
export const pomodoroMinutes = 25;

export const humanProjectActionSchema = z.discriminatedUnion("kind", [
  z.object({ kind: z.literal("task-add"), title: text }),
  z.object({
    kind: z.literal("task-update"),
    id: identity,
    patch: projectTaskSchema
      .omit({ id: true })
      .extend({
        done: z.boolean(),
        hours: z.number().finite().positive().nullable(),
        due: z.string().date().nullable(),
      })
      .partial(),
  }),
  z.object({ kind: z.literal("task-remove"), id: identity }),
  z.object({ kind: z.literal("aside-reply"), id: identity, text }),
  z.object({ kind: z.literal("aside-resolve"), id: identity }),
]);
export const agentProjectActionSchema = z.discriminatedUnion("kind", [
  z.object({
    kind: z.literal("topic-set"),
    topicId: identity,
    title: text,
    level: z.number().int().min(0).max(5).nullable(),
  }),
  z.object({
    kind: z.literal("aside-add"),
    asideId: identity,
    targetId: identity,
    asideKind: projectAsideSchema.shape.kind,
    text,
  }),
  z.object({
    kind: z.literal("aside-answer"),
    asideId: identity,
    messageId: identity,
    text,
  }),
]);
export type Project = z.infer<typeof projectSchema>;
export type ProjectTask = z.infer<typeof projectTaskSchema>;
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

export function applyHumanAction(
  project: Project,
  action: HumanProjectAction,
): Project {
  if (action.kind === "task-add")
    return {
      ...project,
      tasks: [
        ...project.tasks,
        projectTaskSchema.parse({
          id: crypto.randomUUID(),
          title: action.title,
        }),
      ],
    };
  if (action.kind === "task-update")
    return {
      ...project,
      tasks: replace(project.tasks, action.id, (task) => ({
        ...task,
        ...action.patch,
      })),
    };
  if (action.kind === "task-remove")
    return {
      ...project,
      tasks: project.tasks.filter((task) => task.id !== action.id),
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

export function applyAgentAction(
  project: Project,
  action: AgentProjectAction,
  agentId: string | null,
): Project {
  if (action.kind === "topic-set") {
    const topic = {
      id: action.topicId,
      title: action.title,
      level: action.level,
    };
    return {
      ...project,
      topics: project.topics.some((candidate) => candidate.id === topic.id)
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
