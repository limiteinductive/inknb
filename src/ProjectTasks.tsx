import { useEffect, useRef, useState } from "react";
import type { ReactNode } from "react";
import { Button, Menu, MenuItem, MenuTrigger, Popover } from "react-aria-components";
import {
  ArrowLeft,
  ArrowUp,
  BookOpenCheck,
  Check,
  ChevronDown,
  ChevronRight,
  ChevronUp,
  CircleSlash,
  Clock,
  ExternalLink,
  Flag,
  Plus,
  Split,
} from "lucide-react";
import { formatAge, formatMoment, isPastDay } from "./dates";
import { awaitsHuman, dependents, isFinished, openBlockers, unreviewedSources } from "./project";
import type { HumanProjectAction, Project, ProjectTask, TaskEvent } from "./project";
import { invoke } from "@tauri-apps/api/core";
import { act, Aside, perform } from "./ProjectAside";
import { ChoicePicker, DayPicker, ShortcutTooltip } from "./PropertyPicker";
import { workspace } from "./window-workspace";
import "./project-tasks.css";

type Status = ProjectTask["status"];
type Patch = Extract<HumanProjectAction, { kind: "task-update" }>["patch"];

const statusLabels: Record<Status, string> = {
  review: "To review",
  "in-progress": "In progress",
  checking: "Being checked",
  todo: "To do",
  done: "Done",
};
const statusOrder: Status[] = ["review", "in-progress", "checking", "todo", "done"];

function count(amount: number, singular: string): string {
  return `${amount} ${singular}${amount === 1 ? "" : "s"}`;
}

function agentName(agentId: string | null): string {
  const provider = agentId?.split(":")[0];
  return provider ? provider[0].toUpperCase() + provider.slice(1) : "An agent";
}

function StatusIcon({ task }: { task: ProjectTask }) {
  const progress = task.steps.length
    ? task.steps.filter(({ done }) => done).length / task.steps.length
    : 0;
  return (
    <svg className="task-status" data-status={task.status} viewBox="0 0 16 16" aria-hidden="true">
      <circle cx="8" cy="8" r="6.25" />
      {(task.status === "in-progress" || task.status === "checking") && (
        <circle
          className="task-progress"
          cx="8"
          cy="8"
          r="2.25"
          pathLength="1"
          strokeDasharray={`${task.status === "checking" ? 1 : Math.max(progress, 0.08)} 1`}
          transform="rotate(-90 8 8)"
        />
      )}
      {task.status === "review" && <circle className="task-dot" cx="8" cy="8" r="2.75" />}
      {task.status === "done" && <path d="M5 8.2 7.2 10.3 11 6" />}
    </svg>
  );
}

function evidenceName(evidence: string): string {
  if (evidence.startsWith("/")) return evidence.split("/").filter(Boolean).at(-1) ?? evidence;
  return URL.parse(evidence)?.host ?? evidence;
}

function setDone(task: ProjectTask): void {
  void act({ kind: task.status === "done" ? "task-reopen" : "task-done", id: task.id });
}

function taskNote(task: ProjectTask, tasks: ProjectTask[]): string | null {
  const title = (id: string | null) => tasks.find((candidate) => candidate.id === id)?.title ?? "";
  if (task.status === "review") {
    const built = dependents(tasks, task.id).filter(({ status }) => status !== "todo").length;
    return built ? `${count(built, "task")} built on this` : null;
  }
  if (task.sentBack) return "Sent back";
  if (task.redoAfter) return `Redo after ${title(task.redoAfter)}`;
  if (task.status === "todo") {
    const [blocker] = openBlockers(task, tasks);
    return blocker ? `Blocked by ${blocker.title}` : null;
  }
  const [source] = unreviewedSources(tasks, task.id);
  if (source) return `Built on unreviewed ${source.title}`;
  if (task.status === "checking") return "Being checked";
  if (task.status === "in-progress")
    return task.steps.length
      ? `${task.steps.filter(({ done }) => done).length} of ${count(task.steps.length, "step")}`
      : null;
  return task.doneBy === "agent" ? "Closed by agents" : null;
}

