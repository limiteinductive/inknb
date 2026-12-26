import { invoke } from "@tauri-apps/api/core";
import { z } from "zod";
import { asideLink } from "../aside-reference";
import {
  captureAnchor,
  createProposal,
  defaultAgent,
  figureMarkdown,
  proposalAnchorKey,
  proposalTurnId,
  tableMarkdown,
  threadSchema,
} from "../domain";
import { projectDocument } from "../native-document";
import { toolSchemas } from "../tool-contract";
import type { ControlContext } from "./context";

async function objectMove(
  context: ControlContext,
  parameters: unknown,
): Promise<unknown> {
  const parsed = toolSchemas.object_move.parse(parameters);
  if (
    parsed.documentId !== context.state.metadata.documentId ||
    parsed.revision !== context.state.metadata.revision
  )
    throw Error("The document changed. Read document_read again.");
  if (!defaultAgent(context.state.metadata) || context.agentAccess !== "edit")
    throw Error(
      "Connect an agent with document edit permission before moving objects.",
    );
  if (context.model.node(parsed.identity).node.textContent !== parsed.expectedText)
    throw Error("The object text changed.");
  const transaction = context.model.moveTransaction(
    parsed.identity,
    parsed.parentIdentity,
    parsed.beforeIdentity,
  );
  const actor = context.agent()?.name ?? context.agent()?.label ?? "Agent";
  context.mutate(() => {
    context.model.applyAtomic(transaction.setMeta("historyActor", actor));
  });
  return {
    documentId: parsed.documentId,
    revision: context.state.metadata.revision,
    moved: true,
  };
}

async function objectEdit(
  context: ControlContext,
  parameters: unknown,
): Promise<unknown> {
  const parsed = toolSchemas.object_edit.parse(parameters);
  if (
    parsed.documentId !== context.state.metadata.documentId ||
    parsed.revision !== context.state.metadata.revision
  )
    throw Error("The document changed. Read document_read again.");
  if (!defaultAgent(context.state.metadata) || context.agentAccess !== "edit")
    throw Error(
      "Connect an agent with document edit permission before applying edits.",
    );
  const transaction = context.model.objectTransaction(
    parsed.identity,
    parsed.replacement,
  );
  const projected = projectDocument(transaction.doc).text;
  const text = context.state.text;
  let from = 0;
  while (
    from < text.length &&
    from < projected.length &&
    text[from] === projected[from]
  )
    from += 1;
  let to = text.length;
  let end = projected.length;
  while (to > from && end > from && text[to - 1] === projected[end - 1]) {
    to -= 1;
    end -= 1;
  }
  const proposal = createProposal(
    text,
    context.state.metadata,
    null,
    parsed.revision,
    { from, to },
    text.slice(from, to),
    projected.slice(from, end),
    parsed.explanation,
    parsed.threadId ?? null,
  );
  const operations = z
    .record(z.string(), z.literal("applied"))
    .parse(transaction.doc.attrs.operations);
  transaction.setDocAttribute("operations", {
    ...operations,
    [proposal.id]: "applied",
  });
  const actor = context.agent()?.name ?? context.agent()?.label ?? "Agent";
  context.mutate(() => {
    context.changed({
      ...context.state.metadata,
      proposals: [...context.state.metadata.proposals, proposal],
    });
    transaction.setMeta("historyActor", actor);
    context.model.applyAtomic(transaction);
  });
  await context.recover();
  return {
    proposalId: proposal.id,
    revision: context.state.metadata.revision,
    identity: parsed.identity,
    status: "applied",
  };
}

async function editWithdraw(
  context: ControlContext,
  parameters: unknown,
): Promise<unknown> {
  const parsed = toolSchemas.edit_withdraw.parse(parameters);
  if (parsed.documentId !== context.state.metadata.documentId)
    throw Error("The document identity changed. Read document_read again.");
  const proposal = context.state.metadata.proposals.find(
    (candidate) => candidate.id === parsed.proposalId,
  );
  if (!proposal) throw Error("This suggestion is unavailable.");
  const agent = context.agent();
  if (!agent) throw Error("Connect an agent before withdrawing a suggestion.");
  if (proposal.status === "withdrawn") {
    if (proposal.withdrawal?.reason !== parsed.reason)
      throw Error("This suggestion was already withdrawn with another reason.");
    return {
      proposalId: proposal.id,
      threadId: proposal.threadId,
      status: proposal.status,
    };
  }
  if (!["pending", "conflict"].includes(proposal.status))
    throw Error(
      "Only pending or outdated suggestions can be withdrawn. Applied edits require a new suggestion.",
    );
  context.changed({
    ...context.state.metadata,
    proposals: context.state.metadata.proposals.map((candidate) =>
      candidate.id === proposal.id
        ? {
            ...candidate,
            status: "withdrawn" as const,
            withdrawal: {
              reason: parsed.reason,
              agent,
              createdAt: new Date().toISOString(),
            },
          }
        : candidate,
    ),
  });
  await context.recover();
  return {
    proposalId: proposal.id,
    threadId: proposal.threadId,
    status: "withdrawn",
  };
}

