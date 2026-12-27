import { useCallback, useEffect, useLayoutEffect, useRef, useState } from "react";
import type { ReactNode } from "react";
import { flushSync } from "react-dom";
import { Button } from "react-aria-components";
import { MessageSquare, MessageSquarePlus, MessagesSquare } from "lucide-react";
import { Aside, perform } from "./ProjectAside";
import { workspace } from "./window-workspace";
import type { ChatComment, ProjectAgent, ProjectAside } from "./project";
import IconButton from "./IconButton";
import "./chat-comments.css";

type Passage = NonNullable<ReturnType<typeof selectedPassage>>;
const drafts = new Map<string, { passage: Passage; text: string }>();

const highlightName = "inknb-chat-comment";
const highlighted = new Map<string, Map<string, Range>>();
const active = new Map<string, Range>();
const lastOpened = new WeakMap<Element, HTMLElement>();

function paintHighlights() {
  const ranges = [...highlighted.values()].flatMap(group => [...group.values()]);
  CSS.highlights?.set(highlightName, new Highlight(...ranges));
  CSS.highlights?.set("inknb-chat-active", new Highlight(...active.values()));
}

function passageRange(root: HTMLElement, from: number, to: number): Range {
  const range = document.createRange();
  range.selectNodeContents(root);
  const walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT);
  let offset = 0;
  for (let node = walker.nextNode(); node; node = walker.nextNode()) {
    const end = offset + (node as Text).length;
    if (from >= offset && from < end) range.setStart(node, from - offset);
    if (to > offset && to <= end) range.setEnd(node, to - offset);
    offset = end;
  }
  return range;
}

function selectedPassage(root: HTMLElement) {
  const selection = window.getSelection();
  if (!selection || selection.isCollapsed) return null;
  const range = selection.getRangeAt(0).cloneRange();
  if (!root.contains(range.startContainer)) return null;
  if (!root.contains(range.endContainer)) range.setEnd(root, root.childNodes.length);
  const text = range.toString();
  if (!text.trim()) return null;
  const before = document.createRange();
  before.selectNodeContents(root);
  before.setEnd(range.startContainer, range.startOffset);
  const from = before.toString().length + text.length - text.trimStart().length;
  const to = from + text.trim().length;
  return { from, to, quote: text.trim().replaceAll("\u00a0", " ") };
}

function passageBlock(root: HTMLElement, range: Range) {
  const end = range.endContainer;
  const element = end instanceof Element ? end : end.parentElement;
  const block = element?.closest<HTMLElement>(".response-content > *, .response-content li, .chat-question");
  return block && root.contains(block) ? block : null;
}

