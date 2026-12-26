import type { ChangeDesc, Text } from "@codemirror/state";
import type { z } from "zod";
import type { EventInput } from "./automation";
import type { AsideConnection } from "./aside-reference";
import type { PageDraft } from "./document-page";
import type {
  Anchor,
  AsideReference,
  Metadata,
  Preferences,
  Selection,
  Thread,
} from "./domain";
import type { HistoryChange } from "./history";
import type { AsideDraft } from "./images";
import type { PreviewAnchor, PreviewInfo } from "./preview-model";
import type { asideReaderSchema } from "./spaces";

export interface LoadedDocument {
  path: string;
  text: string;
  metadata: unknown;
  hash: string;
  sidecarHash: string | null;
}

export interface Snapshot {
  baseText?: string | null;
  path: string | null;
  text: string;
  metadata: Metadata;
  expectedHash: string | null;
  expectedSidecarHash: string | null;
  events: EventInput[];
  history?: HistoryChange[];
  saveEvent: EventInput | null;
}

export interface Bootstrap {
  profile?: string | null;
  configuration: unknown;
  recovery: Snapshot | null;
  recoveries?: Snapshot[];
  library?: unknown;
  lastPath: string | null;
  requestedPath?: string | null;
  commandPath: string;
  codexPath: string | null;
  socketPath: string;
}

export interface EditorPublication {
  actor: string;
  text: string;
  composerAnchor: Anchor | null;
}

export interface Inspection {
  document: { hash: string | null; sidecarHash: string | null } | null;
  sources: Record<string, string | null>;
}

export interface SavedDocument {
  hash: string;
  sidecarHash: string;
}

export interface SessionState {
  profile: string | null;
  ready: boolean;
  epoch: number;
  text: string;
  metadata: Metadata;
  asideReferences: Record<string, AsideConnection[]>;
  path: string | null;
  selection: Selection;
  preferences: Preferences;
  dirty: boolean;
  saving: boolean;
  status: string;
  error: string | null;
  externalChange: boolean;
  activeThread: string | null;
  asidesOpen: boolean;
  asideNarrow: boolean;
  asideReader: z.infer<typeof asideReaderSchema>;
  threadExpansions: Record<string, boolean>;
  composer: boolean;
  drafts: Record<string, AsideDraft>;
  threadReads: Record<string, string>;
  composerAnchor: Anchor | null;
  composerPreviewAnchor: PreviewAnchor | null;
  composerTop: number | null;
  outlineOpen: boolean | null;
  reviewOpen: boolean;
  reviewEarlier: boolean;
  reviewProposalId: string | null;
  pageVisible: boolean;
  pageDrafts: Record<string, PageDraft>;
  previewInformation: PreviewInfo | null;
  previewSelection: {
    anchor: PreviewAnchor;
    bounds: { left: number; top: number; right: number; bottom: number };
  } | null;
  previewRuntime: {
    artifactId: string;
    status: "loading" | "ready" | "error";
    error: string | null;
  } | null;
  previewArtifactId: string | null;
  previewLocation: PreviewAnchor | null;
  mainPreview: MainPreview;
  focus: boolean;
  previewHost: "main" | "detached";
  sourceScrollTop: number;
  pendingSource?: {
    baseText: string;
    text: string;
    steps: unknown[];
    selection: unknown;
  } | null;
  commandPath: string;
  codexPath: string;
  socketPath: string;
}

export interface MainPreview {
  artifactId: string | null;
  location: PreviewAnchor | null;
  selection: {
    information: PreviewInfo;
    anchor: PreviewAnchor;
    bounds: { left: number; top: number; right: number; bottom: number };
  } | null;
}

export interface AsideViewContext {
  revision: number;
  selection: Selection;
  composerAnchor: Anchor | null;
  composerPreviewAnchor: PreviewAnchor | null;
  drafts: Record<string, AsideDraft>;
}

export interface CommentReceipt {
  threadId: string;
}

export interface DocumentHost {
  activate(identity: string): void;
  documentTitle(identity: string): string;
  detachPreview(identity: string): Promise<void>;
  dockPreview(): Promise<void>;
  closePreview(): Promise<void>;
  publishPreview(identity: string): void;
  openDocument(path?: string): Promise<void>;
  newDocument(): Promise<unknown>;
  close(): Promise<void>;
  beforeNavigation(): void;
  afterNavigation(): void;
  readAside(reference: AsideReference): {
    thread: Thread;
    documentId: string;
    title: string;
    references: AsideConnection[];
    pendingSuggestions: string[];
  };
  openAside(reference: AsideReference): void;
}

export interface ReadSnapshot {
  text: Text;
  current: Text;
  changes: ChangeDesc;
}