async function editProposeOrApply(
  method: "edit_propose" | "edit_apply",
  context: ControlContext,
  parameters: unknown,
): Promise<unknown> {
  const parsed = toolSchemas[method].parse(parameters);
  const annotation = parsed.annotationId
    ? context.state.metadata.annotations.find(
        (candidate) => candidate.id === parsed.annotationId,
      )
    : null;
  if (parsed.annotationId && !annotation)
    throw Error("This annotation is unavailable.");
  const request = context.state.metadata.requests.find((candidate) =>
    parsed.requestId
      ? candidate.id === parsed.requestId
      : candidate.trigger.kind === "annotation" &&
        candidate.trigger.annotationId === annotation?.id,
  );
  if (parsed.requestId && !request)
    throw Error("The human request no longer exists.");
  if (
    parsed.requestId &&
    annotation &&
    (request?.trigger.kind !== "annotation" ||
      request.trigger.annotationId !== annotation.id)
  )
    throw Error("This request does not belong to the supplied annotation.");
  if (parsed.documentId && parsed.documentId !== context.state.metadata.documentId)
    throw Error("The document identity changed. Read document_read again.");
  if (method === "edit_apply" && !defaultAgent(context.state.metadata))
    throw new Error("Connect an agent before applying edits.");
  if (method === "edit_apply" && context.agentAccess !== "edit")
    throw new Error(
      "This document permits comments and suggestions. The writer can enable agent edits in the document's agent connection control.",
    );
  if (method === "edit_apply" && !context.model)
    throw Error("The document editor is not ready.");
  const proposal = createProposal(
    context.state.text,
    context.state.metadata,
    parsed.requestId ?? request?.id ?? null,
    parsed.revision,
    parsed,
    parsed.expectedText,
    parsed.replacement,
    parsed.explanation,
    parsed.threadId ?? null,
  );
  const creator = context.agent(request?.id);
  const replaces = parsed.replaces ?? proposal.replaces;
  if (annotation) proposal.annotationId = annotation.id;
  if (creator) proposal.creator = creator;
  if (method === "edit_propose")
    context.model.sourceTransaction([
      { from: proposal.from, to: proposal.to, insert: proposal.replacement },
    ]);
  let threads = context.state.metadata.threads;
  if (replaces) {
    const previous = context.state.metadata.proposals.find(
      (candidate) => candidate.id === replaces,
    );
    const owner = threads.find((thread) => thread.id === previous?.threadId);
    if (
      !previous ||
      !["pending", "conflict"].includes(previous.status) ||
      !owner ||
      (owner.id !== proposal.threadId &&
        !owner.links.some(
          (link) =>
            link.relation === "suggestion_for" &&
            link.documentId === context.state.metadata.documentId &&
            link.threadId === proposal.threadId,
        ))
    )
      throw Error(
        "Replace a pending or outdated suggestion from the same discussion. Read aside_read for its current proposalId.",
      );
    proposal.threadId = owner.id;
    proposal.turnId = proposalTurnId(context.state.metadata, previous, owner);
    proposal.annotationId ??= previous.annotationId;
  }
  context.mutate(() => {
    if (method === "edit_propose") {
      const thread = context.state.metadata.threads.find(
        (candidate) => candidate.id === proposal.threadId,
      );
      if (!thread && !annotation)
        throw Error(
          "Create an aside with annotation_create, then supply its threadId for the suggestion.",
        );
      if (thread?.resolved)
        throw Error("Reopen the aside before adding a suggestion.");
      const anchor = captureAnchor(context.state.text, parsed);
      if (thread?.kind === "suggestion" && replaces) {
        threads = threads.map((candidate) =>
          candidate.id === thread.id
            ? { ...candidate, anchor, originalQuote: anchor.quote }
            : candidate,
        );
        context.model.restoreAnchors({ [thread.id]: anchor });
      } else if (thread) {
        const parentLink =
          thread.kind === "suggestion"
            ? thread.links.find(
                (link) =>
                  link.relation === "suggestion_for" &&
                  link.documentId === context.state.metadata.documentId,
              )
            : undefined;
        const parent = parentLink
          ? threads.find(
              (candidate) =>
                candidate.id === parentLink.threadId && !candidate.resolved,
            )
          : undefined;
        proposal.threadId = parent?.id ?? thread.id;
      } else {
        const suggestion = threadSchema.parse({
          id: proposal.id,
          kind: "suggestion",
          anchor,
          originalQuote: parsed.expectedText,
          createdRevision: context.state.metadata.revision,
          createdAt: proposal.createdAt,
          resolved: false,
          messages: [],
          links: [],
        });
        threads = [...threads, suggestion];
        proposal.threadId = suggestion.id;
        context.model.restoreAnchors({ [suggestion.id]: suggestion.anchor! });
      }
      context.model.restoreAnchors({ [proposalAnchorKey(proposal.id)]: anchor });
    }
    proposal.replaces = replaces;
    context.changed({
      ...context.state.metadata,
      threads,
      annotations: context.state.metadata.annotations.map((candidate) =>
        candidate.id === annotation?.id && method === "edit_propose"
          ? {
              ...candidate,
              status: "waiting",
              continuedIn: {
                documentId: context.state.metadata.documentId,
                threadId: proposal.threadId!,
              },
            }
          : candidate,
      ),
      proposals: [
        ...context.state.metadata.proposals.map((candidate) =>
          candidate.id === replaces
            ? { ...candidate, status: "superseded" as const }
            : candidate,
        ),
        proposal,
      ],
      requests: context.state.metadata.requests.map((candidate) =>
        candidate.id === request?.id &&
        request?.trigger.kind === "proposal_stale"
          ? { ...candidate, state: "answered" as const }
          : candidate,
      ),
    });
  });
  if (method === "edit_apply") {
    const outcome = await context.proposal(
      proposal.id,
      true,
      creator?.name ?? creator?.label ?? "Agent",
    );
    if (outcome !== "applied")
      throw Error("This edit could not be applied to the current document.");
    context.changed({
      ...context.state.metadata,
      annotations: context.state.metadata.annotations.map((candidate) =>
        candidate.id === annotation?.id
          ? {
              ...candidate,
              status: "resolved",
              reason: parsed.explanation,
              ...(creator ? { resolvedBy: creator } : {}),
            }
          : candidate,
      ),
      requests: context.state.metadata.requests.map((candidate) =>
        candidate.id === request?.id
          ? { ...candidate, state: "answered" }
          : candidate,
      ),
    });
  }
  await context.recover();
  return {
    proposalId: proposal.id,
    threadId: proposal.threadId,
    reference: proposal.threadId
      ? asideLink({
          documentId: context.state.metadata.documentId,
          threadId: proposal.threadId,
        })
      : null,
    revision: context.state.metadata.revision,
    status: method === "edit_apply" ? "applied" : "pending",
  };
}

