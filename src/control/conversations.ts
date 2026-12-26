import { invoke } from "@tauri-apps/api/core";
import { asideConnections, asideLink } from "../aside-reference";
import { consumersForRequest, hookConsumers, matchingConsumers } from "../consumers";
import { conversationBlocker } from "../conversation-lifecycle";
import {
  agentAnswerSchema,
  captureAnchor,
  validateSelection,
} from "../domain";
import type { Inspection } from "../session-types";
import { pendingSuggestions } from "../suggestions";
import { toolSchemas } from "../tool-contract";
import type { ControlContext } from "./context";

async function asideRead(
  context: ControlContext,
  parameters: unknown,
): Promise<unknown> {
  const reference = toolSchemas.aside_read.parse(parameters);
  const details = context.host?.readAside(reference);
  const thread =
    details?.thread ??
    context.state.metadata.threads.find(
      (candidate) => candidate.id === reference.threadId,
    );
  if (!thread || reference.documentId !== context.state.metadata.documentId)
    throw Error("This aside is unavailable.");
  return {
    ...details,
    documentId: reference.documentId,
    thread,
    preview: context.state.metadata.preview ?? undefined,
    link: asideLink(reference),
    excerpt:
      thread.originalQuote ||
      thread.messages.at(-1)?.content ||
      "Whole document",
    proposals: context.state.metadata.proposals.filter(
      (proposal) => proposal.threadId === thread.id,
    ),
    references:
      details?.references ??
      asideConnections([context.state.metadata], reference),
  };
}

async function asideLinkControl(
  context: ControlContext,
  parameters: unknown,
): Promise<unknown> {
  const parsed = toolSchemas.aside_link.parse(parameters);
  if (parsed.documentId !== context.state.metadata.documentId)
    throw Error("The document changed.");
  const thread = context.state.metadata.threads.find(
    (candidate) => candidate.id === parsed.threadId,
  );
  if (!thread) throw Error("This aside is unavailable.");
  if (
    parsed.target.documentId === parsed.documentId &&
    parsed.target.threadId === parsed.threadId
  )
    throw Error("An aside cannot link to itself.");
  const target = context.host?.readAside(parsed.target);
  if (
    !context.host &&
    (parsed.target.documentId !== parsed.documentId ||
      !context.state.metadata.threads.some(
        (candidate) => candidate.id === parsed.target.threadId,
      ))
  )
    throw Error("The target aside is unavailable.");
  const pendingSuggestionIds =
    target?.pendingSuggestions ??
    pendingSuggestions(context.state.metadata, parsed.target.threadId).map(
      (proposal) => proposal.id,
    );
  if (parsed.relation === "supersedes" && pendingSuggestionIds.length)
    throw Error(
      `This link cannot retire pending suggestions (${pendingSuggestionIds.join(", ")}). Use edit_propose with replaces, or edit_withdraw first.`,
    );
  if (
    !thread.links.some(
      (link) =>
        link.documentId === parsed.target.documentId &&
        link.threadId === parsed.target.threadId &&
        link.relation === parsed.relation,
    )
  )
    context.changed({
      ...context.state.metadata,
      threads: context.state.metadata.threads.map((candidate) =>
        candidate.id === thread.id
          ? {
              ...candidate,
              links: [
                ...candidate.links,
                { ...parsed.target, relation: parsed.relation },
              ],
            }
          : candidate,
      ),
    });
  await context.recover();
  return { linked: true, reference: asideLink(parsed.target) };
}

async function conversationResolve(
  context: ControlContext,
  parameters: unknown,
): Promise<unknown> {
  const parsed = toolSchemas.conversation_resolve.parse(parameters);
  if (parsed.documentId !== context.state.metadata.documentId)
    throw Error("The document changed.");
  const thread = context.state.metadata.threads.find(
    (candidate) => candidate.id === parsed.threadId,
  );
  if (!thread) throw Error("This aside is unavailable.");
  if ((thread.messages.at(-1)?.id ?? null) !== parsed.lastMessageId)
    throw Error(
      "A newer message arrived. Read the aside before resolving it.",
    );
  if (thread.resolved) return { resolved: true, resolution: thread.resolution };
  const blocker = conversationBlocker(
    context.state.metadata,
    thread,
    parsed.outcome,
  );
  if (blocker) throw Error(blocker);
  const draft = context.state.drafts[thread.id];
  if (draft?.content || draft?.images.length || draft?.annotations?.length)
    throw Error("This aside has an unsent draft. Leave it open.");
  if (parsed.outcome === "superseded" && !parsed.supersededBy)
    throw Error("Supply the replacement aside for a superseded discussion.");
  if (parsed.supersededBy) {
    if (
      parsed.supersededBy.documentId === parsed.documentId &&
      parsed.supersededBy.threadId === thread.id
    )
      throw Error("An aside cannot replace itself.");
    if (context.host) context.host.readAside(parsed.supersededBy);
    else if (
      parsed.supersededBy.documentId !== parsed.documentId ||
      !context.state.metadata.threads.some(
        (candidate) => candidate.id === parsed.supersededBy?.threadId,
      )
    )
      throw Error("The replacement aside is unavailable.");
  }
  const author = context.agent();
  const resolution = {
    reason: parsed.reason,
    outcome: parsed.outcome,
    actor: author?.name ?? author?.label ?? "Agent",
    createdAt: new Date().toISOString(),
    lastMessageId: parsed.lastMessageId,
  };
  context.changed({
    ...context.state.metadata,
    requests: context.state.metadata.requests.map((request) =>
      request.threadId === thread.id &&
      request.trigger.kind === "completion_review"
        ? { ...request, state: "answered" as const }
        : request,
    ),
    threads: context.state.metadata.threads.map((candidate) =>
      candidate.id === thread.id
        ? {
            ...candidate,
            resolved: true,
            resolution,
            links: parsed.supersededBy
              ? [
                  ...candidate.links,
                  {
                    ...parsed.supersededBy,
                    relation: "superseded_by" as const,
                  },
                ]
              : candidate.links,
          }
        : candidate,
    ),
  });
  await context.recover();
  return { resolved: true, resolution };
}

