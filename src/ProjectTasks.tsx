import { useEffect, useLayoutEffect, useRef, useState } from "react";
import { Button, Menu, MenuItem, MenuTrigger, Popover } from "react-aria-components";
import {
  ArrowLeft,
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
  Lock,
  LockOpen,
  CornerDownRight,
} from "lucide-react";
import { formatAge, formatMoment, isPastDay } from "./dates";
import { awaitsHuman, dependents, isFinished, openBlockers, unreviewedSources } from "./project";
import type { HumanProjectAction, Project, ProjectTask, TaskEvent } from "./project";
import { invoke } from "@tauri-apps/api/core";
import { MessageComposer } from "./MessageComposer";
import { act, Aside, perform } from "./ProjectAside";
import { ChoicePicker, DayPicker, ShortcutTooltip } from "./PropertyPicker";
import { workspace } from "./window-workspace";
import { projectTree } from "./project-tree";
import IconButton from "./IconButton";
import { ProjectUndo } from "./ProjectUndo";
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
  return (
    <svg className="task-status" data-status={task.status} viewBox="0 0 16 16" aria-hidden="true">
      <circle cx="8" cy="8" r="6.25" />
      {task.status === "in-progress" && <path d="M6 5 11 8 6 11Z" fill="currentColor" stroke="none" />}
      {task.status === "checking" && <path d="M8 4v4l2 1" />}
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

function toggleLock(task: ProjectTask) {
  void act({ kind: "task-lock", id: task.id, locked: !task.locked });
}

function ItemLock({ task, compact = false }: { task: ProjectTask; compact?: boolean }) {
  const toggle = () => toggleLock(task);
  const Icon = task.locked ? Lock : LockOpen;
  const label = task.locked ? "Unlock item" : "Lock item";
  if (compact)
    return (
      <span className="task-row-lock" data-locked={task.locked || undefined}>
        <IconButton icon={Icon} appearance="glyph" label={`${label} (L)`} onPress={toggle} />
      </span>
    );
  return (
    <ShortcutTooltip label={task.locked ? "Let agents reorganize this item" : "Keep this item, its blockers and direct sub-items in place"} shortcut="l">
      <Button
        className="text-button task-lock"
        data-shortcut="l"
        aria-pressed={task.locked}
        aria-label={label}
        aria-description="Prevents agents from moving this item or changing its blockers and immediate sub-items."
        onPress={toggle}
      >
        <Icon size={14} aria-hidden="true" />
        {task.locked ? "Locked" : "Lock"}
      </Button>
    </ShortcutTooltip>
  );
}

function TaskRow({
  task,
  tasks,
  asides,
  showMilestone,
  groupedByStatus = false,
  branch,
}: {
  task: ProjectTask;
  showMilestone: boolean;
  groupedByStatus?: boolean;
  branch?: {
    depth: number;
    size: number;
    summary?: string;
    expanded: boolean;
    toggle: () => void;
    more: number;
    showAll: () => void;
  };
} & Pick<Project, "tasks" | "asides">) {
  const open = asides.filter((aside) => aside.targetId === task.id && awaitsHuman(aside)).length;
  const result = isFinished(task) || task.status === "checking" ? task.result : null;
  const blocked = task.status === "todo" && openBlockers(task, tasks).length > 0;
  const note = result ?? taskNote(task, tasks);
  const state = blocked ? "Blocked" : branch?.summary ?? statusLabels[task.status];
  const showState = !blocked && !(branch?.expanded && branch.summary) &&
    (!groupedByStatus || task.status === "checking");
  const ExpandIcon = branch?.expanded ? ChevronDown : ChevronRight;
  const { milestone, hours, due } = pickers(task, tasks, true);
  return (
    <div
      className="task-row"
      data-done={task.status === "done" || undefined}
      data-task-id={task.id}
      data-parent={task.parentId ?? ""}
      data-depth={branch?.depth}
      style={branch ? { paddingInlineStart: `min(${branch.depth * 1.5}rem, 25%)` } : undefined}
    >
      {branch && (branch.size ? (
        <Button
          className="task-step task-fold"
          aria-label={`${branch.expanded ? "Collapse" : "Expand"} ${task.title}, ${count(branch.size, "item")}`}
          aria-expanded={branch.expanded}
          onPress={branch.toggle}
        >
          <ExpandIcon size={15} aria-hidden="true" />
        </Button>
      ) : <span className="task-indent" />)}
      <Button
        className="task-toggle"
        aria-label={`${task.status === "done" ? "Reopen" : "Mark done"}: ${task.title}`}
        onPress={() => setDone(task)}
      >
        <StatusIcon task={task} />
      </Button>
      <Button
        className="task-open"
        aria-label={[task.title, state, note, open && count(open, "open thread")]
          .filter(Boolean)
          .join(", ")}
        data-inknb-control={`project.task:${task.id}`}
        onPress={() => workspace.showProject("tasks", task.id)}
      >
        <span className="task-name">{task.title}</span>
        {showState && <small className="task-state" data-status={task.status}>{state}</small>}
        {note && <small className="task-note" data-blocked={blocked || undefined} title={note}>{note}</small>}
      </Button>
      {!!branch?.more && (
        <Button className="text-button task-more" aria-label={`Show ${branch.more} more under ${task.title}`}
          onPress={branch.showAll}>
          Show {branch.more} more
        </Button>
      )}
      <ItemLock task={task} compact />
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

function AddTask({ milestone, parentId }: { milestone?: string; parentId?: string }) {
  const label = parentId ? "Add sub-item" : "Add item";
  return (
    <label className="task-add" title={`${label} (C)`}>
      <Plus size={16} strokeWidth={1.8} aria-hidden="true" />
      <input
        aria-label={label}
        placeholder={label}
        data-add-task
        onKeyDown={(event) => {
          if (event.nativeEvent.isComposing) return;
          const input = event.currentTarget;
          if (event.key === "Escape") input.blur();
          const title = input.value.trim();
          if (event.key !== "Enter" || !title) return;
          const id = crypto.randomUUID();
          void perform({ kind: "task-add", id, title, parentId })
            .then(() => {
              if (input.value.trim() === title) input.value = "";
              if (milestone) return perform({ kind: "task-update", id, patch: { milestone } });
            })
            .catch((error) => workspace.fail(error));
        }}
      />
    </label>
  );
}

interface ListView {
  grouping: "overview" | "status" | "milestone";
  expanded: ReadonlySet<string>;
  folded: ReadonlySet<string>;
}

type ListProps = {
  project: Project;
  view: ListView;
  onView: (view: ListView) => void;
};

function Overview({ project, view, onView }: ListProps) {
  const { tasks, asides } = project;
  const tree = projectTree(tasks, new Set(asides.filter(awaitsHuman).map(aside => aside.targetId)));
  const done = tree.roots.filter(task => !tree.unfinished.has(task.id));
  const toggle = (key: string, open: boolean) => {
    const expanded = new Set(view.expanded);
    const folded = new Set(view.folded);
    if (open) {
      expanded.delete(key);
      folded.add(key);
    } else {
      folded.delete(key);
      expanded.add(key);
    }
    onView({ ...view, expanded, folded });
  };
  const rendered = new Set<string>();
  const row = (task: ProjectTask, depth: number): React.ReactNode => {
    if (rendered.has(task.id)) return null;
    rendered.add(task.id);
    const children = tree.children.get(task.id) ?? [];
    const active = children.filter(child => tree.active.has(child.id) || tree.blocked.has(child.id) || child.locked);
    const shown = view.folded.has(task.id) ? [] : view.expanded.has(task.id) ? children : active;
    const open = shown.length > 0;
    return (
      <li key={task.id}>
        <TaskRow
          task={task}
          tasks={tasks}
          asides={asides}
          showMilestone={false}
          branch={{
            depth,
            size: children.length,
            expanded: open,
            summary: tree.summaries.get(task.id),
            toggle: () => toggle(task.id, open),
            more: open ? children.length - shown.length : 0,
            showAll: () => toggle(task.id, false),
          }}
        />
        {open && <ul>{shown.map(child => row(child, depth + 1))}</ul>}
      </li>
    );
  };
  return (
    <>
      <ul className="task-outline" data-flat={tree.roots.length === tasks.length || undefined}>
        {tree.roots.filter(task => tree.unfinished.has(task.id)).map(task => row(task, 0))}
      </ul>
      <AddTask />
      {done.length > 0 && (
        <section className="task-group">
          <Disclosure label="Done" detail={String(done.length)} open={!view.folded.has("done")}
            onToggle={() => toggle("done", !view.folded.has("done"))} />
          {!view.folded.has("done") && <ul>{done.map(task => row(task, 0))}</ul>}
        </section>
      )}
    </>
  );
}

function TaskList({ project, view, onView }: ListProps) {
  const { tasks, asides } = project;
  const { grouping, folded } = view;
  const views = [
    { id: "overview", label: "Overview" },
    { id: "status", label: "Status" },
    { id: "milestone", label: "Milestones" },
  ] as const;
  const selected = views.find(view => view.id === grouping)!;
  const groups = grouping === "overview" ? [] :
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
        <h1 id="project-heading">Project</h1>
        {tasks.length > 0 && (
          <MenuTrigger>
            <Button className="text-button task-view" aria-label={`Project view: ${selected.label}`}>
              {selected.label}
              <ChevronDown size={14} aria-hidden="true" />
            </Button>
            <Popover className="menu-popover" placement="bottom end" offset={4}>
              <Menu className="menu" aria-label="Project view" selectionMode="single"
                selectedKeys={[grouping]}
                onAction={key => {
                  const option = views.find(view => view.id === key);
                  if (option) onView({ ...view, grouping: option.id });
                }}>
                {views.map(({ id, label }) => (
                  <MenuItem key={id} id={id} className="menu-item" textValue={label}>
                    <span>{label}</span>
                    {grouping === id && <Check size={14} aria-hidden="true" />}
                  </MenuItem>
                ))}
              </Menu>
            </Popover>
          </MenuTrigger>
        )}
      </header>
      {!tasks.length && (
        <p className="project-hint">
          <Button className="text-button task-contact" onPress={() => workspace.showProject("chat")}>
            Tell your chief of staff
          </Button>{" "}
          what you want to achieve, or add an item here.
        </p>
      )}
      {grouping === "overview" && <Overview project={project} view={view} onView={onView} />}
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
                    onView({ ...view, folded: next });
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
                  groupedByStatus={grouping === "status"}
                />
              ))}
            {open && group.add && <AddTask milestone={group.milestone} />}
          </section>
        );
      })}
      <ProjectUndo project={project} />
    </>
  );
}

