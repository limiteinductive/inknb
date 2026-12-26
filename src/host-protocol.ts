import { z } from "zod";
import type { Decision, Metadata, Preferences } from "./domain";
import type { NativeDocument } from "./native-schema";
import type { DocumentState, DocumentPublication } from "./document-publication";
import type { LibraryEntry, LibraryNode } from "./workspace";
import { spaceWindowSchema } from "./spaces";
import type { SpacesState } from "./spaces";
import { bindingSchema, asideReferenceSchema } from "./domain";
import { asideActionSchema } from "./aside-actions";
import { documentViewSchema } from "./spaces";
import { previewStatusSchema } from "./preview-model";
import { resourceActionSchema } from "./resources";
import { humanProjectActionSchema } from "./project";

export const hostRequestSchema = z.discriminatedUnion("kind", [
  z.object({
    kind: z.literal("acknowledge"),
    versions: z.record(z.string().uuid(), z.object({
      epoch: z.string().uuid(),
      version: z.number().int().nonnegative(),
    })),
  }),
  z.object({
    kind: z.literal("snapshot"),
    activeId: z.string().uuid().nullable(),
    restoring: z.boolean(),
    readers: z.array(z.string().uuid()),
    versions: z.record(
      z.string().uuid(),
      z.object({
        epoch: z.string().uuid(),
        version: z.number().int().nonnegative(),
        publication: z.number().int().nonnegative(),
        pending: z.boolean(),
      }),
    ),
  }),
  z.object({
    kind: z.literal("window"),
    patch: spaceWindowSchema.omit({ id: true, spaceId: true }).partial(),
  }),
  z.object({ kind: z.literal("spaces") }),
  z.object({ kind: z.literal("project"), action: humanProjectActionSchema }),
  z.object({ kind: z.literal("boundary") }),
  z.object({ kind: z.literal("pomodoro"), running: z.boolean() }),
  z.object({ kind: z.literal("search"), query: z.string() }),
  z.object({ kind: z.literal("decision-answer"), documentId: z.string().uuid(), decisionId: z.string().uuid(), option: z.number().int().nonnegative().nullable(), text: z.string() }),
  z.object({
    kind: z.literal("preview-status"),
    documentId: z.string().uuid(),
    action: previewStatusSchema,
  }),
  z.object({ kind: z.literal("open-aside"), reference: asideReferenceSchema }),
  z.object({ kind: z.literal("open-document"), documentId: z.string().uuid() }),
  z.object({ kind: z.literal("resource"), documentId: z.string().uuid(), action: resourceActionSchema }),
  z.object({ kind: z.literal("move-node"), documentId: z.string().uuid(), revision: z.number().int().nonnegative(), identity: z.string().uuid(), parentIdentity: z.string().uuid(), beforeIdentity: z.string().uuid().nullable() }),
  z.object({ kind: z.literal("insert-note"), documentId: z.string().uuid(), revision: z.number().int().nonnegative(), parentIdentity: z.string().uuid() }),
  z.object({
    kind: z.literal("create-space"),
    title: z.string().trim().min(1),
    documentIds: z.array(z.string().uuid()),
    homeId: z.string().uuid().nullable(),
  }),
  z.object({
    kind: z.literal("update-space"),
    spaceId: z.string().uuid(),
    title: z.string().trim().min(1),
    documentIds: z.array(z.string().uuid()),
    homeId: z.string().uuid().nullable(),
  }),
  z.object({
    kind: z.literal("open-space"),
    spaceId: z.string().uuid(),
    newWindow: z.boolean(),
  }),
  z.object({
    kind: z.literal("pin"),
    documentId: z.string().uuid(),
    pinned: z.boolean(),
  }),
  z.object({
    kind: z.literal("library"),
    method: z.string(),
    parameters: z.record(z.string(), z.unknown()),
  }),
  z.object({
    kind: z.literal("document"),
    documentId: z.string().uuid(),
    method: z.string(),
    parameters: z.record(z.string(), z.unknown()),
  }),
  z.object({
    kind: z.literal("aside"),
    documentId: z.string().uuid(),
    revision: z.number().int().nonnegative(),
    view: documentViewSchema,
    action: asideActionSchema,
  }),
  z.object({
    kind: z.literal("binding"),
    documentId: z.string().uuid(),
    binding: bindingSchema.nullable(),
  }),
  z.object({
    kind: z.literal("permission"),
    documentId: z.string().uuid(),
    permission: z.enum(["read", "edit"]).nullable(),
  }),
  z.object({
    kind: z.literal("steps"),
    documentId: z.string().uuid(),
    epoch: z.string().uuid(),
    version: z.number().int().nonnegative(),
    steps: z.array(z.unknown()).min(1),
    selection: z.unknown(),
  }),
  z.object({ kind: z.enum(["undo", "redo"]), documentId: z.string().uuid() }),
  z.object({ kind: z.literal("close-window") }),
  z.object({ kind: z.literal("quit") }),
]);
export type HostRequest = z.infer<typeof hostRequestSchema>;
export type DocumentExchange = {
  publication: number;
  epoch: string;
  version: number;
  steps: unknown[];
  clients: string[];
} & (
  | {
      reset: true;
      state: DocumentState & { metadata: Metadata & { nativeDocument: NativeDocument } };
    }
  | {
      reset: false;
      update: DocumentPublication;
    }
);
export interface DocumentDecision {
  documentId: string;
  path: string | null;
  decision: Decision;
}

export interface HostSnapshot {
  decisions: DocumentDecision[];
  spaces: SpacesState;
  windowId: string;
  activityKey: string | null;
  preferences: Preferences;
  profile: string | null;
  documents: Record<string, DocumentExchange>;
  library: {
    documents: LibraryEntry[];
    collections: LibraryNode[];
    error: string | null;
  };
}
