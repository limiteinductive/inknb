import { captureAnchor, decisionSchema, mapAnchor } from "../domain";
import type { Anchor, Decision } from "../domain";
import { toolSchemas } from "../tool-contract";
import type { ControlContext } from "./context";

async function decisionsList(
  context: ControlContext,
  parameters: unknown,
): Promise<unknown> {
  toolSchemas.decisions_list.parse(parameters);
  return [...context.state.metadata.decisions].sort((first, second) =>
    second.createdAt.localeCompare(first.createdAt),
  );
}

async function decisionRead(
  context: ControlContext,
  parameters: unknown,
): Promise<unknown> {
  const parsed = toolSchemas.decision_read.parse(parameters);
  const decision = context.state.metadata.decisions.find(
    (candidate) => candidate.id === parsed.decisionId,
  );
  if (!decision) throw Error("This decision is unavailable.");
  return { documentId: context.state.metadata.documentId, decision };
}

async function decisionCreate(
  context: ControlContext,
  parameters: unknown,
): Promise<unknown> {
  const parsed = toolSchemas.decision_create.parse(parameters);
  const creator = context.agent();
  if (!creator) throw Error("Connect a named agent before creating a decision.");
  const duplicate = context.state.metadata.decisions.find(
    (decision) => decision.id === parsed.decisionId,
  );
  if (duplicate) {
    if (
      duplicate.question !== parsed.question ||
      JSON.stringify(duplicate.options) !== JSON.stringify(parsed.options) ||
      duplicate.recommended !== parsed.recommended ||
      duplicate.context !== parsed.context ||
      duplicate.creator.sessionId !== creator.sessionId ||
      duplicate.sourceRevision !== (parsed.revision ?? null) ||
      duplicate.originalAnchor?.from !== parsed.from ||
      duplicate.originalAnchor?.to !== parsed.to ||
      duplicate.originalAnchor?.quote !== parsed.expectedText
    )
      throw Error("This decision ID already contains another question.");
    return { documentId: parsed.documentId, decision: duplicate };
  }
  let anchor: Anchor | null = null;
  let originalAnchor: Anchor | null = null;
  if (
    parsed.from !== undefined ||
    parsed.to !== undefined ||
    parsed.expectedText !== undefined
  ) {
    if (
      parsed.revision === undefined ||
      parsed.from === undefined ||
      parsed.to === undefined ||
      parsed.expectedText === undefined
    )
      throw Error("Supply the read revision, offsets, and exact passage.");
    const snapshot = context.readSnapshot(parsed.revision);
    if (!snapshot || snapshot.current !== context.model.source)
      throw Error("Read document_read again before anchoring the decision.");
    const original = captureAnchor(snapshot.text.toString(), {
      from: parsed.from,
      to: parsed.to,
    });
    if (original.quote !== parsed.expectedText)
      throw Error("The passage does not match the read snapshot.");
    originalAnchor = original;
    anchor = mapAnchor(context.state.text, original, snapshot.changes);
    if (anchor.status !== "attached")
      throw Error("The passage changed. Read document_read again.");
  }
  const decision = decisionSchema.parse({
    id: parsed.decisionId,
    question: parsed.question,
    options: parsed.options,
    recommended: parsed.recommended,
    context: parsed.context,
    anchor,
    originalAnchor,
    sourceRevision: parsed.revision ?? null,
    creator,
    createdAt: new Date().toISOString(),
    status: "open",
    answer: null,
    acknowledgement: null,
    supersededBy: null,
    reason: null,
  });
  context.mutate(() => {
    if (decision.anchor)
      context.model.restoreAnchors({ [decision.id]: decision.anchor });
    context.changed({
      ...context.state.metadata,
      decisions: [...context.state.metadata.decisions, decision],
    });
  });
  await context.recover();
  return { documentId: parsed.documentId, decision };
}

async function decisionTransition(
  method: "decision_acknowledge" | "decision_withdraw" | "decision_supersede",
  context: ControlContext,
  parameters: unknown,
): Promise<unknown> {
  const parsed = toolSchemas[method].parse(parameters);
  if (method !== "decision_supersede" && parsed.supersededBy !== undefined)
    throw Error("Only supersession accepts a replacement decision.");
  if (method === "decision_acknowledge" && parsed.reason !== undefined)
    throw Error("Acknowledgement retains the human answer.");
  const decision = context.state.metadata.decisions.find(
    (candidate) => candidate.id === parsed.decisionId,
  );
  if (!decision) throw Error("This decision is unavailable.");
  const agent = context.agent();
  if (!agent) throw Error("Connect an agent first.");
  const status =
    method === "decision_acknowledge"
      ? "acknowledged"
      : method === "decision_withdraw"
        ? "withdrawn"
        : "superseded";
  if (decision.status === status) {
    if (
      decision.supersededBy !== (parsed.supersededBy ?? null) ||
      (status !== "acknowledged" && decision.reason !== parsed.reason)
    )
      throw Error("This decision already has another outcome.");
    return { decision };
  }
  if (
    status === "acknowledged"
      ? decision.status !== "answered"
      : decision.status !== "open"
  )
    throw Error("This decision no longer permits that transition.");
  if (status !== "acknowledged" && !parsed.reason)
    throw Error("Give a reason for closing this decision.");
  if (
    status === "superseded" &&
    (!parsed.supersededBy ||
      parsed.supersededBy === decision.id ||
      !context.state.metadata.decisions.some(
        (candidate) =>
          candidate.id === parsed.supersededBy && candidate.status === "open",
      ))
  )
    throw Error("Create a replacement decision in this document first.");
  const next: Decision = {
    ...decision,
    status,
    acknowledgement:
      status === "acknowledged"
        ? { agent, createdAt: new Date().toISOString() }
        : null,
    supersededBy: parsed.supersededBy ?? null,
    reason: parsed.reason ?? null,
  };
  context.changed({
    ...context.state.metadata,
    decisions: context.state.metadata.decisions.map((candidate) =>
      candidate.id === next.id ? next : candidate,
    ),
  });
  await context.recover();
  return { decision: next };
}

export const decisionControls = {
  decisions_list: decisionsList,
  decision_read: decisionRead,
  decision_create: decisionCreate,
  decision_acknowledge: (context: ControlContext, parameters: unknown) =>
    decisionTransition("decision_acknowledge", context, parameters),
  decision_withdraw: (context: ControlContext, parameters: unknown) =>
    decisionTransition("decision_withdraw", context, parameters),
  decision_supersede: (context: ControlContext, parameters: unknown) =>
    decisionTransition("decision_supersede", context, parameters),
};