function orderTasks(members: ProjectTask[], tasks: ProjectTask[]): ProjectTask[] {
  const rank = (task: ProjectTask) =>
    statusOrder.indexOf(task.status) * 10_000 +
    (task.status === "review"
      ? -dependents(tasks, task.id).length
      : task.status === "todo" && openBlockers(task, tasks).length
        ? 1
        : 0);
  return [...members].sort(
    (first, second) =>
      rank(first) - rank(second) ||
      (first.due ?? "9999").localeCompare(second.due ?? "9999"),
  );
}

function milestoneOptions(tasks: ProjectTask[]) {
  return [...new Set(tasks.flatMap(({ milestone }) => milestone ?? []))].map((milestone) => ({
    id: milestone,
    label: milestone,
  }));
}

function parseHours(query: string) {
  const match = query.replace(",", ".").match(/^(\d*\.?\d+) ?(h|hours?|m|min|minutes?)?$/i);
  const hours = match ? Number(match[1]) / (match[2]?.toLowerCase().startsWith("m") ? 60 : 1) : 0;
  return hours > 0 && Number.isFinite(hours) ? hourOption(Math.round(hours * 100) / 100) : null;
}

function hourOption(hours: number) {
  return { id: String(hours), label: hours < 1 ? `${Math.round(hours * 60)} min` : `${hours} h` };
}

function pickers(task: ProjectTask, tasks: ProjectTask[], compact: boolean) {
  const update = (patch: Patch) => void act({ kind: "task-update", id: task.id, patch });
  return {
    milestone: (
      <ChoicePicker
        label="Milestone"
        shortcut="m"
        compact={compact}
        icon={Flag}
        prompt="Add milestone"
        placeholder="Find or name a milestone"
        empty="Type a name to create a milestone"
        value={task.milestone}
        options={milestoneOptions(tasks)}
        selected={task.milestone ? [task.milestone] : []}
        create={(name) => ({ id: name, label: name, detail: "New" })}
        clear="Remove milestone"
        onChange={([milestone]) => update({ milestone: milestone ?? null })}
      />
    ),
    hours: (
      <ChoicePicker
        label="My hours"
        shortcut="h"
        compact={compact}
        icon={Clock}
        prompt="Plan my time"
        placeholder="Type a time, like 3 h or 45 min"
        empty="Type a number of hours"
        value={
          task.hours
            ? `${hourOption(task.hours).label}${compact ? "" : " of my time"}`
            : null
        }
        options={[0.5, 1, 2, 4, 8].map(hourOption)}
        selected={task.hours ? [String(task.hours)] : []}
        create={parseHours}
        clear="Remove planned time"
        onChange={([hours]) => update({ hours: hours ? Number(hours) : null })}
      />
    ),
    due: (
      <DayPicker
        label="Due"
        shortcut="d"
        compact={compact}
        prompt="Add due date"
        value={task.due}
        overdue={task.status !== "done" && task.due !== null && isPastDay(task.due)}
        onChange={(due) => update({ due })}
      />
    ),
  };
}

function TaskRow({
  task,
  tasks,
  asides,
  showMilestone,
}: { task: ProjectTask; showMilestone: boolean } & Pick<Project, "tasks" | "asides">) {
  const open = asides.filter((aside) => aside.targetId === task.id && awaitsHuman(aside)).length;
  const note = taskNote(task, tasks);
  const { milestone, hours, due } = pickers(task, tasks, true);
  return (
    <div className="task-row" data-done={task.status === "done" || undefined}>
      <Button
        className="task-toggle"
        aria-label={`${task.status === "done" ? "Reopen" : "Mark done"}: ${task.title}`}
        onPress={() => setDone(task)}
      >
        <StatusIcon task={task} />
      </Button>
      <Button
        className="task-open"
        aria-label={[task.title, statusLabels[task.status], note, open && count(open, "open thread")]
          .filter(Boolean)
          .join(", ")}
        data-inknb-control={`project.task:${task.id}`}
        onPress={() => workspace.showProject("tasks", task.id)}
      >
        <span>{task.title}</span>
        {note && <small>{note}</small>}
      </Button>
      {open > 0 && (
        <span className="count-badge" aria-hidden="true">
          {open}
        </span>
      )}
      <span className="task-chips">
        {showMilestone && (
          <span className="task-chip task-milestone" data-empty={!task.milestone || undefined}>
            {milestone}
          </span>
        )}
        <span className="task-chip task-hours" data-empty={!task.hours || undefined}>{hours}</span>
        <span className="task-chip task-due" data-empty={!task.due || undefined}>{due}</span>
      </span>
    </div>
  );
}

