import { invoke } from "@tauri-apps/api/core";
import { documentAuthoring, documentOutline } from "../document-structure";
import { historyPageSchema, historyRevisionSchema } from "../history";
import { nativeObject } from "../native-schema";
import { textFingerprint } from "../preview-model";
import { toolSchemas } from "../tool-contract";
import type { ControlContext } from "./context";

async function historyOrRevisionRead(
  method: "history_read" | "revision_read",
  context: ControlContext,
  parameters: unknown,
): Promise<unknown> {
  await context.recover();
  const query =
    method === "history_read"
      ? toolSchemas.history_read.parse(parameters)
      : toolSchemas.revision_read.parse(parameters);
  if (query.documentId && query.documentId !== context.state.metadata.documentId)
    throw Error("The document identity changed.");
  const result = await invoke(method, {
    query: { ...query, documentId: context.state.metadata.documentId },
  });
  return method === "history_read"
    ? historyPageSchema.parse(result)
    : historyRevisionSchema.parse(result);
}

async function documentDelete(
  context: ControlContext,
  parameters: unknown,
): Promise<unknown> {
  const parsed = toolSchemas.document_delete.parse(parameters);
  if (!context.agent() || context.agentAccess !== "edit")
    throw Error(
      "Connect an agent with document edit permission before deleting a document.",
    );
  const epoch = context.state.epoch;
  if (
    parsed.documentId !== context.state.metadata.documentId ||
    parsed.revision !== context.state.metadata.revision ||
    parsed.textHash !== (await textFingerprint(context.state.text))
  )
    throw Error(
      "The document changed. Read document_read again before deleting it.",
    );
  if (!context.agent() || context.agentAccess !== "edit")
    throw Error(
      "Connect an agent with document edit permission before deleting a document.",
    );
  if (
    context.state.epoch !== epoch ||
    parsed.documentId !== context.state.metadata.documentId ||
    parsed.revision !== context.state.metadata.revision
  )
    throw Error(
      "The document changed. Read document_read again before deleting it.",
    );
  return { documentId: parsed.documentId };
}

async function documentRead(
  context: ControlContext,
  parameters: unknown,
): Promise<unknown> {
  toolSchemas.document_read.parse(parameters);
  context.recordReadSnapshot();
  const metadata = { ...context.state.metadata };
  delete metadata.nativeDocument;
  const snapshot = {
    documentId: context.state.metadata.documentId,
    path: context.state.path,
    text: context.state.text,
    revision: context.state.metadata.revision,
    selection: context.state.selection,
    native: {
      format: context.model.state.doc.attrs.format,
      content: nativeObject(context.model.state.doc),
      outline: documentOutline(
        context.model.state.doc,
        context.model.projection,
      ),
      authoring: documentAuthoring,
    },
    metadata: {
      ...metadata,
      agentAccess: context.agentAccess,
      agentAccessOverride: context.state.metadata.agentAccess,
    },
  };
  return { ...snapshot, textHash: await textFingerprint(snapshot.text) };
}

async function documentFormat(
  context: ControlContext,
  parameters: unknown,
): Promise<unknown> {
  const parsed = toolSchemas.document_format.parse(parameters);
  if (
    parsed.documentId !== context.state.metadata.documentId ||
    parsed.revision !== context.state.metadata.revision
  )
    throw Error("The document changed. Read document_read again.");
  if (parsed.format !== context.model.state.doc.attrs.format)
    context.mutate(() => {
      context.model.applySource([], undefined, parsed.format);
    });
  await context.recover();
  return {
    documentId: parsed.documentId,
    revision: context.state.metadata.revision,
    format: context.model.state.doc.attrs.format,
  };
}

async function documentMove(
  context: ControlContext,
  parameters: unknown,
): Promise<unknown> {
  return context.moveDocument(toolSchemas.document_move.parse(parameters));
}

async function documentSave(
  context: ControlContext,
  parameters: unknown,
): Promise<unknown> {
  return context.saveDocument(toolSchemas.document_save.parse(parameters));
}

export const documentControls = {
  history_read: (context: ControlContext, parameters: unknown) =>
    historyOrRevisionRead("history_read", context, parameters),
  revision_read: (context: ControlContext, parameters: unknown) =>
    historyOrRevisionRead("revision_read", context, parameters),
  document_delete: documentDelete,
  document_read: documentRead,
  document_format: documentFormat,
  document_move: documentMove,
  document_save: documentSave,
};