async function requestRetry(
  context: ControlContext,
  parameters: unknown,
): Promise<unknown> {
  const parsed = toolSchemas.request_retry.parse(parameters);
  const request = context.state.metadata.requests.find(
    (candidate) => candidate.id === parsed.requestId,
  );
  if (!request || request.state !== "failed")
    throw new Error("This request does not need delivery recovery.");
  const epoch = context.state.epoch;
  await invoke("reset_delivery", { requestId: request.id });
  if (epoch !== context.state.epoch)
    throw new Error("The document changed during delivery recovery.");
  await context.deliver(request.id);
  return {
    requestId: request.id,
    state: context.state.metadata.requests.find(
      (candidate) => candidate.id === request.id,
    )?.state,
  };
}

async function requestsList(
  context: ControlContext,
  parameters: unknown,
): Promise<unknown> {
  toolSchemas.requests_list.parse(parameters);
  const consumers = matchingConsumers(
    hookConsumers.getSnapshot(),
    context.state.metadata.documentId,
    "request.created",
  );
  return context.state.metadata.requests
    .filter((request) => request.state !== "answered")
    .map((request) => ({
      ...request,
      documentId: context.state.metadata.documentId,
      permission: context.agentAccess,
      thread: context.state.metadata.threads.find(
        (thread) => thread.id === request.threadId,
      ),
      preview: context.state.metadata.preview ?? undefined,
      annotation:
        request.trigger.kind === "annotation"
          ? context.state.metadata.annotations.find(
              (annotation) =>
                request.trigger.kind === "annotation" &&
                annotation.id === request.trigger.annotationId,
            )
          : undefined,
      hookConsumers: consumersForRequest(consumers, request.id),
    }));
}

async function requestDelivered(
  context: ControlContext,
  parameters: unknown,
): Promise<unknown> {
  const parsed = toolSchemas.request_delivered.parse(parameters);
  context.markDelivered(parsed.requestId);
  await context.recover();
  return { delivered: true };
}

async function conversationReply(
  context: ControlContext,
  parameters: unknown,
): Promise<unknown> {
  const parsed = toolSchemas.conversation_reply.parse(parameters);
  if (parsed.documentId && parsed.documentId !== context.state.metadata.documentId)
    throw Error("The document changed.");
  const request = context.state.metadata.requests.find(
    (candidate) => candidate.id === parsed.requestId,
  );
  if (request?.trigger.kind === "source_changed")
    throw new Error(
      "Use source_review with the observed fingerprint for this request.",
    );
  return context.reply(
    { requestId: parsed.requestId, threadId: parsed.threadId },
    parsed.messageId ?? crypto.randomUUID(),
    parsed.content,
    parsed.awaitingHuman,
    parsed.details,
    {
      status: parsed.status,
      continuedIn: parsed.continuedIn,
      references: parsed.references,
      annotations: parsed.annotations,
    },
  );
}

async function sourceReview(
  context: ControlContext,
  parameters: unknown,
): Promise<unknown> {
  const parsed = toolSchemas.source_review.parse(parameters);
  const request = context.state.metadata.requests.find(
    (candidate) => candidate.id === parsed.requestId,
  );
  if (!request || request.trigger.kind !== "source_changed")
    throw new Error("Read the current source review request first.");
  const trigger = request.trigger;
  if (trigger.hash !== parsed.hash)
    throw new Error("This review targets another source version.");
  if (request.state === "answered")
    return context.reply(
      { requestId: parsed.requestId },
      parsed.messageId,
      parsed.summary,
      false,
      parsed.details,
    );
  agentAnswerSchema.parse(parsed.summary);
  const source = context.state.metadata.threads
    .flatMap((thread) => thread.messages)
    .flatMap((message) => message.sources)
    .find((candidate) => candidate.id === trigger.sourceId);
  if (!source) throw new Error("The source is no longer attached.");
  const epoch = context.state.epoch;
  const inspection = await invoke<Inspection>("inspect_files", {
    path: null,
    sources: [source.path],
  });
  if (
    context.state.epoch !== epoch ||
    inspection.sources[source.path] !== parsed.hash
  )
    throw new Error(
      "The source changed again. Read the latest request and file.",
    );
  context.changed({
    ...context.state.metadata,
    threads: context.state.metadata.threads.map((thread) => ({
      ...thread,
      messages: thread.messages.map((message) => ({
        ...message,
        sources: message.sources.map((candidate) =>
          candidate.id === source.id
            ? { ...candidate, review: parsed.summary }
            : candidate,
        ),
      })),
    })),
  });
  return context.reply(
    { requestId: parsed.requestId },
    parsed.messageId,
    parsed.summary,
    false,
    parsed.details,
  );
}

