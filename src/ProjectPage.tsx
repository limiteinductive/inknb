import { useState, useSyncExternalStore } from "react";
import type { KeyboardEvent, ReactNode } from "react";
import {
  Button,
  Menu,
  MenuItem,
  MenuTrigger,
  Popover,
} from "react-aria-components";
import {
  ArrowLeft,
  BookOpenCheck,
  Check,
  ChevronDown,
  ChevronRight,
  Circle,
  CircleCheck,
  CircleDot,
  CircleDotDashed,
  ListChecks,
  Plus,
  Split,
} from "lucide-react";
import { formatDay, isPastDay } from "./dates";
import { dependents, openBlockers, unreviewedSources } from "./project";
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

function Aside({ aside }: { aside: ProjectAside }) {
  const [reply, setReply] = useState("");
  return (
    <aside className="project-aside" aria-label={aside.kind}>
      <header>
        <strong>{aside.kind}</strong>
        <Button
          className="text-button"
          data-inknb-control={`project.resolve:${aside.id}`}
          onPress={() => void act({ kind: "aside-resolve", id: aside.id })}
        >
          Resolve
        </Button>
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
  "Can do with help",
  "Can do alone",
  "Knows edge cases",
];

function OpenAsides({ asides, target }: { asides: ProjectAside[]; target: string }) {
  return asides
    .filter((aside) => aside.targetId === target && !aside.resolved)
    .map((aside) => <Aside key={aside.id} aside={aside} />);
}

const statuses = {
  review: { label: "To review", icon: CircleDot },
  "in-progress": { label: "In progress", icon: CircleDotDashed },
  todo: { label: "To do", icon: Circle },
  done: { label: "Done", icon: CircleCheck },
};

function count(amount: number, singular: string): string {
  return `${amount} ${singular}${amount === 1 ? "" : "s"}`;
}

function taskNote(task: ProjectTask, tasks: ProjectTask[]): string | null {
  const title = (candidate: ProjectTask | undefined) => candidate?.title ?? "";
  if (task.status === "review") {
    const built = dependents(tasks, task.id).filter(
      (candidate) => candidate.status !== "todo",
    );
    if (built.length) return `${count(built.length, "task")} built on this`;
  }
  if (task.sentBack && task.status !== "review") return "Sent back";
  if (task.redoAfter)
    return `Redo after ${title(tasks.find(({ id }) => id === task.redoAfter))}`;
  if (task.status === "todo") {
    const [blocker] = openBlockers(task, tasks);
    return blocker ? `Blocked by ${title(blocker)}` : null;
  }
  const [source] = unreviewedSources(tasks, task.id);
  if (source) return `Built on unreviewed ${title(source)}`;
  if (task.status === "in-progress" && task.steps.length)
    return `${task.steps.filter(({ done }) => done).length} of ${count(task.steps.length, "agent step")}`;
  return task.doneBy === "agent" ? "Closed by agents" : null;
}

function orderTasks(tasks: ProjectTask[], status: ProjectTask["status"]): ProjectTask[] {
  const rank = (task: ProjectTask) =>
    status === "review"
      ? -dependents(tasks, task.id).length
      : status === "todo"
        ? openBlockers(task, tasks).length && 1
        : 0;
  return tasks
    .filter((task) => task.status === status)
    .sort(
      (first, second) =>
        rank(first) - rank(second) ||
        (first.due ?? "9999").localeCompare(second.due ?? "9999"),
    );
}

function TaskRow({
  task,
  project: { tasks, asides },
  selected,
  onSelect,
}: {
  task: ProjectTask;
  project: Project;
  selected: boolean;
  onSelect: () => void;
}) {
  const { label, icon: Icon } = statuses[task.status];
  const overdue = task.status !== "done" && task.due !== null && isPastDay(task.due);
  const open = asides.filter(
    (aside) => aside.targetId === task.id && !aside.resolved,
  ).length;
  const note = taskNote(task, tasks);
  return (
    <Button
      className="project-task"
      aria-current={selected || undefined}
      data-inknb-control={`project.task:${task.id}`}
      onPress={onSelect}
    >
      <Icon
        size={16}
        strokeWidth={1.8}
        aria-label={label}
        data-status={task.status}
      />
      <span className="project-task-title">
        <span>{task.title}</span>
        {note && <small>{note}</small>}
      </span>
      {open > 0 && (
        <span className="count-badge" aria-label={count(open, "open aside")}>
          {open}
        </span>
      )}
      <span className="project-task-due" data-overdue={overdue || undefined}>
        {task.due && formatDay(task.due)}
        {overdue && <span className="sr-only">, overdue</span>}
      </span>
    </Button>
  );
}

function Choices({
  label,
  empty,
  items,
  selected,
  onChange,
}: {
  label: string;
  empty: string;
  items: { id: string; title: string }[];
  selected: string[];
  onChange: (ids: string[]) => void;
}) {
  const chosen = items.filter(({ id }) => selected.includes(id));
  return (
    <MenuTrigger>
      <Button
        className="project-field project-filled project-choice"
        aria-label={`${label}: ${chosen.map(({ title }) => title).join(", ") || empty}`}
        isDisabled={!items.length}
      >
        <span>{chosen.map(({ title }) => title).join(", ") || empty}</span>
        <ChevronDown size={12} aria-hidden="true" />
      </Button>
      <Popover className="menu-popover" placement="bottom start">
        <Menu
          className="menu"
          aria-label={label}
          selectionMode="multiple"
          selectedKeys={selected}
          onSelectionChange={(keys) =>
            onChange(
              items
                .filter(({ id }) => keys === "all" || keys.has(id))
                .map(({ id }) => id),
            )
          }
        >
          {items.map((item) => (
            <MenuItem
              key={item.id}
              id={item.id}
              textValue={item.title}
              className="menu-item"
            >
              {({ isSelected }) => (
                <>
                  <span>{item.title}</span>
                  {isSelected && <Check size={15} aria-hidden="true" />}
                </>
              )}
            </MenuItem>
          ))}
        </Menu>
      </Popover>
    </MenuTrigger>
  );
}

function GrowingText({
  label,
  value,
  filled,
  onSave,
}: {
  label: string;
  value: string;
  filled?: boolean;
  onSave: (value: string) => void;
}) {
  return (
    <span
      className={filled ? "project-title project-filled" : "project-title"}
      data-value={value}
    >
      <textarea
        key={value}
        className="project-field"
        aria-label={label}
        rows={1}
        defaultValue={value}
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
          const next = event.currentTarget.value
            .trim()
            .replace(/\s*\n\s*/g, " ");
          if (next !== value) onSave(next);
        }}
      />
    </span>
  );
}