export function CommentableText({
  messageId,
  asides,
  author,
  legacy,
  children,
}: {
  messageId: string;
  asides: ProjectAside[];
  author?: ProjectAgent;
  legacy: ChatComment[];
  children: ReactNode;
}) {
  const body = useRef<HTMLDivElement>(null);
  const draft = drafts.get(messageId);
  const [passage, setPassage] = useState<Passage | null>(draft?.passage ?? null);
  const [writing, setWriting] = useState(!!draft);
  const [text, setText] = useState(draft?.text ?? "");
  const [saving, setSaving] = useState(false);
  const [open, setOpen] = useState<string | null>(null);
  const panel = useRef<HTMLDivElement>(null);
  const [positions, setPositions] = useState<Record<string, number>>({});
  const [place, setPlace] = useState({ top: 0, left: 0 });
  const current = asides.find(aside => aside.id === open);
  const close = useCallback(() => {
    drafts.delete(messageId);
    setPassage(null);
    setWriting(false);
    setText("");
    setOpen(null);
  }, [messageId]);

  useEffect(() => {
    if (writing) return;
    const read = () => setPassage(body.current && selectedPassage(body.current));
    const clear = () => {
      if (window.getSelection()?.isCollapsed) setPassage(null);
    };
    const released = () => requestAnimationFrame(read);
    const extended = (event: KeyboardEvent) => {
      if (event.shiftKey || event.key === "Shift") read();
    };
    document.addEventListener("pointerup", released);
    document.addEventListener("keyup", extended);
    document.addEventListener("selectionchange", clear);
    return () => {
      document.removeEventListener("pointerup", released);
      document.removeEventListener("keyup", extended);
      document.removeEventListener("selectionchange", clear);
    };
  }, [writing]);

  useEffect(() => {
    if (!passage || writing) return;
    const type = (event: KeyboardEvent) => {
      if (event.key === "Escape") {
        window.getSelection()?.removeAllRanges();
        return;
      }
      const field = document.activeElement?.closest("input, textarea, [contenteditable]");
      if (field || event.metaKey || event.ctrlKey || event.altKey) return;
      if (event.key.length !== 1 || event.key === " ") return;
      flushSync(() => setWriting(true));
    };
    window.addEventListener("keydown", type);
    return () => window.removeEventListener("keydown", type);
  }, [passage, writing]);

  useLayoutEffect(() => {
    const root = body.current;
    if (!root || (!passage && !asides.length)) return;
    const thread = panel.current;
    let block: HTMLElement | null = null;
    const clearSpace = () => {
      block?.style.removeProperty("--comment-space");
      block?.removeAttribute("data-comment-end");
      thread?.removeAttribute("data-inline");
    };
    const measure = () => {
      const bounds = root.getBoundingClientRect();
      const marks = new Map<string, Range>();
      active.delete(messageId);
      const ranges = asides.map(aside => {
        const { from, to } = aside.passage!;
        const range = passageRange(root, from, to);
        if (!aside.resolved || aside.id === open) marks.set(aside.id, range);
        if (!writing && aside.id === open) active.set(messageId, range);
        return { id: aside.id, top: (range.getClientRects()[0]?.top ?? bounds.top) - bounds.top };
      });
      let next = 0;
      const offsets: Record<string, number> = {};
      for (const { id, top } of ranges.sort((a, b) => a.top - b.top)) {
        offsets[id] = Math.max(top, next);
        next = offsets[id] + 28;
      }
      setPositions(offsets);
      if (passage) {
        const range = passageRange(root, passage.from, passage.to);
        const first = range.getClientRects()[0] ?? range.getBoundingClientRect();
        setPlace({ top: first.top - bounds.top, left: first.left - bounds.left });
        if (writing) active.set(messageId, range);
      }
      const selected = active.get(messageId);
      if (thread && selected) {
        const room = getComputedStyle(thread).getPropertyValue("--comment-margin").trim() === "1";
        const anchor = !room ? passageBlock(root, selected) : null;
        if (block !== anchor) clearSpace();
        block = anchor;
        if (block) {
          thread.setAttribute("data-inline", "");
          block.setAttribute("data-comment-end", "");
          const rect = block.getBoundingClientRect();
          thread.style.setProperty("--comment-top", `${rect.bottom - bounds.top}px`);
          thread.style.setProperty("--comment-left", `${Math.min(32, Math.max(0, rect.left - bounds.left))}px`);
          block.style.setProperty("--comment-space", `${thread.offsetHeight}px`);
        }
      }
      highlighted.set(messageId, marks);
      paintHighlights();
    };
    measure();
    const observer = new ResizeObserver(measure);
    observer.observe(root);
    if (thread) observer.observe(thread);
    return () => {
      clearSpace();
      observer.disconnect();
      highlighted.delete(messageId);
      active.delete(messageId);
      paintHighlights();
    };
  }, [messageId, asides, passage, writing, open, children]);

  useLayoutEffect(() => {
    const node = panel.current;
    if (!node) return;
    const page = node.closest(".project-page");
    const composer = page?.querySelector(".chat-composer");
    if (!page || !composer) return;
    const reveal = () => {
      const rect = node.getBoundingClientRect();
      const bottom = composer.getBoundingClientRect().top - 16;
      const top = page.getBoundingClientRect().top + 60;
      if (rect.top < top) page.scrollTop += rect.top - top;
      else if (rect.bottom > bottom) page.scrollTop += Math.min(rect.top - top, rect.bottom - bottom);
    };
    const remember = () => lastOpened.set(page, node);
    remember();
    node.addEventListener("focusin", remember);
    reveal();
    let visible = true;
    const trackVisibility = () => {
      const rect = node.getBoundingClientRect();
      visible = rect.bottom > page.getBoundingClientRect().top && rect.top < composer.getBoundingClientRect().top;
    };
    page.addEventListener("scroll", trackVisibility);
    const observer = new ResizeObserver(() => {
      if (lastOpened.get(page) === node && visible) reveal();
    });
    observer.observe(node);
    observer.observe(page);
    return () => {
      observer.disconnect();
      page.removeEventListener("scroll", trackVisibility);
      node.removeEventListener("focusin", remember);
      if (lastOpened.get(page) === node) lastOpened.delete(page);
    };
  }, [writing, current?.id, open]);

  const add = async () => {
    if (!passage || !text.trim() || saving) return;
    const id = crypto.randomUUID();
    setSaving(true);
    try {
      await perform({ kind: "note-add", id, targetId: messageId, passage, text });
      close();
      setOpen(id);
    } catch (error) {
      workspace.fail(error);
    } finally {
      setSaving(false);
    }
  };

  const toggle = (id: string) => setOpen(open === id ? null : id);
  const expanded = writing || !!current || open === "legacy";
  return (
    <div className="chat-commentable" data-expanded={expanded || undefined}
      data-marked={asides.length > 0 || undefined}
      onKeyDown={event => {
        if (event.key === "Escape" && !saving) close();
      }}>
      <div className="chat-comment-source" ref={body}
        onClick={event => {
          if (writing || !window.getSelection()?.isCollapsed || (event.target as Element).closest("a")) return;
          for (const [id, range] of highlighted.get(messageId) ?? []) {
            if ([...range.getClientRects()].some(rect =>
              rect.left <= event.clientX && event.clientX <= rect.right &&
              rect.top <= event.clientY && event.clientY <= rect.bottom)) {
              toggle(id);
              return;
            }
          }
        }}
        style={{ minHeight: asides.length ? Math.max(...Object.values(positions), 0) + 28 : undefined }}>
        {children}
      </div>
      {asides.map((aside, index) => (
        <div className="chat-comment-pin" key={aside.id} style={{ top: positions[aside.id] ?? 0 }}
          data-answer={!aside.resolved && aside.messages.at(-1)?.author === "agent" || undefined}
          data-resolved={aside.resolved || undefined}>
          <IconButton icon={aside.messages.length > 1 ? MessagesSquare : MessageSquare} appearance="glyph" active={!writing && open === aside.id}
            label={`${open === aside.id ? "Hide" : "Show"} comment ${index + 1}: ${aside.passage!.quote.slice(0, 52)}`}
            disabled={writing} onPress={() => toggle(aside.id)} />
        </div>
      ))}
      {legacy.length > 0 && (
        <Button className="text-button" isDisabled={writing} aria-expanded={open === "legacy"}
          onPress={() => toggle("legacy")}>
          {legacy.length} {legacy.length === 1 ? "comment" : "comments"}
        </Button>
      )}
      {passage && !writing && (
        <button
          type="button"
          className="chat-comment-open"
          style={{ insetBlockStart: place.top, insetInlineStart: `min(${place.left}px, 100% - 108px)` }}
          onPointerUp={(event) => event.stopPropagation()}
          onMouseDown={(event) => event.preventDefault()}
          onClick={() => setWriting(true)}
        >
          <MessageSquarePlus size={14} strokeWidth={1.6} aria-hidden="true" />
          Comment
        </button>
      )}
      {expanded && (
        <div className="chat-comment-thread" ref={panel}
          style={{ "--passage-top": `${writing ? place.top : positions[open ?? ""] ?? 0}px` } as React.CSSProperties}>
          {passage && writing ? (
            <div className="project-aside">
              <span className="task-prose" data-value={text || "Add a note"}>
                <textarea
                  aria-label="Add a note"
                  placeholder="Add a note"
                  rows={1}
                  autoFocus
                  maxLength={4000}
                  readOnly={saving}
                  value={text}
                  onChange={(event) => {
                    const value = event.target.value;
                    setText(value);
                    if (value) drafts.set(messageId, { passage, text: value });
                    else drafts.delete(messageId);
                  }}
                  onKeyDown={(event) => {
                    if (event.nativeEvent.isComposing) return;
                    if (event.key === "Enter" && !event.shiftKey) {
                      event.preventDefault();
                      void add();
                    }
                  }}
                />
              </span>
              <footer>
                <Button className="task-button" isDisabled={saving} onPress={close}>Cancel</Button>
                <Button className="task-button task-primary" isDisabled={saving || !text.trim()} onPress={() => void add()}>
                  Save note
                </Button>
              </footer>
            </div>
          ) : current ? (
            <Aside key={current.id} aside={current} author={author} />
          ) : (
            <CommentList comments={legacy} />
          )}
        </div>
      )}
    </div>
  );
}

export function CommentList({ comments }: { comments: ChatComment[] }) {
  if (!comments.length) return null;
  return (
    <ul className="chat-comments" aria-label="Comments">
      {comments.map((comment, index) => (
        <li key={index}>
          <blockquote title={comment.quote}>{comment.quote}</blockquote>
          <p>{comment.text}</p>
        </li>
      ))}
    </ul>
  );
}