async function anchorSuggest(
  context: ControlContext,
  parameters: unknown,
): Promise<unknown> {
  const parsed = toolSchemas.anchor_suggest.parse(parameters);
  if (parsed.revision !== context.state.metadata.revision)
    throw new Error(
      "The document changed. Read it again before locating this passage.",
    );
  const request = context.state.metadata.requests.find(
    (candidate) => candidate.id === parsed.requestId,
  );
  const thread = context.state.metadata.threads.find(
    (candidate) => candidate.id === request?.threadId,
  );
  if (!request || !thread || thread.anchor?.status !== "detached")
    throw new Error("This conversation no longer needs an attachment.");
  const candidates = parsed.candidates.map((candidate) => {
    validateSelection(context.state.text, candidate);
    if (
      context.state.text.slice(candidate.from, candidate.to) !==
      candidate.expectedText
    )
      throw new Error("The attachment candidate changed.");
    return {
      id: crypto.randomUUID(),
      label: candidate.label,
      anchor: captureAnchor(context.state.text, candidate),
    };
  });
  const exact =
    candidates.length === 1 &&
    candidates[0].anchor.quote === thread.originalQuote &&
    context.state.text.indexOf(thread.originalQuote) ===
      context.state.text.lastIndexOf(thread.originalQuote);
  if (exact) context.reanchor(thread.id, candidates[0].anchor);
  else
    context.changed({
      ...context.state.metadata,
      threads: context.state.metadata.threads.map((candidate) =>
        candidate.id === thread.id
          ? { ...candidate, anchorSuggestions: candidates }
          : candidate,
      ),
    });
  await context.recover();
  return { reattached: exact, candidates };
}

async function sourceAttach(
  context: ControlContext,
  parameters: unknown,
): Promise<unknown> {
  const parsed = toolSchemas.source_attach.parse(parameters);
  const message = context.state.metadata.threads
    .flatMap((thread) => thread.messages)
    .find(
      (candidate) =>
        candidate.id === parsed.messageId && candidate.author === "agent",
    );
  if (!message) throw new Error("Attach sources to an existing agent reply.");
  const epoch = context.state.epoch;
  const hash = await invoke<string>("source_fingerprint", {
    path: parsed.path,
  });
  const liveMessage = context.state.metadata.threads
    .flatMap((thread) => thread.messages)
    .find(
      (candidate) =>
        candidate.id === parsed.messageId && candidate.author === "agent",
    );
  if (context.state.epoch !== epoch || !liveMessage)
    throw new Error("Attach sources to an existing agent reply.");
  const committed = liveMessage.sources.find(
    (candidate) =>
      candidate.path === parsed.path &&
      candidate.label === parsed.label &&
      candidate.hash === hash &&
      context.isSourceCommitted(parsed.messageId, candidate.id),
  );
  if (committed) return committed;
  const source = {
    id: crypto.randomUUID(),
    path: parsed.path,
    label: parsed.label,
    hash,
    observedHash: hash,
    status: "current" as const,
    review: null,
  };
  context.changed({
    ...context.state.metadata,
    threads: context.state.metadata.threads.map((thread) => ({
      ...thread,
      messages: thread.messages.map((candidate) =>
        candidate.id === parsed.messageId
          ? { ...candidate, sources: [...candidate.sources, source] }
          : candidate,
      ),
    })),
  });
  try {
    await context.recover();
  } catch (error) {
    if (
      context.tainted &&
      !context.isSourceCommitted(parsed.messageId, source.id)
    ) {
      context.discardEvents(
        (event) =>
          event.kind === "source.attached" &&
          event.payload.sourceId === source.id,
      );
      context.changed({
        ...context.state.metadata,
        threads: context.state.metadata.threads.map((thread) => ({
          ...thread,
          messages: thread.messages.map((candidate) =>
            candidate.id === parsed.messageId
              ? {
                  ...candidate,
                  sources: candidate.sources.filter(
                    (candidateSource) => candidateSource.id !== source.id,
                  ),
                }
              : candidate,
          ),
        })),
      });
    }
    throw error;
  }
  return source;
}

export const conversationControls = {
  aside_read: asideRead,
  aside_link: asideLinkControl,
  conversation_resolve: conversationResolve,
  request_retry: requestRetry,
  requests_list: requestsList,
  request_delivered: requestDelivered,
  conversation_reply: conversationReply,
  source_review: sourceReview,
  anchor_suggest: anchorSuggest,
  source_attach: sourceAttach,
};
