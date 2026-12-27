import { Fragment, useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import { invoke } from "@tauri-apps/api/core";
import { Button } from "react-aria-components";
import { BookOpenCheck, ChevronDown, ListChecks } from "lucide-react";
import { awaitsHuman, pendingChat } from "./project";
import type { Project } from "./project";
import { clearCommands } from "./composer-command";
import { MessageComposer } from "./MessageComposer";
import { act, perform } from "./ProjectAside";
import { CommentList, CommentableText } from "./ChatComments";
import { AgentPicker, ProviderMark, agentTitle } from "./ProjectAgents";
import { formatAge, formatMoment } from "./dates";
import { openItem } from "./project-links";
import { renderMarkdown } from "./markdown";
import "./agent-response.css";
import { workspace } from "./window-workspace";
import { ProjectUndo } from "./ProjectUndo";
import "./project-chat.css";

const recentMessages = 30;
const firstItems = 6;

function waitingItems(project: Project) {
  const { tasks, topics, asides } = project;
  const asking = new Set(asides.filter(awaitsHuman).map(({ targetId }) => targetId));
  return [
    ...tasks
      .filter((task) => task.status === "review" || asking.has(task.id))
      .map(({ id, title, status }) => ({
        id,
        title,
        icon: ListChecks,
        reason: status === "review" ? "Result to review" : "Needs your reply",
        open: () => workspace.showProject("tasks", id),
      })),
    ...topics
      .filter(({ id }) => asking.has(id))
      .map(({ id, title }) => ({
        id,
        title,
        icon: BookOpenCheck,
        reason: "Needs your reply",
        open: () => workspace.showProject("understanding", id),
      })),
  ];
}

function Todo({ todo, project }: { todo: Project["todos"][number]; project: Project }) {
  const { id, text, link, done } = todo;
  return (
    <li className="chat-todo" data-done={done || undefined}>
      <Button
        className="task-toggle"
        aria-label={`${done ? "Reopen" : "Mark done"}: ${text}`}
        onPress={() => void act({ kind: "todo-done", id, done: !done })}
      >
        <svg
          className="task-status"
          data-status={done ? "done" : "todo"}
          viewBox="0 0 16 16"
          aria-hidden="true"
        >
          <circle cx="8" cy="8" r="6.25" />
          {done && <path d="M5 8.2 7.2 10.3 11 6" />}
        </svg>
      </Button>
      {link ? (
        <Button
          className="chat-todo-link"
          onPress={() => void openItem(link, project).catch((error) => workspace.fail(error))}
        >
          {text}
        </Button>
      ) : (
        <span>{text}</span>
      )}
    </li>
  );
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

function MessageStatus({ message, agents }: { message: Project["chat"][number] } & Pick<Project, "agents">) {
  const [now, setNow] = useState(Date.now);
  const agent = agents.find(({ id }) => id === message.to);
  const hasAgent = Boolean(agent);
  const since = message.pickedUpAt ?? message.createdAt;
  const seconds = Math.max(0, Math.floor((now - Date.parse(since)) / 1000));
  const interval = seconds < 60 ? 1000 : 30_000;
  useEffect(() => {
    if (!hasAgent) return;
    const timer = window.setInterval(() => setNow(Date.now()), interval);
    return () => window.clearInterval(timer);
  }, [interval, hasAgent]);
  let label = agents.length ? "Waiting for a reply" : "Saved here. No agent has joined yet.";
  if (message.to && !agent) label = "Saved here. The recipient has left the workspace.";
  if (agent) {
    label = message.pickedUpAt
      ? `${agent.name} picked up your message`
      : `Waiting for ${agent.name} to pick up your message`;
  }
  return (
    <small className="chat-status">
      <span role="status">{label}</span>
      {agent && <time dateTime={since} title={formatMoment(since)} aria-hidden="true">
        {seconds < 60 ? `${seconds}s` : formatAge(since)}{message.pickedUpAt && seconds < 604800 ? " ago" : ""}
      </time>}
    </small>
  );
}

export default function ProjectChat({ project, spaceId }: { project: Project; spaceId: string }) {
  const [allMessages, setAllMessages] = useState(false);
  const [history, setHistory] = useState(false);
  const reset = project.chatReset;
  const coordinator = project.agents.find(agent => agent.role.toLowerCase() === "coordinator");
  const [chosen, setChosen] = useState<string | null>(null);
  const resetChat = async () => {
    if (!coordinator) return;
    await perform({ kind: "chat-clear", id: crypto.randomUUID(), agentId: coordinator.id });
    setChosen(coordinator.id);
    setHistory(false);
    setAllMessages(false);
  };
  const [allItems, setAllItems] = useState(false);
  const end = useRef<HTMLDivElement>(null);
  const earlier = project.earlierChat ?? [];
  const sourceIds = new Set([...earlier, ...project.chat].filter(m => m.author === "agent").map(m => m.id));
  const legacy = [...earlier, ...project.chat].flatMap(m => m.comments);
  const visible = history ? [...earlier, ...project.chat]
    : allMessages ? project.chat : project.chat.slice(-recentMessages);
  const messages = visible.filter(m => m.author === "agent" || m.text || m.comments.some(c => !sourceIds.has(c.messageId)));
  const waiting = waitingItems(project);
  const { agents, chat } = project;
  const pending = pendingChat(chat);
  const todos = project.todos.filter(todo => todo.link !== "inknb://boundary");
  const openTodos = todos.filter(todo => !todo.done).length;
  const lastSent = chat.filter(({ author }) => author === "human").at(-1)?.to;
  const recipient =
    agents.find(({ id }) => id === chosen) ??
    agents.find(({ id }) => id === lastSent) ??
    coordinator ?? agents.at(0);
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
  const latest = chat.at(-1);
  const follow = useRef(true);
  const showLatest = () => {
    const page = end.current?.closest(".project-page");
    if (page) page.scrollTop = page.scrollHeight;
  };
  useLayoutEffect(() => {
    const composer = end.current;
    const page = composer?.closest(".project-page");
    if (!composer || !page) return;
    const track = () => {
      follow.current = page.scrollHeight - page.scrollTop - page.clientHeight <= 8;
    };
    const observer = new ResizeObserver(() => {
      if (follow.current) showLatest();
    });
    observer.observe(page);
    observer.observe(composer);
    page.addEventListener("scroll", track);
    return () => {
      observer.disconnect();
      page.removeEventListener("scroll", track);
    };
  }, []);
  useLayoutEffect(() => {
    if (follow.current || latest?.author === "human") showLatest();
  }, [latest?.id, reset?.status]);
  return (
    <div className="chat" data-empty={messages.length === 0 || undefined}>
      <h1 id="project-heading">Chief of staff</h1>
      <section className="chat-conversation" aria-label="Conversation">
        {earlier.length > 0 && (
          <Button className="text-button" aria-expanded={history} onPress={() => setHistory(!history)}>
            {history ? "Hide previous conversation" : "Show previous conversation"}
          </Button>
        )}
        {visible.length < project.chat.length && (
          <Button className="text-button" onPress={() => setAllMessages(true)}>
            Show earlier messages
          </Button>
        )}
        <div role="log">
          {messages.map((message, index) => (
            <Fragment key={message.id}>
              {history && message === project.chat[0] && <div className="session-break">New session</div>}
              <article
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
                    author={agents.find(agent => agent.id === message.agentId)}
                    asides={project.asides.filter(aside => aside.passage && aside.targetId === message.id)}
                    legacy={legacy.filter(comment => comment.messageId === message.id)}
                  >
                    <AgentText text={message.text} project={project} />
                    {message.question && <p className="chat-question">
                        {message.question.replace(numberedName, "$1\u00a0")}
                      </p>}
                  </CommentableText>
                ) : (
                  <div className="chat-message">
                    {message.comments.length > 0 && <CommentList comments={message.comments.filter(c => !sourceIds.has(c.messageId))} />}
                    {message.text && <p>{message.text}</p>}
                  </div>
                )}
                {pending.get(message.to) === message && <MessageStatus message={message} agents={agents} />}
              </article>
            </Fragment>
          ))}
        </div>
        {messages.length === 0 && !reset && <h2>Start a conversation</h2>}
        {waiting.length + todos.length > 0 && (
          <details
            className="chat-waiting"
            onToggle={(event) => {
              if (event.currentTarget.open) showLatest();
            }}
          >
            <summary>
              {waiting.length ? "Waiting on you" : openTodos === 0 ? "Completed to-dos" :
                openTodos === 1 ? "1 to-do" : `${openTodos} to-dos`}
              <ChevronDown size={14} strokeWidth={1.6} aria-hidden="true" />
            </summary>
            <div>
              <ul>
                {todos.map((todo) => (
                  <Todo key={todo.id} todo={todo} project={project} />
                ))}
                {(allItems ? waiting : waiting.slice(0, firstItems)).map((item) => (
                  <li key={item.id}>
                    <Button className="chat-waiting-item" onPress={item.open}>
                      <item.icon size={16} strokeWidth={1.5} aria-hidden="true" />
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
            </div>
          </details>
        )}
        <ProjectUndo project={project} />
        <div className="chat-composer" ref={end}>
          {reset && (reset.status !== "started" || !chat.length) && (
            <p role="status" className="session-status">
              {reset.status === "started" ? "New session" :
                reset.status === "pending" ? "Waiting for the coordinator to start a fresh session…" :
                "Couldn’t start a fresh session. Try /clear again."}
            </p>
          )}
          <MessageComposer
            autoFocus
            draftKey={`chat:${spaceId}`}
            command={{
              names: clearCommands,
              description: coordinator
                ? `Start a fresh session with ${coordinator.name}. Keep your project, lessons and chat history.`
                : "No coordinator has joined this workspace",
              disabled: !coordinator,
              run: resetChat,
            }}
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