function AddTask({ milestone }: { milestone?: string }) {
  return (
    <label className="task-add" title="Add a task (C)">
      <Plus size={16} strokeWidth={1.8} aria-hidden="true" />
      <input
        aria-label="Add a task"
        placeholder="Add a task"
        data-add-task
        onKeyDown={(event) => {
          if (event.nativeEvent.isComposing) return;
          const input = event.currentTarget;
          if (event.key === "Escape") input.blur();
          const title = input.value.trim();
          if (event.key !== "Enter" || !title) return;
          const id = crypto.randomUUID();
          void perform({ kind: "task-add", id, title })
            .then(() => {
              input.value = "";
              if (milestone) return perform({ kind: "task-update", id, patch: { milestone } });
            })
            .catch((error) => workspace.fail(error));
        }}
      />
    </label>
  );
}

interface ListView {
  grouping: "status" | "milestone";
  folded: ReadonlySet<string>;
}

function TaskList({
  project: { tasks, asides },
  view: { grouping, folded },
  onView,
}: {
  project: Project;
  view: ListView;
  onView: (view: ListView) => void;
}) {
  const groups =
    grouping === "status"
      ? statusOrder.filter((status) => status !== "checking").map((status) => ({
          id: status as string,
          label: statusLabels[status],
          detail: null as string | null,
          tasks: tasks.filter(
            (task) => (task.status === "checking" ? "in-progress" : task.status) === status,
          ),
          milestone: undefined as string | undefined,
          add: status === "todo",
        }))
      : [...milestoneOptions(tasks), { id: "", label: "No milestone" }].map(({ id, label }) => {
          const members = tasks.filter((task) => (task.milestone ?? "") === id);
          return {
            id: `milestone:${id}`,
            label,
            detail: id
              ? `${members.filter(({ status }) => status === "done").length} of ${members.length} done`
              : null,
            tasks: members,
            milestone: id || undefined,
            add: true,
          };
        });
  return (
    <>
      <header className="task-header">
        <h1 id="project-heading">Tasks</h1>
        {(grouping === "milestone" || tasks.some(({ milestone }) => milestone)) && (
          <div className="task-views" role="group" aria-label="Group tasks by">
            {(["status", "milestone"] as const).map((option) => (
              <Button
                key={option}
                aria-pressed={grouping === option}
                onPress={() => onView({ grouping: option, folded })}
              >
                {option === "status" ? "Status" : "Milestones"}
              </Button>
            ))}
          </div>
        )}
        <Button
          className="text-button"
          data-inknb-control="project.boundary"
          onPress={() => void workspace.openBoundary().catch((error) => workspace.fail(error))}
        >
          <Split size={14} aria-hidden="true" />
          Boundary
        </Button>
      </header>
      {groups.map((group) => {
        if (!group.tasks.length && !group.add) return null;
        const open = !folded.has(group.id);
        return (
          <section key={group.id} className="task-group" aria-label={group.label}>
            {tasks.length > 0 && (
              <h2>
                <Button
                  aria-expanded={open}
                  onPress={() => {
                    const next = new Set(folded);
                    if (open) next.add(group.id);
                    else next.delete(group.id);
                    onView({ grouping, folded: next });
                  }}
                >
                  {group.label}
                  {group.detail && <small>{group.detail}</small>}
                  {open ? (
                    <ChevronDown size={14} aria-hidden="true" />
                  ) : (
                    <ChevronRight size={14} aria-hidden="true" />
                  )}
                </Button>
              </h2>
            )}
            {open &&
              orderTasks(group.tasks, tasks).map((task) => (
                <TaskRow
                  key={task.id}
                  task={task}
                  tasks={tasks}
                  asides={asides}
                  showMilestone={grouping === "status"}
                />
              ))}
            {open && group.add && <AddTask milestone={group.milestone} />}
          </section>
        );
      })}
      {!tasks.length && (
        <p className="project-hint">
          Write what you want done. Your agents break it into steps, and bring back what you
          should review.
        </p>
      )}
    </>
  );
}