function Property({ label, children }: { label: string; children: ReactNode }) {
  return (
    <div className="project-property">
      <span aria-hidden="true">{label}</span>
      {children}
    </div>
  );
}

function SendBack({
  task,
  tasks,
  onClose,
}: {
  task: ProjectTask;
  tasks: ProjectTask[];
  onClose: () => void;
}) {
  const [reason, setReason] = useState("");
  const built = dependents(tasks, task.id).filter(
    ({ status }) => status !== "todo",
  ).length;
  return (
    <form
      className="project-send-back"
      onSubmit={(event) => {
        event.preventDefault();
        const text = reason.trim();
        if (!text) return;
        void workspace
          .request({
            kind: "project",
            action: { kind: "task-send-back", id: task.id, text },
          })
          .then(onClose)
          .catch((error) => workspace.fail(error));
      }}
    >
      <label>
        What needs to change
        <input
          className="project-field project-filled"
          autoFocus
          value={reason}
          onChange={(event) => setReason(event.currentTarget.value)}
          onKeyDown={(event) => {
            if (event.key === "Escape") onClose();
          }}
        />
      </label>
      {built > 0 && (
        <p>{count(built, "task")} built on this will be redone.</p>
      )}
      <div className="project-actions">
        <Button
          type="submit"
          className="primary-button"
          isDisabled={!reason.trim()}
        >
          Send back
        </Button>
        <Button className="project-button project-filled" onPress={onClose}>
          Cancel
        </Button>
      </div>
    </form>
  );
}

