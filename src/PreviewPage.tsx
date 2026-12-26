import { useCallback, useEffect, useLayoutEffect, useRef, useState } from "react";
import Preview from "./Preview";
import { documentScroll } from "./document-scroll";
import type { WritingSurface } from "./document-surface";
import type { PreviewAction, PreviewInfo } from "./preview-model";
import { useDocumentSession, useSession } from "./use-session";
import { workspace } from "./window-workspace";
import "./preview-page.css";

export default function PreviewPage() {
  const session = useDocumentSession();
  const state = useSession();
  const root = useRef<HTMLDivElement>(null);
  const [information, setInformation] = useState<PreviewInfo | null>(null);
  const [failure, setFailure] = useState<{
    artifactId: string;
    error: string;
  } | null>(null);
  const { documentId } = state.metadata;
  const scrollTop = useRef(
    workspace.getSnapshot().documents.find((entry) => entry.id === documentId)
      ?.scrollTop ?? 0,
  );
  const opened = useRef(false);
  useLayoutEffect(() => {
    const element = root.current!;
    const surface: WritingSurface = {
      dom: element,
      coordsAtPos: () => element.getBoundingClientRect(),
      anchorBounds: () => element.getBoundingClientRect(),
      passageElement: () => element,
      scrollToSource: () => undefined,
      requestMeasure: () => undefined,
      focus: () =>
        element
          .querySelector<HTMLElement>(".pdf-preview, .preview-panel")
          ?.focus({ preventScroll: true }),
    };
    session.writingSurface = surface;
    return () => {
      if (session.writingSurface === surface) session.writingSurface = null;
      session.update({
        mainPreview: { artifactId: null, location: null, selection: null },
      });
    };
  }, [session]);
  const activeThread = useRef(state.activeThread);
  useEffect(() => {
    if (activeThread.current === state.activeThread) return;
    activeThread.current = state.activeThread;
    const { mainPreview } = session.getSnapshot();
    if (mainPreview.location)
      session.update({ mainPreview: { ...mainPreview, location: null } });
  }, [session, state.activeThread]);
  const onAction = useCallback(
    (action: PreviewAction) => {
      const { mainPreview } = session.getSnapshot();
      if (action.kind === "loading" && opened.current)
        scrollTop.current = documentScroll(root.current!).scrollTop;
      if (action.kind === "ready") {
        setInformation(action.information);
        setFailure(null);
        opened.current = true;
        requestAnimationFrame(() => {
          if (root.current && !session.getSnapshot().mainPreview.location)
            session.restoreSourceScroll(scrollTop.current);
        });
      }
      if (action.kind === "failed") setFailure(action);
      if (action.kind === "ready" || action.kind === "failed")
        void session
          .request({ kind: "preview-status", documentId, action })
          .catch((error) => session.fail(error));
      if (action.kind === "error") session.fail(action.error);
      if (action.kind === "selected")
        session.update({
          mainPreview: {
            ...mainPreview,
            selection: {
              information: action.information,
              anchor: action.anchor,
              bounds: action.bounds,
            },
          },
        });
      if (action.kind === "clear")
        session.update({ mainPreview: { ...mainPreview, selection: null } });
      if (action.kind === "latest")
        session.update({
          mainPreview: { artifactId: null, location: null, selection: null },
        });
      if (action.kind === "aside")
        session.startPreviewComment(action.anchor, action.information);
    },
    [session, documentId],
  );
  const desired =
    state.mainPreview.artifactId ?? state.metadata.preview?.artifactId;
  const error = failure?.artifactId === desired ? failure?.error : null;
  return (
    <div
      ref={root}
      className="preview-page"
      style={
        information || error
          ? undefined
          : { minHeight: scrollTop.current + window.innerHeight }
      }
    >
      {error && !information && (
        <p className="preview-page-error" role="alert">
          {error}
        </p>
      )}
      <Preview
        active
        embedded
        state={{
          ...state,
          title: workspace.documentTitle(documentId),
          previewArtifactId: state.mainPreview.artifactId,
          previewInformation: information,
          previewSelection: state.mainPreview.selection,
          previewLocation: state.mainPreview.location,
          previewRuntime:
            error && desired
              ? { artifactId: desired, status: "error", error }
              : null,
        }}
        onAction={onAction}
      />
    </div>
  );
}