function Prose({
  label,
  value,
  prompt,
  heading,
  multiline,
  onSave,
}: {
  label: string;
  value: string | null;
  prompt?: string;
  heading?: boolean;
  multiline?: boolean;
  onSave: (value: string | null) => void;
}) {
  const [draft, setDraft] = useState(value ?? "");
  const cancelled = useRef(false);
  useEffect(() => setDraft(value ?? ""), [value]);
  return (
    <span className={heading ? "task-prose task-title" : "task-prose"} data-value={draft || prompt}>
      <textarea
        aria-label={label}
        placeholder={prompt}
        rows={1}
        value={draft}
        onChange={(event) =>
          setDraft(multiline ? event.target.value : event.target.value.replace(/\n/g, " "))
        }
        onKeyDown={(event) => {
          if (event.nativeEvent.isComposing) return;
          if (event.key === "Escape") {
            event.stopPropagation();
            cancelled.current = true;
            event.currentTarget.blur();
          }
          if (event.key === "Enter" && (!multiline || event.metaKey)) {
            event.preventDefault();
            event.currentTarget.blur();
          }
        }}
        onBlur={() => {
          const next = draft.trim();
          if (cancelled.current || (heading && !next)) setDraft(value ?? "");
          else if (next !== (value ?? "")) onSave(next || null);
          cancelled.current = false;
        }}
      />
    </span>
  );
}

export function Composer({
  label,
  action,
  autoFocus,
  detail,
  recipient,
  ready = false,
  onSend,
  onCancel,
}: {
  label: string;
  action: string;
  autoFocus?: boolean;
  detail?: string;
  recipient?: ReactNode;
  ready?: boolean;
  onSend: (text: string) => Promise<unknown>;
  onCancel?: () => void;
}) {
  const [text, setText] = useState("");
  const [sending, setSending] = useState(false);
  const send = () => {
    if ((!text.trim() && !ready) || sending) return;
    setSending(true);
    void onSend(text.trim())
      .then(() => setText(""))
      .catch((error) => workspace.fail(error))
      .finally(() => setSending(false));
  };
  return (
    <div className="task-composer" data-inline={!onCancel || undefined}>
      <span className="task-prose" data-value={text || label}>
        <textarea
          aria-label={label}
          placeholder={label}
          rows={1}
          autoFocus={autoFocus}
          value={text}
          onChange={(event) => setText(event.target.value)}
          onKeyDown={(event) => {
            if (event.nativeEvent.isComposing) return;
            if (event.key === "Enter" && !event.shiftKey) {
              event.preventDefault();
              send();
            }
            if (event.key === "Escape") {
              event.stopPropagation();
              onCancel?.();
              event.currentTarget.blur();
            }
          }}
        />
      </span>
      <div>
        {detail && <small>{detail}</small>}
        {recipient}
        {onCancel && (
          <Button className="task-button" onPress={onCancel}>
            Cancel
          </Button>
        )}
        {onCancel ? (
          <Button className="task-button task-primary" isDisabled={!text.trim() || sending} onPress={send}>
            {action}
          </Button>
        ) : (
          <Button className="task-send" aria-label={action} isDisabled={(!text.trim() && !ready) || sending} onPress={send}>
            <ArrowUp size={16} aria-hidden="true" />
          </Button>
        )}
      </div>
    </div>
  );
}

