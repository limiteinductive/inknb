import { Button } from "react-aria-components";
import type { Project } from "./project";
import { act } from "./ProjectAside";

export function ProjectUndo({ project }: { project: Project }) {
  const change = project.structureUndo.at(-1);
  if (!change) return null;
  return (
    <div className="project-undo" role="status">
      <span title={change.summary}>{change.summary}</span>
      <Button
        className="text-button"
        aria-label="Undo project change"
        onPress={() => void act({ kind: "project-undo", revision: project.structureRevision })}
      >
        Undo
      </Button>
    </div>
  );
}
