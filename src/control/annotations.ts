import { ChangeSet } from "@codemirror/state";
import { asideLink, asideLinks } from "../aside-reference";
import {
  agentAnswerSchema,
  captureAnchor,
  mapAnchor,
  threadSchema,
} from "../domain";
import { renderMarkdown } from "../markdown";
import {
  messagePassageSnapshot,
  passageSourceSchema,
  validatePassageReferences,
} from "../passage-reference";
import { toolSchemas } from "../tool-contract";
import type { ControlContext } from "./context";

async function passageReferenceCreate(
  context: ControlContext,
  parameters: unknown,
): Promise<unknown> {
  const parsed = toolSchemas.passage_reference_create.parse(parameters);
  if (parsed.documentId !== context.state.metadata.documentId)
    throw Error("The document changed.");
  if (parsed.messageId) {
    const thread = context.state.metadata.threads.find(
      (candidate) => candidate.id === parsed.threadId,
    );
    const message = thread?.messages.find(
      (candidate) => candidate.id === parsed.messageId,
    );
    if (!message) throw Error("The source message is unavailable.");
    const annotation = message.annotations?.find(
      (candidate) => candidate.id === parsed.annotationId,
    );
    if (parsed.field.startsWith("annotation-") && !annotation)
      throw Error("Supply the source annotationId.");
    const content =
      parsed.field === "annotation-comment"
        ? annotation!.comment
        : parsed.field === "annotation-quote"
          ? annotation!.source.quote
          : (message[parsed.field] ?? "");
    const element = document.createElement("div");
    if (message.author === "agent" && !annotation)
      element.innerHTML = renderMarkdown(content).html;
    else element.textContent = content;
    const text = element.textContent ?? "";
    const from = parsed.from ?? text.indexOf(parsed.expectedText);
    const to = parsed.to ?? from + parsed.expectedText.length;
    if (
      (parsed.from === undefined &&
        text.indexOf(parsed.expectedText, from + 1) >= 0) ||
      text.slice(from, to) !== parsed.expectedText
    )
      throw Error(
        "The selected message text does not match. Use offsets in its rendered plain text.",
      );
    return {
      source: passageSourceSchema.parse({
        kind: "message",
        documentId: parsed.documentId,
        threadId: thread!.id,
        messageId: message.id,
        field: annotation ? `${parsed.field}:${annotation.id}` : parsed.field,
        text,
        from,
        to,
        quote: parsed.expectedText,
      }),
    };
  }
  if (parsed.revision !== context.state.metadata.revision)
    throw Error("Read the current document before citing it.");
  if (parsed.from === undefined || parsed.to === undefined)
    throw Error("Supply document source offsets.");
  const anchor = context.model.capture(
    captureAnchor(context.state.text, { from: parsed.from, to: parsed.to }),
  );
  if (anchor.quote !== parsed.expectedText)
    throw Error("The document passage does not match.");
  return {
    source: passageSourceSchema.parse({
      kind: "document",
      documentId: parsed.documentId,
      revision: parsed.revision,
      anchor,
      quote: context.model.passageText(anchor),
    }),
  };
}

async function annotationsList(
  context: ControlContext,
  parameters: unknown,
): Promise<unknown> {
  const parsed = toolSchemas.annotations_list.parse(parameters);
  return context.state.metadata.annotations.filter(
    (annotation) =>
      parsed.status === "all" || annotation.status === parsed.status,
  );
}

async function annotationRead(
  context: ControlContext,
  parameters: unknown,
): Promise<unknown> {
  const parsed = toolSchemas.annotation_read.parse(parameters);
  const annotation = context.state.metadata.annotations.find(
    (candidate) => candidate.id === parsed.annotationId,
  );
  if (!annotation) throw Error("This annotation is unavailable.");
  return {
    documentId: context.state.metadata.documentId,
    annotation,
    requests: context.state.metadata.requests.filter(
      (request) =>
        request.trigger.kind === "annotation" &&
        request.trigger.annotationId === parsed.annotationId,
    ),
  };
}