const eventText: Record<TaskEvent["kind"], (event: TaskEvent) => string> = {
  started: ({ agentId }) => `${agentName(agentId)} started`,
  finished: ({ agentId }) => `${agentName(agentId)} finished and asked for your review`,
  closed: ({ agentId }) => `${agentName(agentId)} finished and closed this`,
  "sent-back": () => "You sent this back",
  redo: () => "Reopened, because work it was built on was sent back",
  done: () => "You marked this done",
  reopened: () => "You reopened this",
  returned: ({ agentId }) => `${agentName(agentId)} checked the result and returned it`,
};

function Disclosure({
  label,
  detail,
  open,
  onToggle,
}: {
  label: string;
  detail?: string;
  open: boolean;
  onToggle: () => void;
}) {
  const Icon = open ? ChevronDown : ChevronRight;
  return (
    <h2 className="task-disclosure">
      <Button aria-expanded={open} onPress={onToggle}>
        {label}
        {detail && <small>{detail}</small>}
        <Icon size={14} aria-hidden="true" />
      </Button>
    </h2>
  );
}

function Activity({ task, asides }: { task: ProjectTask } & Pick<Project, "asides">) {
  const [open, setOpen] = useState(false);
  return (
    <section className="task-section" aria-label="Activity">
      {task.history.length > 0 && (
        <Disclosure label="History" open={open} onToggle={() => setOpen(!open)} />
      )}
      {open &&
        task.history.map((event) => (
          <div key={event.id} className="task-event">
            <p>
              {eventText[event.kind](event)}
              <time dateTime={event.createdAt} title={formatMoment(event.createdAt)}>
                {formatAge(event.createdAt)}
              </time>
            </p>
            {event.text && <p>{event.text}</p>}
          </div>
        ))}
      {asides
        .filter((aside) => aside.targetId === task.id && (open || !aside.resolved))
        .map((aside) => (
          <Aside key={aside.id} aside={aside} />
        ))}
      <Composer
        label="Write to your agents"
        action="Send"
        onSend={(text) =>
          perform({ kind: "note-add", id: crypto.randomUUID(), targetId: task.id, text })
        }
      />
    </section>
  );
}

function StatusMenu({ task, onDelete }: { task: ProjectTask; onDelete: () => void }) {
  return (
    <MenuTrigger>
      <ShortcutTooltip label="Status" shortcut="s">
        <Button
          className="property-value"
          aria-label={`Status: ${statusLabels[task.status]}`}
          data-shortcut="s"
        >
          <StatusIcon task={task} />
          <span>
            {task.status === "in-progress"
              ? `${agentName(task.agentId)} is working`
              : task.doneBy === "agent"
                ? "Closed by agents"
                : statusLabels[task.status]}
          </span>
        </Button>
      </ShortcutTooltip>
      <Popover className="menu-popover" placement="bottom start" offset={4}>
        <Menu
          className="menu"
          aria-label="Status"
          onAction={(action) => (action === "delete" ? onDelete() : setDone(task))}
        >
          <MenuItem id="toggle" className="menu-item">
            {task.status === "done" ? "Reopen" : "Mark done"}
          </MenuItem>
          <MenuItem id="delete" className="menu-item">
            Delete task
          </MenuItem>
        </Menu>
      </Popover>
    </MenuTrigger>
  );
}

