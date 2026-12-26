import type { EventInput } from "../automation";
import type {
  AgentIdentity,
  Anchor,
  Binding,
  Message,
  Metadata,
} from "../domain";
import type { NativeDocumentModel } from "../native-model";
import type { PassageSource } from "../passage-reference";
import type { DocumentHost, ReadSnapshot, SessionState } from "../session-types";

export type DocumentControlMethod =
  | "passage_reference_create"
  | "history_read"
  | "revision_read"
  | "page_read"
  | "page_publish"
  | "object_move"
  | "document_delete"
  | "document_read"
  | "document_format"
  | "object_edit"
  | "aside_read"
  | "aside_link"
  | "conversation_resolve"
  | "image_read"
  | "preview_capture_read"
  | "preview_read"
  | "preview_build"
  | "preview_publish"
  | "request_retry"
  | "requests_list"
  | "annotations_list"
  | "annotation_read"
  | "annotation_resolve"
  | "agents_read"
  | "agent_default"
  | "agent_disconnect"
  | "decisions_list"
  | "decision_read"
  | "decision_create"
  | "decision_acknowledge"
  | "decision_withdraw"
  | "decision_supersede"
  | "agent_connect"
  | "component_read"
  | "component_mount"
  | "component_update"
  | "component_unmount"
  | "request_delivered"
  | "conversation_reply"
  | "edit_withdraw"
  | "edit_propose"
  | "edit_apply"
  | "figure_propose"
  | "table_propose"
  | "annotation_create"
  | "source_review"
  | "anchor_suggest"
  | "source_attach"
  | "document_move"
  | "document_save";

export interface ControlContext {
  readonly state: SessionState;
  readonly model: NativeDocumentModel;
  readonly host: DocumentHost | undefined;
  readonly agentAccess: "read" | "edit";
  readonly callerAgentId: string | undefined;
  readonly tainted: boolean;
  changed(metadata?: Metadata): void;
  discardEvents(predicate: (event: EventInput) => boolean): void;
  isSourceCommitted(messageId: string, sourceId: string): boolean;
  mutate<T>(action: () => T): T;
  recover(): Promise<void>;
  agent(requestId?: string): AgentIdentity | null;
  currentPassage(source: PassageSource): PassageSource;
  readSnapshot(revision: number): ReadSnapshot | undefined;
  recordReadSnapshot(): void;
  reply(
    target: { requestId?: string; threadId?: string },
    messageId: string,
    content: string,
    awaitingHuman?: boolean,
    details?: string,
    lifecycle?: Pick<
      Message,
      "status" | "continuedIn" | "references" | "annotations"
    >,
  ): Promise<unknown>;
  deliver(requestId: string): Promise<void>;
  bind(binding: Binding | null, documentId: string): Promise<void>;
  proposal(
    proposalId: string,
    accept: boolean,
    actor?: string,
  ): Promise<"applied" | "rejected" | "conflict">;
  reanchor(threadId: string, anchor: Anchor): void;
  markDelivered(requestId: string): void;
  moveDocument(parsed: {
    documentId: string;
    revision: number;
    path: string;
  }): Promise<{ documentId: string; path: string | null }>;
  saveDocument(parsed: {
    path?: string;
  }): Promise<{ saved: boolean; path: string | null }>;
  invokeControl(
    method: DocumentControlMethod,
    parameters: unknown,
  ): Promise<unknown>;
}

export type ControlHandler = (
  context: ControlContext,
  parameters: unknown,
) => Promise<unknown>;