async function insertionPropose(
  method: "figure_propose" | "table_propose",
  context: ControlContext,
  parameters: unknown,
): Promise<unknown> {
  const parsed =
    method === "figure_propose"
      ? toolSchemas.figure_propose.parse(parameters)
      : toolSchemas.table_propose.parse(parameters);
  const request = context.state.metadata.requests.find(
    (candidate) => candidate.id === parsed.requestId,
  );
  const thread = context.state.metadata.threads.find(
    (candidate) => candidate.id === request?.threadId,
  );
  if (
    !request ||
    !thread ||
    !thread.anchor ||
    thread.anchor.status === "detached" ||
    parsed.revision !== context.state.metadata.revision
  )
    throw new Error(
      "Read the current request and its attached passage before preparing an insertion.",
    );
  const epoch = context.state.epoch;
  let replacement = "";
  if ("path" in parsed) {
    const relative = await invoke<string>("relative_asset_path", {
      documentPath: context.state.path,
      assetPath: parsed.path,
    });
    replacement = `\n\n${figureMarkdown(parsed.label, relative)}\n`;
  } else replacement = tableMarkdown(parsed.columns, parsed.rows);
  if (epoch !== context.state.epoch)
    throw new Error(
      "The open document changed while preparing the insertion.",
    );
  return context.invokeControl("edit_propose", {
    requestId: request.id,
    revision: parsed.revision,
    from: thread.anchor.to,
    to: thread.anchor.to,
    expectedText: "",
    replacement,
    explanation:
      "path" in parsed
        ? `Insert ${parsed.label}.`
        : "Insert the requested table.",
  });
}

export const editControls = {
  object_move: objectMove,
  object_edit: objectEdit,
  edit_withdraw: editWithdraw,
  edit_propose: (context: ControlContext, parameters: unknown) =>
    editProposeOrApply("edit_propose", context, parameters),
  edit_apply: (context: ControlContext, parameters: unknown) =>
    editProposeOrApply("edit_apply", context, parameters),
  figure_propose: (context: ControlContext, parameters: unknown) =>
    insertionPropose("figure_propose", context, parameters),
  table_propose: (context: ControlContext, parameters: unknown) =>
    insertionPropose("table_propose", context, parameters),
};
