import { useSyncExternalStore, useState } from "react";
import type { KeyboardEvent } from "react";
import { Button, Checkbox } from "react-aria-components";
import { BookOpenCheck, Check, ListChecks, Plus } from "lucide-react";
import { formatDay, isPastDay } from "./dates";
import IconButton from "./IconButton";
import type {
  HumanProjectAction,
  Project,
  ProjectAside,
  ProjectTask,
} from "./project";
import { workspace } from "./window-workspace";

function act(action: HumanProjectAction): Promise<void> {
  return workspace
    .request({ kind: "project", action })
    .then(() => undefined)
    .catch((error) => workspace.fail(error));
}

function finishOnEnter(
  event: KeyboardEvent<HTMLInputElement | HTMLTextAreaElement>,
): void {
  if (event.nativeEvent.isComposing) return;
  if (event.key === "Escape")
    event.currentTarget.value = event.currentTarget.defaultValue;
  if (event.key === "Enter" || event.key === "Escape") {
    event.preventDefault();
    event.currentTarget.blur();
  }
}

function TaskRow({ task }: { task: ProjectTask }) {
  const overdue = !task.done && task.due !== null && isPastDay(task.due);
  return (
    <>
      <Checkbox
        className="project-check"
        aria-label={`Done: ${task.title}`}
        isSelected={task.done}
        data-inknb-control={`project.done:${task.id}`}
        onChange={(done) =>
          void act({ kind: "task-update", id: task.id, patch: { done } })
        }
      >
        <Check size={12} strokeWidth={2.4} aria-hidden="true" />
      </Checkbox>
      <span className="project-title" data-value={task.title} data-done={task.done || undefined}>
        <textarea
          key={`title:${task.title}`}
          className="project-field"
          aria-label="Task"
          rows={1}
          defaultValue={task.title}
          onInput={(event) => {
            event.currentTarget.parentElement!.dataset.value =
              event.currentTarget.value;
          }}
          onKeyDown={(event) => {
            finishOnEnter(event);
            event.currentTarget.parentElement!.dataset.value =
              event.currentTarget.value;
          }}
          onBlur={(event) => {
            const title = event.currentTarget.value.trim().replace(/\s*\n\s*/g, " ");
            if (title === task.title) return;
            void act(
              title
                ? { kind: "task-update", id: task.id, patch: { title } }
                : { kind: "task-remove", id: task.id },
            );
          }}
        />
      </span>
      <input
        key={`hours:${task.hours}`}
        className="project-field project-filled project-hours"
        aria-label={`My hours: ${task.title}`}
        inputMode="decimal"
        defaultValue={task.hours ?? ""}
        onKeyDown={finishOnEnter}
        onBlur={(event) => {
          const value = event.currentTarget.value.trim().replace(",", ".");
          const hours = value ? Number(value) : null;
          if (hours !== null && !(hours > 0 && Number.isFinite(hours))) {
            event.currentTarget.value = event.currentTarget.defaultValue;
            return;
          }
          if (hours !== task.hours)
            void act({ kind: "task-update", id: task.id, patch: { hours } });
        }}
      />
      <span
        className="project-due project-filled"
        data-overdue={overdue || undefined}
      >
        <span aria-hidden="true">{task.due ? formatDay(task.due) : ""}</span>
        <input
          key={`due:${task.due}`}
          className="project-field"
          aria-label={`Due${overdue ? ", overdue" : ""}: ${task.title}`}
          type="date"
          defaultValue={task.due ?? ""}
          onKeyDown={finishOnEnter}
          onBlur={(event) => {
            const due = event.currentTarget.value || null;
            if (due !== task.due)
              void act({ kind: "task-update", id: task.id, patch: { due } });
          }}
        />
      </span>
    </>
  );
}

function Aside({ aside }: { aside: ProjectAside }) {
  const [reply, setReply] = useState("");
  return (
    <aside className="project-aside" aria-label={aside.kind}>
      <header>
        <strong>{aside.kind}</strong>
        <IconButton
          icon={Check}
          label="Resolve"
          appearance="glyph"
          agentControl={`project.resolve:${aside.id}`}
          onPress={() => void act({ kind: "aside-resolve", id: aside.id })}
        />
      </header>
      {aside.messages.map((message) => (
        <p key={message.id} data-author={message.author}>
          {message.text}
        </p>
      ))}
      <input
        className="project-field project-filled"
        aria-label="Reply"
        placeholder="Reply"
        value={reply}
        onChange={(event) => setReply(event.currentTarget.value)}
        onKeyDown={(event) => {
          if (event.key !== "Enter" || event.nativeEvent.isComposing) return;
          const text = reply.trim();
          if (!text) return;
          void workspace
            .request({
              kind: "project",
              action: { kind: "aside-reply", id: aside.id, text },
            })
            .then(() => setReply(""))
            .catch((error) => workspace.fail(error));
        }}
      />
    </aside>
  );
}

