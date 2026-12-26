import { useSyncExternalStore, useState } from "react";
import type { KeyboardEvent } from "react";
import { Button, Checkbox } from "react-aria-components";
import { Check, ListChecks } from "lucide-react";
import IconButton from "./IconButton";
import type { HumanProjectAction, ProjectAside, ProjectTask } from "./project";
import { workspace } from "./window-workspace";

function act(action: HumanProjectAction): Promise<void> {
  return workspace
    .request({ kind: "project", action })
    .then(() => undefined)
    .catch((error) => workspace.fail(error));
}

function finishOnEnter(event: KeyboardEvent<HTMLInputElement>): void {
  if (event.nativeEvent.isComposing) return;
  if (event.key === "Escape")
    event.currentTarget.value = event.currentTarget.defaultValue;
  if (event.key === "Enter" || event.key === "Escape")
    event.currentTarget.blur();
}

function TaskRow({ task }: { task: ProjectTask }) {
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
      <input
        key={`title:${task.title}`}
        className="project-field project-title"
        aria-label="Task"
        defaultValue={task.title}
        data-done={task.done || undefined}
        onKeyDown={finishOnEnter}
        onBlur={(event) => {
          const title = event.currentTarget.value.trim();
          if (title === task.title) return;
          void act(
            title
              ? { kind: "task-update", id: task.id, patch: { title } }
              : { kind: "task-remove", id: task.id },
          );
        }}
      />
      <input
        key={`hours:${task.hours}`}
        className="project-field project-boxed project-hours"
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
      <input
        key={`due:${task.due}`}
        className="project-field project-boxed project-due"
        aria-label={`Due: ${task.title}`}
        type="date"
        defaultValue={task.due ?? ""}
        data-empty={!task.due || undefined}
        onKeyDown={finishOnEnter}
        onBlur={(event) => {
          const due = event.currentTarget.value || null;
          if (due !== task.due)
            void act({ kind: "task-update", id: task.id, patch: { due } });
        }}
      />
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
        className="project-field project-boxed"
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

export default function ProjectPage() {
  const state = useSyncExternalStore(
    workspace.subscribe,
    workspace.getSnapshot,
  );
  const space = state.spaceRegistry?.spaces.find(
    (space) => space.id === state.spaceId,
  );
  if (!space) return null;
  const { tasks, topics, asides } = space.project;
  const asidesFor = (identity: string) =>
    asides
      .filter((aside) => aside.targetId === identity && !aside.resolved)
      .map((aside) => <Aside key={aside.id} aside={aside} />);
  return (
    <main
      className="project-page"
      aria-label={`${space.title} workspace`}
      data-inknb-control="project.page"
      data-inknb-scroll="true"
    >
      <div
        className="project-content"
        data-asides={asides.some((aside) => !aside.resolved) || undefined}
      >
        <h1>{space.title}</h1>
        <ul aria-label="Plan">
          {tasks.length > 0 && (
            <li className="project-columns" aria-hidden="true">
              <div className="project-row">
                <span />
                <span>My hours</span>
                <span>Due</span>
              </div>
            </li>
          )}
          {tasks.map((task) => (
            <li key={task.id}>
              <div className="project-row">
                <TaskRow task={task} />
              </div>
              <div className="project-asides">{asidesFor(task.id)}</div>
            </li>
          ))}
          <li>
            <div className="project-row">
              <input
                className="project-field project-title project-new"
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
            </div>
          </li>
        </ul>
        {topics.length > 0 && (
          <ul aria-label="Topic levels">
            {topics.map((topic) => (
              <li key={topic.id}>
                <div className="project-row">
                  <span className="project-topic">{topic.title}</span>
                  <span className="project-level" aria-hidden="true">
                    {[1, 2, 3, 4, 5].map((step) => (
                      <i
                        key={step}
                        data-reached={step <= (topic.level ?? 0) || undefined}
                      />
                    ))}
                  </span>
                  <span className="project-value">
                    {topic.level === null
                      ? "not checked"
                      : `level ${topic.level}`}
                  </span>
                </div>
                <div className="project-asides">{asidesFor(topic.id)}</div>
              </li>
            ))}
          </ul>
        )}
      </div>
    </main>
  );
}

export function ProjectLink({ onNavigate }: { onNavigate?: () => void }) {
  const state = useSyncExternalStore(
    workspace.subscribe,
    workspace.getSnapshot,
  );
  return (
    <Button
      className="project-link"
      data-selected={state.activeId === null || undefined}
      aria-current={state.activeId === null ? "page" : undefined}
      data-inknb-control="project.open"
      onPress={() => {
        workspace.showProject();
        onNavigate?.();
      }}
    >
      <span className="document-symbol" aria-hidden="true">
        <ListChecks size={15} strokeWidth={1.5} />
      </span>
      <span>Workspace</span>
    </Button>
  );
}