function Prose({
  label,
  value,
  prompt,
  heading,
  multiline,
  autoFocus,
  onCancel,
  onSave,
}: {
  label: string;
  value: string | null;
  prompt?: string;
  heading?: boolean;
  multiline?: boolean;
  autoFocus?: boolean;
  onCancel?: () => void;
  onSave: (value: string | null) => void;
}) {
  const [draft, setDraft] = useState(value ?? "");
  const cancelled = useRef(false);
  useEffect(() => setDraft(value ?? ""), [value]);
  return (
    <span className="task-prose task-field" data-value={draft || prompt}>
      <textarea
        autoFocus={autoFocus}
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
          if (cancelled.current) onCancel?.();
          cancelled.current = false;
        }}
      />
    </span>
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
      <MessageComposer
        key={task.id}
        draftKey={`task:${task.id}`}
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
            Delete item
          </MenuItem>
        </Menu>
      </Popover>
    </MenuTrigger>
  );
}

function IssueFields({ task, update }: { task: ProjectTask; update: (patch: Patch) => void }) {
  const [editing, setEditing] = useState({ brief: false, doneWhen: false });
  const fields = [
    { key: "brief", label: "Brief", action: "Add context", prompt: "What should the agents know?" },
    { key: "doneWhen", label: "Done when", action: "Set completion criteria", prompt: "What would settle this?" },
  ] as const;
  const missing = fields.filter(field => !task[field.key] && !editing[field.key]);
  return (
    <>
      {fields.map(({ key, label, prompt }) => (task[key] || editing[key]) && (
        <section key={key} className="task-section">
          <h2>{label}</h2>
          <Prose
            multiline
            autoFocus={editing[key]}
            label={label}
            prompt={prompt}
            value={task[key]}
            onSave={value => update({ [key]: value })}
            onCancel={() => setEditing(current => ({ ...current, [key]: false }))}
          />
        </section>
      ))}
      {!!missing.length && (
        <div className="task-field-actions">
          {missing.map(({ key, action }) => (
            <Button key={key} className="text-button" onPress={() => setEditing(current => ({ ...current, [key]: true }))}>
              <Plus size={14} aria-hidden="true" />{action}
            </Button>
          ))}
        </div>
      )}
    </>
  );
}

