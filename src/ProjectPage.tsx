import { useSyncExternalStore } from "react";
import { Button } from "react-aria-components";
import { BookOpenCheck, ListChecks, MessageCircle } from "lucide-react";
import { awaitsAnswer, awaitsHuman } from "./project";
import type { Project, ProjectAside } from "./project";
import { Aside } from "./ProjectAside";
import ProjectChat from "./ProjectChat";
import ProjectTasks from "./ProjectTasks";
import { workspace } from "./window-workspace";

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
          <li key={topic.id} id={`topic-${topic.id}`}>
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
  return { project, spaceId: state.spaceId, page: state.projectPage, taskId: state.projectTaskId, open: state.activeId === null };
}

export default function ProjectPage() {
  const { project, spaceId, page, taskId } = useProject();
  if (!project || !spaceId) return null;
  return (
    <main
      className="project-page"
      aria-labelledby="project-heading"
      data-inknb-control="project.page"
      data-inknb-scroll="true"
    >
      <div className="project-content" data-page={page}>
        {page === "chat" ? (
          <ProjectChat key={spaceId} spaceId={spaceId} project={project} />
        ) : page === "tasks" ? (
          <ProjectTasks project={project} taskId={taskId} />
        ) : (
          <>
            <h1 id="project-heading">Understanding</h1>
            <Understanding project={project} />
          </>
        )}
      </div>
    </main>
  );
}

export function ProjectLinks({ onNavigate }: { onNavigate?: () => void }) {
  const { project, page: current, open } = useProject();
  return (
    <nav aria-label="Project">
      {([
        { page: "chat", label: "Chat", icon: MessageCircle },
        { page: "tasks", label: "Tasks", icon: ListChecks },
        { page: "understanding", label: "Understanding", icon: BookOpenCheck },
      ] as const).map(({ page, label, icon: Icon }) => {
        const selected = open && current === page;
        const targets = new Set(
          page === "chat"
            ? []
            : project?.[page === "tasks" ? "tasks" : "topics"].map(({ id }) => id),
        );
        const waiting =
          (project?.asides.filter(
            (aside) => awaitsHuman(aside) && targets.has(aside.targetId),
          ).length ?? 0) +
          (page === "tasks"
            ? (project?.tasks.filter((task) => task.status === "review")
                .length ?? 0)
            : 0) +
          (page === "chat" && project && awaitsAnswer(project) ? 1 : 0);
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