function TaskPage({ task, project }: { task: ProjectTask; project: Project }) {
  const { tasks, topics, asides } = project;
  const [mode, setMode] = useState<"read" | "send-back" | "delete">("read");
  const update = (patch: Patch) => void act({ kind: "task-update", id: task.id, patch });
  const order = orderTasks(tasks, tasks);
  const position = order.findIndex(({ id }) => id === task.id);
  const later = new Set(dependents(tasks, task.id).map(({ id }) => id));
  const built = dependents(tasks, task.id).filter(({ status }) => status !== "todo").length;
  const { milestone, hours, due } = pickers(task, tasks, false);
  const [showSteps, setShowSteps] = useState(false);
  const named = (ids: string[], items: { id: string; title: string }[]) =>
    items.filter(({ id }) => ids.includes(id)).map(({ title }) => title).join(", ");
  const blockers = named(task.blockedBy, tasks);
  return (
    <article className="task-page" aria-label={task.title}>
      <nav aria-label="Task">
        <Button className="text-button" data-back onPress={() => workspace.showProject("tasks")}>
          <ArrowLeft size={14} aria-hidden="true" />
          Tasks
        </Button>
        {[
          { label: "Previous task", target: order[position - 1], icon: ChevronUp, key: "previous" },
          { label: "Next task", target: order[position + 1], icon: ChevronDown, key: "next" },
        ].map(({ label, target, icon: Icon, key }) => (
          <Button
            key={key}
            className="task-step"
            aria-label={label}
            data-move={key}
            isDisabled={!target}
            onPress={() => target && workspace.showProject("tasks", target.id)}
          >
            <Icon size={16} aria-hidden="true" />
          </Button>
        ))}
      </nav>
      <div className="task-body">
        <h1 id="project-heading">
          <Prose heading label="Task" value={task.title} onSave={(title) => title && update({ title })} />
        </h1>
        <Prose
          multiline
          label="Brief"
          prompt="Add context for your agents"
          value={task.brief}
          onSave={(brief) => update({ brief })}
        />
        <section className="task-section">
          <h2>Done when</h2>
          <Prose
            label="Done when"
            prompt="Describe the result that would settle this"
            value={task.doneWhen}
            onSave={(doneWhen) => update({ doneWhen })}
          />
        </section>
        {task.result && (
          <section className="task-section task-result" data-review={task.status === "review" || undefined}>
            <h2>
              {isFinished(task)
                ? "Result"
                : task.status === "checking"
                  ? "Result being checked"
                  : "Previous result"}
            </h2>
            <p>{task.result}</p>
            {task.evidence && (
              <Button
                className="text-button task-evidence"
                aria-label={`Open evidence: ${evidenceName(task.evidence)}`}
                onPress={() =>
                  void invoke("open_reference", {
                    documentPath: null,
                    reference: task.evidence,
                  }).catch((error) => workspace.fail(error))
                }
              >
                <ExternalLink size={14} aria-hidden="true" />
                {evidenceName(task.evidence)}
              </Button>
            )}
            {isFinished(task) && task.check && (
              <p className="task-check">
                Checked by {agentName(task.check.agentId)}. {task.check.note}
              </p>
            )}
            {mode === "send-back" ? (
              <Composer
                autoFocus
                label="What needs to change?"
                action="Send back"
                detail={built ? `${count(built, "task")} built on this will be redone.` : undefined}
                onCancel={() => setMode("read")}
                onSend={(text) =>
                  perform({ kind: "task-send-back", id: task.id, text }).then(() => setMode("read"))
                }
              />
            ) : (
              isFinished(task) && (
                <div className="task-actions">
                  {task.status === "review" && (
                    <Button className="task-button task-primary" onPress={() => setDone(task)}>
                      Mark done
                    </Button>
                  )}
                  <Button className="task-button" onPress={() => setMode("send-back")}>
                    Send back
                  </Button>
                </div>
              )
            )}
          </section>
        )}
        {task.steps.length > 0 && (
          <section className="task-section">
            <Disclosure
              label="Agent steps"
              detail={`${task.steps.filter(({ done }) => done).length} of ${task.steps.length}`}
              open={showSteps}
              onToggle={() => setShowSteps(!showSteps)}
            />
            {showSteps && (
            <ul>
              {task.steps.map((step, index) => (
                <li key={index} data-done={step.done || undefined}>
                  <Check size={14} aria-label={step.done ? "Done" : "Not done"} />
                  {step.title}
                </li>
              ))}
            </ul>
            )}
          </section>
        )}
        <Activity task={task} asides={asides} />
      </div>
      <aside className="task-properties" aria-label="Properties">
        <StatusMenu task={task} onDelete={() => setMode("delete")} />
        {mode === "delete" && (
          <div className="task-delete" role="alertdialog" aria-label="Delete this task?">
            <p>Delete this task and its activity?</p>
            <Button className="task-button task-danger" autoFocus onPress={() => {
              workspace.showProject("tasks");
              void act({ kind: "task-remove", id: task.id });
            }}>
              Delete
            </Button>
            <Button className="task-button" onPress={() => setMode("read")}>
              Keep
            </Button>
          </div>
        )}
        {due}
        {hours}
        {milestone}
        <ChoicePicker
          multiple
          label="Topics"
          shortcut="t"
          icon={BookOpenCheck}
          prompt={task.topicIds ? "No topics, agents close it" : "Link topics to review"}
          placeholder="Find a topic"
          empty="No topics match"
          value={named(task.topicIds ?? [], topics) || null}
          options={topics.map(({ id, title }) => ({ id, label: title }))}
          selected={task.topicIds ?? []}
          clear="Let agents close it"
          onChange={(topicIds) => update({ topicIds })}
        />
        <ChoicePicker
          multiple
          label="Blocked by"
          shortcut="b"
          icon={CircleSlash}
          prompt="Add blocker"
          placeholder="Find a task"
          empty="No other tasks match"
          value={
            blockers
              ? `${openBlockers(task, tasks).length ? "Blocked by" : "After"} ${blockers}`
              : null
          }
          options={tasks
            .filter(
              ({ id, status }) =>
                id !== task.id &&
                !later.has(id) &&
                (status !== "done" || task.blockedBy.includes(id)),
            )
            .map(({ id, title }) => ({ id, label: title }))}
          selected={task.blockedBy}
          clear="Remove blockers"
          onChange={(blockedBy) => update({ blockedBy })}
        />
      </aside>
    </article>
  );
}