function TaskPage({ task, project }: { task: ProjectTask; project: Project }) {
  const { tasks, topics, asides } = project;
  const [mode, setMode] = useState<"read" | "send-back" | "delete">("read");
  const update = (patch: Patch) => void act({ kind: "task-update", id: task.id, patch });
  const tree = projectTree(tasks);
  const order = tree.order;
  const path = tree.ancestors(task);
  const children = tree.children.get(task.id) ?? [];
  const position = order.findIndex(({ id }) => id === task.id);
  const later = new Set(dependents(tasks, task.id).map(({ id }) => id));
  const built = dependents(tasks, task.id).filter(({ status }) => status !== "todo").length;
  const { milestone, hours, due } = pickers(task, tasks, false);
  const [showSteps, setShowSteps] = useState(false);
  const [allChildren, setAllChildren] = useState(false);
  const visibleChildren = allChildren ? children : children.filter((child, index) =>
    index < 5 || tree.active.has(child.id) || tree.blocked.has(child.id) || child.locked);
  const named = (ids: string[], items: { id: string; title: string }[]) =>
    items.filter(({ id }) => ids.includes(id)).map(({ title }) => title).join(", ");
  const blockers = named(task.blockedBy, tasks);
  return (
    <article className="task-page" aria-label={task.title}>
      <nav aria-label="Item">
        <Button className="text-button" data-back onPress={() => workspace.showProject("tasks")}>
          <ArrowLeft size={14} aria-hidden="true" />
          Project
        </Button>
        <div className="task-path">
          {path.map(parent => (
            <Button key={parent.id} className="text-button"
              onPress={() => workspace.showProject("tasks", parent.id)}>
              <ChevronRight size={14} aria-hidden="true" />
              <span title={parent.title}>{parent.title}</span>
            </Button>
          ))}
        </div>
        <ItemLock task={task} />
        {[
          { label: "Previous item", target: order[position - 1], icon: ChevronUp, key: "previous" },
          { label: "Next item", target: order[position + 1], icon: ChevronDown, key: "next" },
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
          <Prose heading label="Item" value={task.title} onSave={(title) => title && update({ title })} />
        </h1>
        {task.result && (
          <section className="task-section task-result" data-review={task.status === "review" || undefined}>
            <h2>{isFinished(task) || task.status === "checking" ? "Result" : "Previous result"}</h2>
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
              <MessageComposer
                draftKey={`send-back:${task.id}`}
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
        <IssueFields task={task} update={update} />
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
        <section className="task-section task-children">
          {children.length > 0 && <h2>Sub-items</h2>}
          {visibleChildren.map(child => (
            <TaskRow key={child.id} task={child} tasks={tasks} asides={asides} showMilestone={false} />
          ))}
          {visibleChildren.length < children.length && (
            <Button className="text-button task-more" onPress={() => setAllChildren(true)}>
              Show {children.length - visibleChildren.length} more
            </Button>
          )}
          <AddTask parentId={task.id} />
        </section>
        <Activity task={task} asides={asides} />
      </div>
      <aside className="task-properties" aria-label="Properties">
        <StatusMenu task={task} onDelete={() => setMode("delete")} />
        {mode === "delete" && (
          <div className="task-delete" role="alertdialog" aria-label="Delete this item?">
            <p>Delete this item and its activity? This clears project undo history.{children.length > 0 && " Its sub-items will move up one level."}</p>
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
          label="Parent"
          shortcut="p"
          icon={CornerDownRight}
          prompt="Set parent"
          placeholder="Find a parent"
          empty="No matching items"
          value={path.at(-1)?.title ?? null}
          options={order.filter(item => item.id !== task.id &&
            !tree.ancestors(item).some(parent => parent.id === task.id))
            .map(({ id, title }) => ({ id, label: title }))}
          selected={task.parentId ? [task.parentId] : []}
          clear="Move to top level"
          onChange={([parentId]) => update({ parentId: parentId ?? null })}
        />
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
          placeholder="Find an item"
          empty="No other items match"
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

function useTaskKeys(project: Project, taskId: string | null): void {
  useEffect(() => {
    const handle = (event: KeyboardEvent) => {
      const target = event.target as HTMLElement;
      if (
        event.isComposing || event.defaultPrevented ||
        target.closest("input, textarea, [contenteditable], [role=dialog], [role=menu]")
      )
        return;
      const page = document.querySelector<HTMLElement>(".project-tasks");
      if (!page || document.querySelector("[role=dialog], [role=menu]")) return;
      const key = event.key.toLowerCase();
      if (event.metaKey || event.ctrlKey) return;
      const press = (selector: string, scope: Element = page) => {
        const element = scope.querySelector<HTMLElement>(selector);
        if (!element) return false;
        event.preventDefault();
        element.click();
        return true;
      };
      const row = target.closest(".task-row");
      if (row?.hasAttribute("data-depth")) {
        const id = row.getAttribute("data-task-id")!;
        const parentId = row.getAttribute("data-parent");
        const button = row.querySelector(".task-fold");
        if (event.altKey && (key === "arrowup" || key === "arrowdown")) {
          event.preventDefault();
          const siblings = project.tasks.filter(item => (item.parentId ?? "") === parentId);
          const index = siblings.findIndex(item => item.id === id);
          const next = index + (key === "arrowup" ? -1 : 1);
          if (siblings[next]) void act({ kind: "task-update", id, patch: {
            beforeId: siblings[next < index ? next : next + 1]?.id ?? null,
          } });
          return;
        }
        if (key === "arrowleft" || key === "arrowright") {
          event.preventDefault();
          const left = key === "arrowleft";
          if (button && (button.getAttribute("aria-expanded") === "true") === left)
            press(".task-fold", row);
          else if (!left && row.querySelector(".task-more")) press(".task-more", row);
          else if (left && parentId)
            page.querySelector<HTMLElement>(`[data-task-id="${parentId}"] .task-open`)?.focus();
          else if (!left)
            page.querySelector<HTMLElement>(`[data-parent="${id}"] .task-open`)?.focus();
          return;
        }
      }
      if (event.altKey) return;
      if (key === "l") {
        const id = row?.getAttribute("data-task-id") ?? taskId;
        const item = project.tasks.find(task => task.id === id);
        if (item && !event.repeat) {
          event.preventDefault();
          toggleLock(item);
        }
        return;
      }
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
  }, [project, taskId]);
}

export default function ProjectTasks({ project, taskId }: { project: Project; taskId: string | null }) {
  useTaskKeys(project, taskId);
  const [view, setView] = useState<ListView>({ grouping: "overview", folded: new Set(["done"]), expanded: new Set() });
  const task = project.tasks.find(({ id }) => id === taskId);
  const previous = useRef<string | null>(null);
  const scroll = useRef(0);
  useLayoutEffect(() => {
    const page = document.querySelector<HTMLElement>(".project-page");
    if (!page) return;
    if (taskId && !previous.current) scroll.current = page.scrollTop;
    page.scrollTop = taskId ? 0 : scroll.current;
    if (!taskId && previous.current) {
      page.querySelector<HTMLElement>(`[data-task-id="${previous.current}"] .task-open`)?.focus({ preventScroll: true });
    }
    previous.current = taskId;
  }, [taskId]);
  return (
    <div className="project-tasks">
      {task ? <TaskPage key={task.id} task={task} project={project} /> : <TaskList project={project} view={view} onView={setView} />}
    </div>
  );
}
