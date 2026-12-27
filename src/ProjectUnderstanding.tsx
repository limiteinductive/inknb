import { useState } from "react";
import { Button, Menu, MenuItem, MenuTrigger, Popover } from "react-aria-components";
import { ArrowLeft, BookOpenCheck, Check, ChevronDown } from "lucide-react";
import { awaitsHuman } from "./project";
import type { Project } from "./project";
import { MessageComposer } from "./MessageComposer";
import { Aside, perform } from "./ProjectAside";
import { workspace } from "./window-workspace";
import "./project-understanding.css";

type Topic = Project["topics"][number];

const levels = [
  "Unaware",
  "Heard of it",
  "Can follow",
  "Can do with help",
  "Can do alone",
  "Knows edge cases",
];
const requests = [
  { label: "Ask an easier question", text: "Easier" },
  { label: "Ask a harder question", text: "Harder" },
  { label: "Explain the answer", text: "Just tell me" },
];
const recentMessages = 3;
const sentences = new Intl.Segmenter("en", { granularity: "sentence" });

function splitQuestion(text: string): { setup: string; question: string } {
  const last = [...sentences.segment(text)].at(-1);
  if (!last?.segment.trim().endsWith("?")) return { setup: text, question: "" };
  return { setup: text.slice(0, last.index).trim(), question: last.segment.trim() };
}

function answer(topicId: string, text: string): Promise<unknown> {
  return perform({ kind: "lesson-answer", id: crypto.randomUUID(), topicId, text });
}

function TopicPicker({ topics, asides, current }: Pick<Project, "topics" | "asides"> & { current?: Topic }) {
  const waiting = new Set(asides.filter(awaitsHuman).map(aside => aside.targetId));
  const needsReply = topics.some(topic => waiting.has(topic.id));
  return (
    <MenuTrigger>
      <Button className="text-button topic-picker" aria-label={[current ? `Topics, current lesson: ${current.title}` : "Topics", needsReply && "Needs reply"].filter(Boolean).join(", ")}>
        <BookOpenCheck size={15} aria-hidden="true" />
        <span>{current?.title ?? "Topics"}</span>
        <ChevronDown size={14} aria-hidden="true" />
        {needsReply && (
          <span className="topic-indicator" aria-hidden="true" />
        )}
      </Button>
      <Popover className="menu-popover" placement="bottom start" offset={4}>
        <Menu
          className="menu"
          aria-label="Topics"
          onAction={id => workspace.showProject("understanding", String(id))}
        >
          {topics.map(topic => (
            <MenuItem key={topic.id} id={topic.id} textValue={topic.title} className="menu-item topic-option"
              data-inknb-control={`project.topic:${topic.id}`}>
              <span>{topic.title}</span>
              {waiting.has(topic.id) ? <small>Needs reply</small> :
                topic.level !== null && <small>{levels[topic.level]}</small>}
              {topic.id === current?.id && <Check size={14} aria-label="Current lesson" />}
            </MenuItem>
          ))}
        </Menu>
      </Popover>
    </MenuTrigger>
  );
}

function QuestionOptions({ topicId }: { topicId: string }) {
  const [sending, setSending] = useState(false);
  return (
    <MenuTrigger>
      <Button className="text-button" isDisabled={sending}>
        Adjust question <ChevronDown size={14} aria-hidden="true" />
      </Button>
      <Popover className="menu-popover" placement="bottom end" offset={4}>
        <Menu className="menu" aria-label="Ask the tutor" onAction={key => {
          setSending(true);
          void answer(topicId, String(key))
            .catch(error => workspace.fail(error))
            .finally(() => setSending(false));
        }}>
          {requests.map(({ label, text }) => (
            <MenuItem key={text} id={text} className="menu-item">{label}</MenuItem>
          ))}
        </Menu>
      </Popover>
    </MenuTrigger>
  );
}

function Lesson({ lesson, topics, asides }: Pick<Project, "lesson" | "topics" | "asides">) {
  const [all, setAll] = useState(false);
  const last = lesson.at(-1);
  const current = topics.find(topic => topic.id === last?.topicId);
  if (!last || !current)
    return (
      <>
        <h1 id="project-heading">Understanding</h1>
        <p className="project-hint">Choose a topic to start a lesson.</p>
        <TopicPicker topics={topics} asides={asides} />
      </>
    );
  const asked = last.author === "agent";
  return (
    <section className="lesson" aria-label="Lesson">
      <header className="lesson-toolbar">
        <h1 id="project-heading">
          <TopicPicker topics={topics} asides={asides} current={current} />
        </h1>
        {asked && <QuestionOptions topicId={last.topicId} />}
      </header>
      {lesson.length > recentMessages && !all && (
        <Button className="text-button" onPress={() => setAll(true)}>
          Show earlier messages
        </Button>
      )}
      {(all ? lesson : lesson.slice(-recentMessages)).map((message) => {
        if (message !== last || !asked)
          return (
            <p key={message.id} data-author={message.author}>
              {message.text}
            </p>
          );
        const { setup, question } = splitQuestion(message.text);
        return (
          <div key={message.id} aria-live="polite">
            {setup && <p>{setup}</p>}
            {question && <h2>{question}</h2>}
          </div>
        );
      })}
      <MessageComposer
        key={last.topicId}
        draftKey={`lesson:${last.topicId}`}
        label={asked ? "Your answer" : "Add to your answer"}
        action="Send"
        onSend={(text) => answer(last.topicId, text)}
      />
      {!asked && <p className="project-hint" role="status">Waiting for the next question</p>}
    </section>
  );
}

function TopicDetail({ topic, asides, active }: { topic: Topic; active: boolean } & Pick<Project, "asides">) {
  const [sending, setSending] = useState(false);
  return (
    <section className="lesson" aria-labelledby="project-heading">
      <Button className="text-button" onPress={() => workspace.showProject("understanding")}>
        <ArrowLeft size={14} aria-hidden="true" />
        Back to Understanding
      </Button>
      <div>
        <h1 id="project-heading">{topic.title}</h1>
        <p className="project-hint">{topic.level === null ? "Not assessed yet" : levels[topic.level]}</p>
      </div>
      {topic.reason && <p>{topic.reason}</p>}
      {!active && (
        <Button className="task-button" isDisabled={sending} onPress={() => {
          setSending(true);
          void answer(topic.id, `Let's work on ${topic.title}.`)
            .then(() => workspace.showProject("understanding"))
            .catch(error => workspace.fail(error))
            .finally(() => setSending(false));
        }}>
          {sending ? "Requesting question…" : "Ask for a question on this topic"}
        </Button>
      )}
      {asides
        .filter((aside) => aside.targetId === topic.id && !aside.resolved)
        .map((aside) => (
          <Aside key={aside.id} aside={aside} />
        ))}
    </section>
  );
}

export default function ProjectUnderstanding({
  project: { topics, asides, lesson },
  topicId,
}: {
  project: Project;
  topicId: string | null;
}) {
  const chosen = topics.find(({ id }) => id === topicId);
  const active = lesson.at(-1)?.topicId;
  return (
    <div className="understanding">
      {chosen ? (
        <TopicDetail topic={chosen} active={active === chosen.id} asides={asides} />
      ) : topics.length ? (
        <Lesson lesson={lesson} topics={topics} asides={asides} />
      ) : (
        <>
          <h1 id="project-heading">Understanding</h1>
          <p className="project-hint">Your chief of staff can turn a project question into a lesson here.</p>
          <Button className="text-button" onPress={() => workspace.showProject("chat")}>
            Talk to your chief of staff
          </Button>
        </>
      )}
    </div>
  );
}
