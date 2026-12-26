import { useState } from "react";
import { Button } from "react-aria-components";
import { ArrowLeft } from "lucide-react";
import { needsReply } from "./project";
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

function Level({ level }: { level: number | null }) {
  if (level === null) return <small>Not checked</small>;
  return (
    <span className="topic-level" role="img" aria-label={levels[level]}>
      {[1, 2, 3, 4, 5].map((step) => (
        <i key={step} data-reached={step <= level || undefined} />
      ))}
    </span>
  );
}

function TopicDetail({ topic, asides }: { topic: Topic } & Pick<Project, "asides">) {
  const open = asides.filter((aside) => aside.targetId === topic.id && !aside.resolved);
  return (
    <section className="topic-detail" aria-labelledby="topic-heading">
      <Button className="text-button" onPress={() => workspace.showProject("understanding")}>
        <ArrowLeft size={14} aria-hidden="true" />
        Understanding
      </Button>
      <h2 id="topic-heading">{topic.title}</h2>
      <p className="topic-standing">
        {topic.level === null ? "Not checked" : levels[topic.level]}
      </p>
      {topic.reason && <p>{topic.reason}</p>}
      {open.map((aside) => (
        <Aside
          key={aside.id}
          aside={aside}
          prompt={
            aside.messages.at(-1)?.author === "human"
              ? "Add to your answer"
              : "Answer in your own words"
          }
        />
      ))}
      {!open.length && (
        <MessageComposer
          key={topic.id}
          draftKey={`topic:${topic.id}`}
          label="Explain it in your own words"
          action="Send"
          onSend={(text) =>
            perform({ kind: "note-add", id: crypto.randomUUID(), targetId: topic.id, text })
          }
        />
      )}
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
                    <Level level={topic.level} />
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