async function annotationCreate(
  context: ControlContext,
  parameters: unknown,
): Promise<unknown> {
  const parsed = toolSchemas.annotation_create.parse(parameters);
  if (parsed.documentId !== context.state.metadata.documentId)
    throw new Error("The open document changed.");
  const annotation = parsed.annotationId
    ? context.state.metadata.annotations.find(
        (candidate) => candidate.id === parsed.annotationId,
      )
    : null;
  if (parsed.annotationId && !annotation)
    throw Error("This annotation is unavailable.");
  if (annotation) {
    parsed.scope = "document";
    parsed.annotations = [
      {
        id: annotation.id,
        source: annotation.source,
        comment: annotation.comment,
        annotationId: annotation.id,
      },
      ...(parsed.annotations ?? []),
    ];
  }
  const author = context.agent();
  const duplicate = context.state.metadata.threads.find((thread) =>
    thread.messages.some((message) => message.id === parsed.messageId),
  );
  if (duplicate) {
    const message = duplicate.messages.find(
      (candidate) => candidate.id === parsed.messageId,
    )!;
    if (
      message.content !== parsed.content ||
      message.details !== parsed.details ||
      messagePassageSnapshot(message) !== messagePassageSnapshot(parsed) ||
      message.agent?.sessionId !== (author?.sessionId ?? parsed.consumer)
    )
      throw new Error("This finding identity already contains another result.");
    return { threadId: duplicate.id, messageId: parsed.messageId };
  }
  agentAnswerSchema.parse(parsed.content);
  validatePassageReferences(parsed.content, parsed.references ?? []);
  parsed.references = parsed.references?.map((reference) => ({
    ...reference,
    source: context.currentPassage(reference.source),
  }));
  parsed.annotations = parsed.annotations?.map((entry) => ({
    ...entry,
    source: context.currentPassage(entry.source),
  }));
  let snapshot = context.readSnapshot(parsed.revision);
  if (!snapshot && parsed.revision === context.state.metadata.revision) {
    const document = context.model.source;
    snapshot = {
      text: document,
      current: document,
      changes: ChangeSet.empty(document.length).desc,
    };
  }
  if (!snapshot || snapshot.current !== context.model.source)
    throw new Error(
      "This document snapshot is no longer available. Read document_read again before posting the aside.",
    );
  if (
    parsed.scope === "passage" &&
    (parsed.from === undefined ||
      parsed.to === undefined ||
      parsed.expectedText === undefined)
  )
    throw Error("Supply an exact passage or scope document.");
  const original = captureAnchor(snapshot.text.toString(), {
    from: parsed.from ?? 0,
    to: parsed.to ?? 0,
  });
  if (parsed.scope === "passage" && original.quote !== parsed.expectedText)
    throw new Error(
      "The supplied passage does not match the read snapshot. Use its exact offsets and text.",
    );
  const anchor = mapAnchor(context.state.text, original, snapshot.changes);
  if (
    parsed.scope === "passage" &&
    (anchor.status !== "attached" || anchor.quote !== parsed.expectedText)
  )
    throw new Error(
      "The target passage changed or was removed. Read document_read again before posting the aside.",
    );
  const thread = threadSchema.parse({
    id: crypto.randomUUID(),
    anchor: parsed.scope === "document" ? null : anchor,
    originalQuote: parsed.scope === "document" ? "" : anchor.quote,
    previewAnchor: null,
    createdRevision: context.state.metadata.revision,
    createdAt: new Date().toISOString(),
    resolved: false,
    components: [],
    anchorSuggestions: [],
    links: asideLinks(
      [parsed.content, parsed.details].filter(Boolean).join("\n"),
    ).map((reference) => ({
      ...reference,
      relation: "related",
    })),
    messages: [
      {
        id: parsed.messageId,
        author: "agent" as const,
        content: parsed.content,
        references: parsed.references,
        annotations: parsed.annotations,
        ...(parsed.details ? { details: parsed.details } : {}),
        createdAt: new Date().toISOString(),
        sources: [],
        images: [],
        agent: author ?? {
          provider: "automation" as const,
          sessionId: parsed.consumer,
          label: parsed.label,
        },
      },
    ],
  });
  context.mutate(() => {
    if (thread.anchor) context.model.restoreAnchors({ [thread.id]: anchor });
    context.changed({
      ...context.state.metadata,
      threads: [...context.state.metadata.threads, thread],
      annotations: context.state.metadata.annotations.map((candidate) =>
        candidate.id === annotation?.id
          ? {
              ...candidate,
              status: "waiting",
              continuedIn: {
                documentId: context.state.metadata.documentId,
                threadId: thread.id,
              },
            }
          : candidate,
      ),
    });
  });
  await context.recover();
  return {
    threadId: thread.id,
    messageId: parsed.messageId,
    reference: asideLink({
      documentId: context.state.metadata.documentId,
      threadId: thread.id,
    }),
  };
}

