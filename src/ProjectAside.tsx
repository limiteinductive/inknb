import { useState } from "react";
import { Button } from "react-aria-components";
import type { HumanProjectAction, ProjectAside } from "./project";
import { workspace } from "./window-workspace";

export function perform(action: HumanProjectAction): Promise<unknown> {
  return workspace.request({ kind: "project", action });
}

export function act(action: HumanProjectAction): Promise<unknown> {
  return perform(action).catch((error) => workspace.fail(error));
}

export function Aside({ aside }: { aside: ProjectAside }) {
  const [reply, setReply] = useState("");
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
          void perform({ kind: "aside-reply", id: aside.id, text })
            .then(() => setReply(""))
            .catch((error) => workspace.fail(error));
        }}
      />
      )}
    </aside>
  );
}
