import { useLayoutEffect, useRef, useState } from "react";
import { Button } from "react-aria-components";
import { awaitsHuman } from "./project";
import type { Project } from "./project";
import { Composer } from "./ProjectTasks";
import { perform } from "./ProjectAside";
import { formatMoment } from "./dates";
import { workspace } from "./window-workspace";
import "./project-chief.css";

const recentMessages = 30;
const firstItems = 6;

function waitingItems({ tasks, topics, asides }: Project) {
  const asking = new Set(asides.filter(awaitsHuman).map(({ targetId }) => targetId));
  return [
    ...tasks
      .filter((task) => task.status === "review" || asking.has(task.id))
      .map(({ id, title, status }) => ({
        id,
        title,
        reason: status === "review" ? "Result to review" : "Needs your reply",
        open: () => workspace.showProject("tasks", id),
      })),
    ...topics
      .filter(({ id }) => asking.has(id))
      .map(({ id, title }) => ({
        id,
        title,
        reason: "Needs your reply",
        open: () => workspace.showProject("understanding"),
      })),
  ];
}

export default function ProjectChief({ project }: { project: Project }) {
  const [allMessages, setAllMessages] = useState(false);
  const [allItems, setAllItems] = useState(false);
  const end = useRef<HTMLDivElement>(null);
  const messages = allMessages ? project.chat : project.chat.slice(-recentMessages);
  const waiting = waitingItems(project);
  const last = project.chat.at(-1)?.id;
  useLayoutEffect(() => {
    const page = end.current?.closest(".project-page");
    if (page) page.scrollTop = page.scrollHeight;
  }, [last]);
  return (
    <div className="chief">
      <h1 id="project-heading">Chief of staff</h1>
      {waiting.length > 0 && (
        <section className="chief-waiting" aria-labelledby="chief-waiting">
          <h2 id="chief-waiting">Waiting on you</h2>
          <ul>
            {(allItems ? waiting : waiting.slice(0, firstItems)).map((item) => (
              <li key={item.id}>
                <Button onPress={item.open}>
                  <span>{item.title}</span>
                  <small>{item.reason}</small>
                </Button>
              </li>
            ))}
          </ul>
          {waiting.length > firstItems && !allItems && (
            <Button className="text-button" onPress={() => setAllItems(true)}>
              Show all {waiting.length}
            </Button>
          )}
        </section>
      )}
      <section className="chief-conversation" aria-label="Conversation">
        {messages.length < project.chat.length && (
          <Button className="text-button" onPress={() => setAllMessages(true)}>
            Show earlier messages
          </Button>
        )}
        <div role="log">
          {messages.map((message) => (
            <p
              key={message.id}
              data-author={message.author}
              title={formatMoment(message.createdAt)}
            >
              {message.text}
            </p>
          ))}
        </div>
        <div className="chief-composer" ref={end}>
          <Composer
            label="Write to your chief of staff"
            action="Send"
            onSend={(text) => perform({ kind: "chat-send", id: crypto.randomUUID(), text })}
          />
        </div>
      </section>
    </div>
  );
}
