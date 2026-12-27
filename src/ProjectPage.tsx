import { useSyncExternalStore } from "react";
import { Button } from "react-aria-components";
import { BookOpenCheck, ListChecks, MessageCircle } from "lucide-react";
import { awaitsAnswer, awaitsHuman } from "./project";
import ProjectChat from "./ProjectChat";
import ProjectTasks from "./ProjectTasks";
import ProjectUnderstanding from "./ProjectUnderstanding";
import { workspace } from "./window-workspace";

function useProject() {
  const state = useSyncExternalStore(
    workspace.subscribe,
    workspace.getSnapshot,
  );
  const project = state.spaceRegistry?.spaces.find(
    (space) => space.id === state.spaceId,
  )?.project;
  return { project, spaceId: state.spaceId, page: state.projectPage, itemId: state.projectItemId, open: state.activeId === null };
}

export default function ProjectPage() {
  const { project, spaceId, page, itemId } = useProject();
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
          <ProjectTasks key={spaceId} project={project} taskId={itemId} />
        ) : (
          <ProjectUnderstanding key={spaceId} project={project} topicId={itemId} />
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
        { page: "chat", label: "Chief of staff", icon: MessageCircle },
        { page: "tasks", label: "Project", icon: ListChecks },
        { page: "understanding", label: "Understanding", icon: BookOpenCheck },
      ] as const).map(({ page, label, icon: Icon }) => {
        const selected = open && current === page;
        const items = project?.[page === "tasks" ? "tasks" : "topics"] ?? [];
        const waiting = !project
          ? 0
          : page === "chat"
            ? Number(awaitsAnswer(project)) + project.todos.filter(({ done, link }) => !done && link !== "inknb://boundary").length
            : (page === "tasks"
                ? project.tasks.filter(({ status }) => status === "review").length
                : 0) +
              project.asides.filter(
                (aside) => awaitsHuman(aside) && items.some(({ id }) => id === aside.targetId),
              ).length;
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
