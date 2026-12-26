import { Button } from "react-aria-components";
import type { HumanProjectAction, ProjectAside } from "./project";
import { MessageComposer } from "./MessageComposer";
import { workspace } from "./window-workspace";

export function perform(action: HumanProjectAction): Promise<unknown> {
  return workspace.request({ kind: "project", action });
}

export function act(action: HumanProjectAction): Promise<unknown> {
  return perform(action).catch((error) => workspace.fail(error));
}

export function Aside({ aside, prompt = "Reply" }: { aside: ProjectAside; prompt?: string }) {
  return (
    <aside className="project-aside" aria-label={aside.kind} data-resolved={aside.resolved || undefined}>
      <header>
        <strong>{aside.kind === "note" ? "Your note" : aside.kind}</strong>
        {aside.resolved ? (
          <span>Resolved</span>
        ) : (
          <Button
            className="text-button"
            data-inknb-control={`project.resolve:${aside.id}`}
            onPress={() => void act({ kind: "aside-resolve", id: aside.id })}
          >
            Resolve
          </Button>
        )}
      </header>
      {aside.messages.map((message) => (
        <p key={message.id} data-author={message.author}>
          {message.text}
        </p>
      ))}
      {!aside.resolved && (
        <MessageComposer
          draftKey={`aside:${aside.id}`}
          label={prompt}
          action="Send"
          onSend={(text) => perform({ kind: "aside-reply", id: aside.id, text })}
        />
      )}
    </aside>
  );
}
