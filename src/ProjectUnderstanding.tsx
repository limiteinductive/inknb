import { useState } from "react";
import { Button } from "react-aria-components";
import { ArrowLeft } from "lucide-react";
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
const requests = ["Easier", "Harder", "Just tell me"];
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

function Level({ level }: { level: number | null }) {
  const name = level === null ? "Not checked" : levels[level];
  return (
    <span className="topic-level" role="img" aria-label={name} title={name}>
      {[1, 2, 3, 4, 5].map((step) => (
        <i key={step} data-reached={step <= (level ?? 0) || undefined} />
      ))}
    </span>
  );
}

function Lesson({ lesson }: Pick<Project, "lesson">) {
  const [all, setAll] = useState(false);
  const last = lesson.at(-1);
  if (!last)
    return (
      <p className="project-hint">
        Your coordinator will ask a few questions here, one at a time, to see what you already know.
      </p>
    );
  const asked = last.author === "agent";
  return (
    <section className="lesson" aria-label="Lesson">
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
        draftKey={`lesson:${last.topicId}`}
        label={asked ? "Answer in your own words" : "Add to your answer"}
        action="Send"
        onSend={(text) => answer(last.topicId, text)}
      />
      <div className="lesson-requests">
        {asked
          ? requests.map((request) => (
              <Button
                key={request}
                className="text-button"
                onPress={() =>
                  void answer(last.topicId, request).catch((error) => workspace.fail(error))
                }
              >
                {request}
              </Button>
            ))
          : "Waiting for the next question"}
      </div>
    </section>
  );
}

function TopicDetail({ topic, asides }: { topic: Topic } & Pick<Project, "asides">) {
  return (
    <section className="lesson" aria-labelledby="topic-heading">
      <Button className="text-button" onPress={() => workspace.showProject("understanding")}>
        <ArrowLeft size={14} aria-hidden="true" />
        Back to the lesson
      </Button>
      <div>
        <p>{topic.level === null ? "Not checked" : levels[topic.level]}</p>
        <h2 id="topic-heading">{topic.title}</h2>
      </div>
      {topic.reason && <p>{topic.reason}</p>}
      <Button
        className="task-button"
        onPress={() =>
          void answer(topic.id, `Let's work on ${topic.title}.`)
            .then(() => workspace.showProject("understanding"))
            .catch((error) => workspace.fail(error))
        }
      >
        Work on this
      </Button>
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
  const current = chosen?.id ?? lesson.at(-1)?.topicId;
  if (!topics.length)
    return (
      <>
        <h1 id="project-heading">Understanding</h1>
        <p className="project-hint">
          Your coordinator maps what this project needs you to understand, then asks you about it here.
        </p>
      </>
    );
  return (
    <div className="understanding">
      <h1 id="project-heading">Understanding</h1>
      <ul aria-label="Topics">
        {topics.map((topic) => (
          <li key={topic.id}>
            <Button
              className="topic-row"
              aria-current={topic.id === current ? "true" : undefined}
              data-inknb-control={`project.topic:${topic.id}`}
              onPress={() => workspace.showProject("understanding", topic.id)}
            >
              <span>{topic.title}</span>
              {asides.some((aside) => aside.targetId === topic.id && awaitsHuman(aside)) && (
                <i className="topic-waiting" role="img" aria-label="Needs your reply" />
              )}
              <Level level={topic.level} />
            </Button>
          </li>
        ))}
      </ul>
      {chosen ? <TopicDetail topic={chosen} asides={asides} /> : <Lesson lesson={lesson} />}
    </div>
  );
}