function TaskDetail({
  task,
  project: { tasks, topics, asides },
  onBack,
}: {
  task: ProjectTask;
  project: Project;
  onBack: () => void;
}) {
  const [sendingBack, setSendingBack] = useState(false);
  const update = (
    patch: Extract<HumanProjectAction, { kind: "task-update" }>["patch"],
  ) => void act({ kind: "task-update", id: task.id, patch });
  const later = new Set(dependents(tasks, task.id).map(({ id }) => id));
  const overdue = task.status !== "done" && task.due !== null && isPastDay(task.due);
  const milestones = [
    ...new Set(tasks.flatMap(({ milestone }) => milestone ?? [])),
  ];
  return (
    <section className="project-detail" aria-label={task.title}>
      <Button className="text-button project-back" onPress={onBack}>
        <ArrowLeft size={14} aria-hidden="true" />
        Tasks
      </Button>
      <h2>
        <GrowingText
          label="Task"
          value={task.title}
          onSave={(title) =>
            title
              ? update({ title })
              : void act({ kind: "task-remove", id: task.id })
          }
        />
      </h2>
      {task.sentBack && (
        <p className="project-sent-back">
          <strong>You sent this back</strong>
          {task.sentBack}
        </p>
      )}
      <div>
        <Property label="Status">
          <span className="project-value">
            {task.doneBy === "agent"
              ? "Done, closed by agents"
              : statuses[task.status].label}
          </span>
        </Property>
        <Property label="Topics">
          <Choices
            label="Topics"
            empty={task.topicIds ? "None, agents close it" : "Not linked yet"}
            items={topics}
            selected={task.topicIds ?? []}
            onChange={(topicIds) => update({ topicIds })}
          />
        </Property>
        <Property label="Blocked by">
          <Choices
            label="Blocked by"
            empty="Nothing"
            items={tasks.filter(
              ({ id, status }) =>
                id !== task.id &&
                !later.has(id) &&
                (status !== "done" || task.blockedBy.includes(id)),
            )}
            selected={task.blockedBy}
            onChange={(blockedBy) => update({ blockedBy })}
          />
        </Property>
        <Property label="Milestone">
          <input
            key={`milestone:${task.milestone}`}
            className="project-field project-filled"
            aria-label="Milestone"
            list="project-milestones"
            defaultValue={task.milestone ?? ""}
            onKeyDown={finishOnEnter}
            onBlur={(event) => {
              const milestone = event.currentTarget.value.trim() || null;
              if (milestone !== task.milestone) update({ milestone });
            }}
          />
          <datalist id="project-milestones">
            {milestones.map((milestone) => (
              <option key={milestone} value={milestone} />
            ))}
          </datalist>
        </Property>
        <Property label="Due">
          <span
            className="project-due project-filled"
            data-overdue={overdue || undefined}
          >
            <span aria-hidden="true">
              {task.due ? formatDay(task.due) : ""}
            </span>
            <input
              key={`due:${task.due}`}
              className="project-field"
              aria-label={overdue ? "Due, overdue" : "Due"}
              type="date"
              defaultValue={task.due ?? ""}
              onKeyDown={finishOnEnter}
              onBlur={(event) => {
                const due = event.currentTarget.value || null;
                if (due !== task.due) update({ due });
              }}
            />
          </span>
        </Property>
        <Property label="My hours">
          <input
            key={`hours:${task.hours}`}
            className="project-field project-filled"
            aria-label="My hours"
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
              if (hours !== task.hours) update({ hours });
            }}
          />
        </Property>
      </div>
      <div className="project-block">
        <h3>Done when</h3>
        <GrowingText
          filled
          label="Done when"
          value={task.doneWhen ?? ""}
          onSave={(doneWhen) => update({ doneWhen: doneWhen || null })}
        />
      </div>
      {task.steps.length > 0 && (
        <div className="project-block">
          <h3>Agent steps</h3>
          <ul>
            {task.steps.map((step, index) => (
              <li key={index} className="project-step">
                {step.done ? (
                  <Check size={14} aria-label="Done" />
                ) : (
                  <Circle size={14} aria-label="Not done" />
                )}
                <span>{step.title}</span>
              </li>
            ))}
          </ul>
        </div>
      )}
      {task.result && (
        <div className="project-block">
          <h3>Result</h3>
          <p>{task.result}</p>
        </div>
      )}
      <OpenAsides asides={asides} target={task.id} />
      {sendingBack && task.result ? (
        <SendBack
          task={task}
          tasks={tasks}
          onClose={() => setSendingBack(false)}
        />
      ) : (
        <div className="project-actions">
          <Button
            className={task.status === "review" ? "primary-button" : "project-button project-filled"}
            data-inknb-control={`project.done:${task.id}`}
            onPress={() =>
              void act({
                kind: task.status === "done" ? "task-reopen" : "task-done",
                id: task.id,
              })
            }
          >
            {task.status === "done" ? "Reopen" : "Mark done"}
          </Button>
          {task.result &&
            (task.status === "review" || task.status === "done") && (
              <Button
                className="project-button project-filled"
                onPress={() => setSendingBack(true)}
              >
                Send back
              </Button>
            )}
        </div>
      )}
    </section>
  );
}