async function annotationResolve(
  context: ControlContext,
  parameters: unknown,
): Promise<unknown> {
  const work = toolSchemas.annotation_resolve.options[0].safeParse(parameters);
  if (work.success) {
    if (work.data.documentId !== context.state.metadata.documentId)
      throw Error("The document changed.");
    const annotation = context.state.metadata.annotations.find(
      (candidate) => candidate.id === work.data.annotationId,
    );
    if (!annotation) throw Error("This annotation is unavailable.");
    if (annotation.status === "resolved") return { annotation };
    const discussion =
      annotation.continuedIn?.documentId === context.state.metadata.documentId
        ? context.state.metadata.threads.find(
            (thread) => thread.id === annotation.continuedIn?.threadId,
          )
        : null;
    if (discussion && !discussion.resolved)
      throw Error("The linked suggestion or discussion still needs attention.");
    const request = context.state.metadata.requests.find(
      (candidate) =>
        candidate.trigger.kind === "annotation" &&
        candidate.trigger.annotationId === annotation.id,
    );
    const author = context.agent(request?.id);
    if (!author) throw Error("Connect an agent before resolving an annotation.");
    context.changed({
      ...context.state.metadata,
      annotations: context.state.metadata.annotations.map((candidate) =>
        candidate.id === annotation.id
          ? {
              ...candidate,
              status: "resolved",
              reason: work.data.reason,
              resolvedBy: author,
            }
          : candidate,
      ),
    });
    await context.recover();
    return {
      annotation: context.state.metadata.annotations.find(
        (candidate) => candidate.id === annotation.id,
      ),
      pendingAnnotations: context.state.metadata.annotations.filter(
        (candidate) => candidate.status === "open",
      ),
    };
  }
  const parsed = toolSchemas.annotation_resolve.options[1].parse(parameters);
  if (parsed.documentId !== context.state.metadata.documentId)
    throw new Error("The open document changed.");
  const thread = context.state.metadata.threads.find(
    (candidate) => candidate.id === parsed.threadId,
  );
  if (
    !thread ||
    !thread.messages.length ||
    thread.messages.some(
      (message) =>
        message.author !== "agent" ||
        message.agent?.provider !== "automation" ||
        message.agent.sessionId !== parsed.consumer,
    )
  )
    throw new Error("This discussion belongs to the human.");
  return context.invokeControl("conversation_resolve", {
    documentId: parsed.documentId,
    threadId: thread.id,
    lastMessageId: thread.messages.at(-1)?.id ?? null,
    reason: "The finding was resolved by its agent.",
  });
}

export const annotationControls = {
  passage_reference_create: passageReferenceCreate,
  annotations_list: annotationsList,
  annotation_read: annotationRead,
  annotation_create: annotationCreate,
  annotation_resolve: annotationResolve,
};
