import { useLayoutEffect, useMemo, useRef, useState } from "react";
import { invoke } from "@tauri-apps/api/core";
import { Button } from "react-aria-components";
import { awaitsHuman } from "./project";
import type { Project } from "./project";
import { MessageComposer } from "./MessageComposer";
import { perform } from "./ProjectAside";
import { CommentList, CommentableText } from "./ChatComments";
import type { CommentDraft } from "./ChatComments";
import { AgentPicker, ProviderMark, agentTitle } from "./ProjectAgents";
import { formatMoment } from "./dates";
import { openItem } from "./project-links";
import { renderMarkdown } from "./markdown";
import "./agent-response.css";
import { workspace } from "./window-workspace";
import "./project-chat.css";

const recentMessages = 30;
const firstItems = 6;
const noDrafts: CommentDraft[] = [];
const savedDrafts = new Map<string, CommentDraft[]>();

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

const numberedName = /(\p{Lu}\p{L}*) (?=\d)/gu;

function AgentText({ text, project }: { text: string; project: Project }) {
  const html = useMemo(
    () => renderMarkdown(text.replace(numberedName, "$1\u00a0")).html,
    [text],
  );
  return (
    <div
      className="response-content"
      onClick={(event) => {
        const link = event.target instanceof Element && event.target.closest("a");
        if (!link) return;
        event.preventDefault();
        if (!window.getSelection()?.isCollapsed) return;
        const reference = link.getAttribute("href") ?? "";
        void openItem(reference, project)
          .then((opened) => opened || invoke("open_reference", { documentPath: null, reference }))
          .catch((error) => workspace.fail(error));
      }}
      dangerouslySetInnerHTML={{ __html: html }}
    />
  );
}

export default function ProjectChat({ project, spaceId }: { project: Project; spaceId: string }) {
  const [drafts, setDrafts] = useState(savedDrafts.get(spaceId) ?? noDrafts);
  const saveDrafts = (next: CommentDraft[]) => {
    savedDrafts.set(spaceId, next);
    setDrafts(next);
  };
  const draftsByMessage = useMemo(
    () => new Map(project.chat.map(({ id }) => [id, drafts.filter((draft) => draft.messageId === id)])),
    [drafts, project.chat],
  );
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
    return agents.length > 1 && to && previous && previous.to !== to ? `To ${agentTitle(to, agents)}` : null;
  };
  const last = project.chat.at(-1)?.id;
  useLayoutEffect(() => {
    const page = end.current?.closest(".project-page");
    if (page) page.scrollTop = page.scrollHeight;
  }, [last]);
  return (
    <div className="chat" data-empty={chat.length === 0 || undefined}>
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
              title={
                message.author === "human" ? formatMoment(message.createdAt) : undefined
              }
            >
              {heading(index) && (
                <small
                  title={message.author === "agent" ? formatMoment(message.createdAt) : undefined}
                >
                  {message.agentId && <ProviderMark agentId={message.agentId} />}
                  {heading(index)}
                </small>
              )}
              {message.author === "agent" ? (
                <CommentableText
                  messageId={message.id}
                  drafts={draftsByMessage.get(message.id) ?? noDrafts}
                  onComment={(draft) => {
                    saveDrafts([...drafts, draft]);
                    if (agents.some(({ id }) => id === message.agentId))
                      setChosen(message.agentId);
                  }}
                >
                  <AgentText text={message.text} project={project} />
                  {message.question && <p className="chat-question">
                      {message.question.replace(numberedName, "$1\u00a0")}
                    </p>}
                </CommentableText>
              ) : (
                <div className="chat-message">
                  {message.comments.length > 0 && <CommentList comments={message.comments} />}
                  {message.text && <p>{message.text}</p>}
                </div>
              )}
            </article>
          ))}
        </div>
        {chat.length === 0 && <h2>Start a conversation</h2>}
        <div className="chat-composer" ref={end}>
          {drafts.length > 0 && (
            <CommentList
              comments={drafts}
              onRemove={({ id }) => saveDrafts(drafts.filter((draft) => draft.id !== id))}
            />
          )}
          <MessageComposer
            autoFocus
            draftKey={`chat:${spaceId}`}
            ready={drafts.length > 0}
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
                comments: drafts.map(({ messageId, quote, text }) => ({ messageId, quote, text })),
                to: recipient?.id ?? null,
              }).then(() => saveDrafts(noDrafts))
            }
          />
        </div>
      </section>
    </div>
  );
}
