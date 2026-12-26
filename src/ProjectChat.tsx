import { useLayoutEffect, useRef, useState } from "react";
import { Button } from "react-aria-components";
import { awaitsHuman } from "./project";
import type { Project } from "./project";
import { Composer } from "./ProjectTasks";
import { perform } from "./ProjectAside";
import { AgentPicker, agentTitle } from "./ProjectAgents";
import { formatMoment } from "./dates";
import { workspace } from "./window-workspace";
import "./project-chat.css";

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

export default function ProjectChat({ project }: { project: Project }) {
  const [allMessages, setAllMessages] = useState(false);
  const [allItems, setAllItems] = useState(false);
  const end = useRef<HTMLDivElement>(null);
  const messages = allMessages ? project.chat : project.chat.slice(-recentMessages);
  const waiting = waitingItems(project);
  const [chosen, setChosen] = useState<string | null>(null);
  const { agents, chat } = project;
  const lastSent = chat.filter(({ author }) => author === "human").at(-1)?.to;
  const recipient =
    agents.find(({ id }) => id === chosen) ??
    agents.find(({ id }) => id === lastSent) ??
    agents.at(0);
  const heading = (index: number) => {
    const { author, agentId, to } = messages[index];
    if (author === "agent")
      return messages[index - 1]?.agentId === agentId ? null : agentTitle(agentId, agents);
    const previous = messages
      .slice(0, index)
      .filter((message) => message.author === "human")
      .at(-1);
    return to && previous && previous.to !== to ? `To ${agentTitle(to, agents)}` : null;
  };
  const last = project.chat.at(-1)?.id;
  useLayoutEffect(() => {
    const page = end.current?.closest(".project-page");
    if (page) page.scrollTop = page.scrollHeight;
  }, [last]);
  return (
    <div className="chat">
      <h1 id="project-heading">Chat</h1>
      {waiting.length > 0 && (
        <section className="chat-waiting" aria-labelledby="chat-waiting">
          <h2 id="chat-waiting">Waiting on you</h2>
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
      <section className="chat-conversation" aria-label="Conversation">
        {messages.length < project.chat.length && (
          <Button className="text-button" onPress={() => setAllMessages(true)}>
            Show earlier messages
          </Button>
        )}
        <div role="log">
          {messages.map((message, index) => (
            <article
              key={message.id}
              data-author={message.author}
              title={formatMoment(message.createdAt)}
            >
              {agents.length > 1 && heading(index) && <small>{heading(index)}</small>}
              <p>{message.text}</p>
            </article>
          ))}
        </div>
        <div className="chat-composer" ref={end}>
          <Composer
            label="Write a message"
            action="Send"
            recipient={
              recipient && (
                <AgentPicker agents={agents} selected={recipient} onChange={setChosen} />
              )
            }
            onSend={(text) =>
              perform({
                kind: "chat-send",
                id: crypto.randomUUID(),
                text,
                to: recipient?.id ?? null,
              })
            }
          />
        </div>
      </section>
    </div>
  );
}