function useTaskKeys(): void {
  useEffect(() => {
    const handle = (event: KeyboardEvent) => {
      const target = event.target as HTMLElement;
      if (
        event.metaKey || event.ctrlKey || event.altKey || event.isComposing || event.defaultPrevented ||
        target.closest("input, textarea, [contenteditable], [role=dialog], [role=menu]")
      )
        return;
      const page = document.querySelector<HTMLElement>(".project-tasks");
      if (!page || document.querySelector("[role=dialog], [role=menu]")) return;
      const key = event.key.toLowerCase();
      const press = (selector: string, scope: Element = page) => {
        const element = scope.querySelector<HTMLElement>(selector);
        if (!element) return false;
        event.preventDefault();
        element.click();
        return true;
      };
      const row = target.closest(".task-row");
      if (key.length === 1 && /[a-z]/.test(key) && press(`[data-shortcut="${key}"]`, row ?? page.querySelector(".task-page") ?? document.createElement("i")))
        return;
      if (row && key === "s") return void press(".task-toggle", row);
      if (key === "escape") return void press("[data-back]");
      const down = key === "arrowdown" || key === "j";
      if (key === "c") {
        const add = page.querySelector<HTMLElement>("[data-add-task]");
        if (add) {
          event.preventDefault();
          add.focus();
        }
      }
      if (!down && key !== "arrowup" && key !== "k") return;
      if (page.querySelector(".task-page")) {
        if (key === "j" || key === "k") press(`[data-move="${down ? "next" : "previous"}"]`);
        return;
      }
      const rows = [...page.querySelectorAll<HTMLElement>(".task-open")];
      const current = row ? rows.indexOf(row.querySelector<HTMLElement>(".task-open")!) : down ? -1 : rows.length;
      event.preventDefault();
      rows[Math.min(Math.max(current + (down ? 1 : -1), 0), rows.length - 1)]?.focus();
    };
    window.addEventListener("keydown", handle);
    return () => window.removeEventListener("keydown", handle);
  }, []);
}

export default function ProjectTasks({ project, taskId }: { project: Project; taskId: string | null }) {
  useTaskKeys();
  const [view, setView] = useState<ListView>({ grouping: "status", folded: new Set(["done"]) });
  const task = project.tasks.find(({ id }) => id === taskId);
  return (
    <div className="project-tasks">
      {task ? <TaskPage key={task.id} task={task} project={project} /> : <TaskList project={project} view={view} onView={setView} />}
    </div>
  );
}