const levels = [
  "Unaware",
  "Heard of it",
  "Can follow",
  "With help",
  "Independently",
  "Edge cases",
];

function OpenAsides({ asides, target }: { asides: ProjectAside[]; target: string }) {
  return asides
    .filter((aside) => aside.targetId === target && !aside.resolved)
    .map((aside) => <Aside key={aside.id} aside={aside} />);
}

function Tasks({ project: { tasks, asides } }: { project: Project }) {
  return (
    <ul aria-label="Tasks">
      {tasks.length > 0 && (
        <li className="project-columns project-row" aria-hidden="true">
          <span />
          <span>My hours</span>
          <span>Due</span>
        </li>
      )}
      {tasks.map((task) => (
        <li key={task.id}>
          <div className="project-row">
            <TaskRow task={task} />
          </div>
          <OpenAsides asides={asides} target={task.id} />
        </li>
      ))}
      <li>
        <label className="project-new project-filled">
          <Plus size={16} strokeWidth={1.6} aria-hidden="true" />
          <input
            className="project-field"
            aria-label="Add a task"
            placeholder="Add a task"
            onKeyDown={(event) => {
              if (event.key !== "Enter" || event.nativeEvent.isComposing)
                return;
              const input = event.currentTarget;
              const title = input.value.trim();
              if (!title) return;
              void workspace
                .request({
                  kind: "project",
                  action: { kind: "task-add", title },
                })
                .then(() => {
                  input.value = "";
                })
                .catch((error) => workspace.fail(error));
            }}
          />
        </label>
        {!tasks.length && (
          <p className="project-hint">Your agents can read the tasks you write here.</p>
        )}
      </li>
    </ul>
  );
}

function Understanding({ project: { topics, asides } }: { project: Project }) {
  const checked = topics.some((topic) => topic.level !== null);
  return (
    <>
      {!checked && (
        <p className="project-hint">
          {topics.length
            ? "None of these has been checked yet."
            : "Your agents add topics here and record how well you understand each one."}
        </p>
      )}
      <ul aria-label="Topics">
        {topics.map((topic) => (
          <li key={topic.id}>
            <div className="project-row">
              <span className="project-topic">{topic.title}</span>
              {topic.level !== null && (
                <span className="project-level" aria-hidden="true">
                  {[1, 2, 3, 4, 5].map((step) => (
                    <i
                      key={step}
                      data-reached={step <= topic.level! || undefined}
                    />
                  ))}
                </span>
              )}
              {checked && (
                <span className="project-value">
                  {topic.level === null ? "Not checked" : levels[topic.level]}
                </span>
              )}
            </div>
            <OpenAsides asides={asides} target={topic.id} />
          </li>
        ))}
      </ul>
    </>
  );
}

function useProject() {
  const state = useSyncExternalStore(
    workspace.subscribe,
    workspace.getSnapshot,
  );
  const project = state.spaceRegistry?.spaces.find(
    (space) => space.id === state.spaceId,
  )?.project;
  return { project, page: state.projectPage, open: state.activeId === null };
}

export default function ProjectPage() {
  const { project, page } = useProject();
  if (!project) return null;
  const Content = page === "tasks" ? Tasks : Understanding;
  return (
    <main
      className="project-page"
      aria-labelledby="project-heading"
      data-inknb-control="project.page"
      data-inknb-scroll="true"
    >
      <div className="project-content">
        <h1 id="project-heading">
          {page === "tasks" ? "Tasks" : "Understanding"}
        </h1>
        <Content project={project} />
      </div>
    </main>
  );
}

export function ProjectLinks({ onNavigate }: { onNavigate?: () => void }) {
  const { project, page: current, open } = useProject();
  return (
    <nav aria-label="Project">
      {([
        { page: "tasks", label: "Tasks", icon: ListChecks },
        { page: "understanding", label: "Understanding", icon: BookOpenCheck },
      ] as const).map(({ page, label, icon: Icon }) => {
        const selected = open && current === page;
        const targets = new Set(
          project?.[page === "tasks" ? "tasks" : "topics"].map(({ id }) => id),
        );
        const waiting =
          project?.asides.filter(
            (aside) => !aside.resolved && targets.has(aside.targetId),
          ).length ?? 0;
        return (
          <Button
            key={page}
            className="project-link"
            aria-label={waiting ? `${label}, ${waiting} open` : label}
            aria-current={selected ? "page" : undefined}
            data-inknb-control={`project.${page}`}
            onPress={() => {
              workspace.showProject(page);
              onNavigate?.();
            }}
          >
            <Icon size={15} strokeWidth={1.5} aria-hidden="true" />
            <span>{label}</span>
            {waiting > 0 && (
              <span className="count-badge" aria-hidden="true">
                {waiting}
              </span>
            )}
          </Button>
        );
      })}
    </nav>
  );
}
