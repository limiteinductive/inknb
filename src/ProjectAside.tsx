import { Check } from "lucide-react";
import { Button } from "react-aria-components";
import IconButton from "./IconButton";
import type { HumanProjectAction, ProjectAgent, ProjectAside } from "./project";
import { MessageComposer } from "./MessageComposer";
import { workspace } from "./window-workspace";

export function perform(action: HumanProjectAction): Promise<unknown> {
  return workspace.request({ kind: "project", action });
}

export function act(action: HumanProjectAction): Promise<unknown> {
  return perform(action).catch((error) => workspace.fail(error));
}

export function Aside({ aside, author }: { aside: ProjectAside; author?: ProjectAgent }) {
  const resolve = () => void act({ kind: "aside-resolve", id: aside.id });
  if (aside.passage && !aside.passage.recipient) {
    return (
      <aside className="project-aside" data-layout="annotation" aria-label="Note">
        <p>{aside.messages[0].text}</p>
        {aside.resolved ? (
          <span>Resolved</span>
        ) : (
          <div>
            {author && (
              <Button className="text-button" onPress={() =>
                void act({ kind: "aside-ask", id: aside.id, recipient: author.id })}>
                Ask {author.name}
              </Button>
            )}
            <IconButton icon={Check} appearance="glyph" label="Resolve note"
              agentControl={`project.resolve:${aside.id}`} onPress={resolve} />
          </div>
        )}
      </aside>
    );
  }
  const waiting = aside.passage?.recipient && !aside.passage.archived && aside.messages.at(-1)?.author === "human";
  const title = aside.passage
    ? !author ? "Author unavailable" : waiting && !aside.resolved ? `Waiting for ${author.name}` : author.name
    : aside.kind === "note" ? "Your note" : aside.kind;
  return (
    <aside className="project-aside" aria-label={aside.kind} data-resolved={aside.resolved || undefined}>
      <header>
        <strong>{title}</strong>
        {aside.resolved ? (
          <span>Resolved</span>
        ) : (
          <Button
            className="text-button"
            data-inknb-control={`project.resolve:${aside.id}`}
            onPress={resolve}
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
      {!aside.resolved && (!aside.passage || author) && (
        <MessageComposer
          draftKey={`aside:${aside.id}`}
          label="Reply"
          action="Send"
          onSend={(text) => perform({ kind: "aside-reply", id: aside.id, text })}
        />
      )}
    </aside>
  );
}
