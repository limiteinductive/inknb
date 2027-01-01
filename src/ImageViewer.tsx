import { useEffect, useRef, useState } from "react";
import { flushSync } from "react-dom";
import { Button, Dialog, Modal, ModalOverlay } from "react-aria-components";
import { X } from "lucide-react";
import IconButton from "./IconButton";
import "./image-viewer.css";

export default function ImageViewer() {
  const [image, setImage] = useState<{ element: HTMLImageElement; source: string; description: string } | null>(null);
  const [zoom, setZoom] = useState(1);
  const scroller = useRef<HTMLDivElement>(null);
  const zoomTo = (target: number, point?: { x: number; y: number }) => {
    const viewport = scroller.current;
    if (!viewport) return;
    const next = Math.min(8, Math.max(1, target));
    const x = point?.x ?? viewport.scrollLeft + viewport.clientWidth / 2;
    const y = point?.y ?? viewport.scrollTop + viewport.clientHeight / 2;
    const left = viewport.scrollLeft + x * (next / zoom - 1);
    const top = viewport.scrollTop + y * (next / zoom - 1);
    flushSync(() => setZoom(next));
    viewport.scrollTo({ left, top, behavior: "instant" });
  };
  useEffect(() => {
    const open = (event: Event) => {
      const target = event instanceof CustomEvent ? event.detail : event.target;
      if (!(target instanceof HTMLImageElement) || !target.matches(".native-content img, .attached-image img, .response-content img, .preview-capture")) return;
      if (!target.complete || !target.naturalWidth) return;
      event.preventDefault();
      event.stopPropagation();
      setZoom(1);
      setImage({ element: target, source: target.currentSrc || target.src, description: target.alt });
    };
    document.addEventListener("dblclick", open, true);
    window.addEventListener("inknb-image-zoom", open);
    return () => {
      document.removeEventListener("dblclick", open, true);
      window.removeEventListener("inknb-image-zoom", open);
    };
  }, []);
  useEffect(() => {
    const element = image?.element;
    if (!element) return;
    const loaded = () => setImage(current => current?.element === element
      ? { ...current, source: element.currentSrc || element.src, description: element.alt }
      : current);
    element.addEventListener("load", loaded);
    return () => element.removeEventListener("load", loaded);
  }, [image?.element]);
  useEffect(() => {
    if (!image) return;
    const command = (event: Event) => {
      if (!(event instanceof CustomEvent)) return;
      event.preventDefault();
      zoomTo(event.detail === "text-larger" ? zoom * 1.25 : event.detail === "text-smaller" ? zoom / 1.25 : 1);
    };
    window.addEventListener("inknb-text-size", command);
    return () => window.removeEventListener("inknb-text-size", command);
  }, [image, zoom]);
  return (
    <ModalOverlay className="modal-overlay" isOpen={Boolean(image)} onOpenChange={open => { if (!open) setImage(null); }} isDismissable>
      <Modal className="image-viewer">
        <Dialog aria-label={image?.description || "Image preview"}>
          <div ref={scroller} className="image-viewer-scroll" data-zoomed={zoom > 1}>
            <Button
              className="image-viewer-image"
              style={{ width: `${zoom * 100}%`, height: `${zoom * 100}%` }}
              aria-label={zoom > 1 ? "Fit image to window" : "Zoom in"}
              aria-pressed={zoom > 1}
              data-inknb-control="image.zoom"
              onPress={({ x, y }) => zoomTo(zoom > 1 ? 1 : 2, { x, y })}
            >
              {image && <img src={image.source} alt={image.description} draggable={false} />}
            </Button>
          </div>
          <div className="image-viewer-close">
            <IconButton icon={X} appearance="glyph" label="Close image preview" agentControl="image.close" onPress={() => setImage(null)} />
          </div>
        </Dialog>
      </Modal>
    </ModalOverlay>
  );
}
