import { useState } from "react";
import { Button } from "react-aria-components";
import { ArrowLeft } from "lucide-react";
import { needsReply } from "./project";
import type { Project, ProjectAside } from "./project";
import { MessageComposer } from "./MessageComposer";
import { act, Aside, perform } from "./ProjectAside";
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

const sentences = new Intl.Segmenter("en", { granularity: "sentence" });

function splitQuestion(text: string): { setup: string; question: string } {
  const last = [...sentences.segment(text)].at(-1);
  if (!last?.segment.trim().endsWith("?")) return { setup: text, question: "" };
  return { setup: text.slice(0, last.index).trim(), question: last.segment.trim() };
}

function Level({ level }: { level: number }) {
  const name = levels[level];
  return (
    <span className="topic-level" role="img" aria-label={name} title={name}>
      {[1, 2, 3, 4, 5].map((step) => (
        <i key={step} data-reached={step <= level || undefined} />
      ))}
    </span>
  );
}

function OpenQuestion({ topic }: { topic: Topic }) {
  return <p className="topic-question">What can you explain about {topic.title}?</p>;
}

function TopicThread({ aside, topic }: { aside: ProjectAside; topic: Topic }) {
  const { id, kind, messages } = aside;
  const current = messages.filter(({ author }) => author === "agent").at(-1);
  const answered = messages.some(({ author }) => author === "human");
  return (
    <div className="topic-thread">
      {!current && <OpenQuestion topic={topic} />}
      {messages.map((message) => {
        if (message !== current)
          return (
            <p key={message.id} data-author={message.author}>
              {message.text}
            </p>
          );
        const { setup, question } = splitQuestion(message.text);
        return (
          <div key={message.id}>
            {setup && <p>{setup}</p>}
            {question && <p className="topic-question">{question}</p>}
          </div>
        );
      })}
      <MessageComposer
        draftKey={`aside:${id}`}
        label={
          messages.at(-1)?.author === "human" ? "Add to your answer" : "Answer in your own words"
        }
        action="Send"
        onSend={(text) => perform({ kind: "aside-reply", id, text })}
      />
      <Button
        className="text-button"
        data-inknb-control={`project.resolve:${id}`}
        onPress={() => void act({ kind: "aside-resolve", id })}
      >
        {kind === "question" && !answered ? "Skip question" : "Resolve"}
      </Button>
    </div>
  );
}

function TopicDetail({ topic, asides }: { topic: Topic } & Pick<Project, "asides">) {
  const open = asides.filter((aside) => aside.targetId === topic.id && !aside.resolved);
  const threads = open.filter(({ kind }) => kind === "question" || kind === "note");
  const remarks = open.filter((aside) => !threads.includes(aside));
  return (
    <section className="topic-detail" aria-labelledby="topic-heading">
      <Button className="text-button" data-back onPress={() => workspace.showProject("understanding")}>
        <ArrowLeft size={14} aria-hidden="true" />
        Understanding
      </Button>
      <h2 id="topic-heading">{topic.title}</h2>
      {threads.map((aside) => (
        <TopicThread key={aside.id} aside={aside} topic={topic} />
      ))}
      {!threads.length && (
        <div className="topic-thread" key={topic.id}>
          <OpenQuestion topic={topic} />
          <MessageComposer
            draftKey={`topic:${topic.id}`}
            label="Answer in your own words"
            action="Send"
            onSend={(text) =>
              perform({ kind: "note-add", id: crypto.randomUUID(), targetId: topic.id, text })
            }
          />
        </div>
      )}
      {topic.level !== null && (
        <div className="topic-standing">
          <strong>{levels[topic.level]}</strong>
          {topic.reason && <p>{topic.reason}</p>}
        </div>
      )}
      {remarks.map((aside) => (
        <Aside key={aside.id} aside={aside} />
      ))}
    </section>
  );
}

export default function ProjectUnderstanding({
  project,
  topicId,
}: {
  project: Project;
  topicId: string | null;
}) {
  const { topics, asides } = project;
  const [first] = useState(
    () => topics.find((topic) => needsReply(topic.id, project))?.id ?? null,
  );
  const selected = topics.find(({ id }) => id === (topicId ?? first)) ?? topics[0];
  return (
    <div className="understanding" data-open={topicId ? true : undefined}>
      <h1 id="project-heading">Understanding</h1>
      {selected ? (
        <>
          <ul aria-label="Topics">
            {topics.map((topic) => {
              const waiting = needsReply(topic.id, project);
              return (
                <li key={topic.id}>
                  <Button
                    className="topic-row"
                    aria-current={topic === selected ? "true" : undefined}
                    data-inknb-control={`project.topic:${topic.id}`}
                    onPress={() => workspace.showProject("understanding", topic.id)}
                  >
                    <span>{topic.title}</span>
                    {waiting && (
                      <i className="topic-waiting" role="img" aria-label="Needs your reply" />
                    )}
                    {topic.level !== null && <Level level={topic.level} />}
                  </Button>
                </li>
              );
            })}
          </ul>
          <TopicDetail topic={selected} asides={asides} />
        </>
      ) : (
        <p className="project-hint">
          Your agents add topics here and record how well you understand each one.
        </p>
      )}
    </div>
  );
}