function AddTask({ onAdd }: { onAdd: (id: string) => void }) {
  return (
    <label className="project-new project-filled">
      <Plus size={16} strokeWidth={1.6} aria-hidden="true" />
      <input
        className="project-field"
        aria-label="Add a task"
        placeholder="Add a task"
        onKeyDown={(event) => {
          if (event.key !== "Enter" || event.nativeEvent.isComposing) return;
          const input = event.currentTarget;
          const title = input.value.trim();
          if (!title) return;
          const id = crypto.randomUUID();
          void workspace
            .request({ kind: "project", action: { kind: "task-add", id, title } })
            .then(() => {
              input.value = "";
              onAdd(id);
            })
            .catch((error) => workspace.fail(error));
        }}
      />
    </label>
  );
}

function Tasks({ project }: { project: Project }) {
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [opened, setOpened] = useState(false);
  const [showDone, setShowDone] = useState(false);
  const { tasks } = project;
  const groups = (["review", "in-progress", "todo", "done"] as const).map(
    (status) => ({ status, tasks: orderTasks(tasks, status) }),
  );
  const selected =
    tasks.find((task) => task.id === selectedId) ??
    groups.slice(0, 3).flatMap((group) => group.tasks)[0];
  const select = (id: string) => {
    setSelectedId(id);
    setOpened(true);
  };
  return (
    <div className="project-tasks" data-opened={(opened && selected) ? true : undefined}>
      <div className="project-list">
        {groups.map(({ status, tasks: members }) => {
          if (!members.length && status !== "todo") return null;
          const { label } = statuses[status];
          const shown = status !== "done" || showDone;
          return (
            <section key={status} aria-label={label}>
              {status === "done" ? (
                <Button
                  className="text-button project-group"
                  aria-expanded={showDone}
                  onPress={() => setShowDone(!showDone)}
                >
                  {showDone ? (
                    <ChevronDown size={14} aria-hidden="true" />
                  ) : (
                    <ChevronRight size={14} aria-hidden="true" />
                  )}
                  {label}
                </Button>
              ) : (
                tasks.length > 0 && <h2 className="project-group">{label}</h2>
              )}
              {shown &&
                members.map((task) => (
                  <TaskRow
                    key={task.id}
                    task={task}
                    project={project}
                    selected={task === selected}
                    onSelect={() => select(task.id)}
                  />
                ))}
              {status === "todo" && <AddTask onAdd={setSelectedId} />}
            </section>
          );
        })}
        {!tasks.length && (
          <p className="project-hint">
            Write a task and what would settle it. Your agents take it from
            there.
          </p>
        )}
      </div>
      {selected && (
        <TaskDetail
          key={selected.id}
          task={selected}
          project={project}
          onBack={() => setOpened(false)}
        />
      )}
    </div>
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
      <div className="project-content" data-page={page}>
        <header>
          <h1 id="project-heading">
            {page === "tasks" ? "Tasks" : "Understanding"}
          </h1>
          {page === "tasks" && (
            <Button
              className="text-button"
              data-inknb-control="project.boundary"
              onPress={() =>
                void workspace
                  .openBoundary()
                  .catch((error) => workspace.fail(error))
              }
            >
              <Split size={14} aria-hidden="true" />
              Boundary
            </Button>
          )}
        </header>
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
          (project?.asides.filter(
            (aside) => !aside.resolved && targets.has(aside.targetId),
          ).length ?? 0) +
          (page === "tasks"
            ? (project?.tasks.filter((task) => task.status === "review")
                .length ?? 0)
            : 0);
        return (
          <Button
            key={page}
            className="project-link"
            aria-label={waiting ? `${label}, ${waiting} waiting for you` : label}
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
