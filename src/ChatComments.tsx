import { useCallback, useEffect, useLayoutEffect, useRef, useState } from "react";
import type { ReactNode } from "react";
import { flushSync } from "react-dom";
import { Button } from "react-aria-components";
import { MessageSquarePlus, X } from "lucide-react";
import type { ChatComment } from "./project";
import IconButton from "./IconButton";
import "./chat-comments.css";

export interface CommentDraft extends ChatComment {
  id: string;
  from: number;
  to: number;
}

const highlightName = "inknb-chat-comment";
const highlighted = new Map<string, Range[]>();

function paintHighlights() {
  CSS.highlights?.set(highlightName, new Highlight(...[...highlighted.values()].flat()));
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
  const quote = selection.toString().replaceAll("\u00a0", " ").trim();
  const text = range.toString();
  if (!text.trim() || !quote) return null;
  const before = document.createRange();
  before.selectNodeContents(root);
  before.setEnd(range.startContainer, range.startOffset);
  const from = before.toString().length + text.length - text.trimStart().length;
  const to = from + text.trim().length;
  const contained = root.contains(selection.getRangeAt(0).endContainer);
  return { from, to, quote: (contained ? quote : text.trim()).slice(0, 2000) };
}

export function CommentableText({
  messageId,
  drafts,
  onComment,
  children,
}: {
  messageId: string;
  drafts: CommentDraft[];
  onComment: (draft: CommentDraft) => void;
  children: ReactNode;
}) {
  const frame = useRef<HTMLDivElement>(null);
  const body = useRef<HTMLDivElement>(null);
  const [passage, setPassage] = useState<ReturnType<typeof selectedPassage>>(null);
  const [writing, setWriting] = useState(false);
  const [text, setText] = useState("");
  const [place, setPlace] = useState({ top: 0, bottom: 0, left: 0 });
  const close = useCallback(() => {
    setPassage(null);
    setWriting(false);
    setText("");
  }, []);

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
    if (!passage || !body.current || !frame.current) return;
    const bounds = frame.current.getBoundingClientRect();
    const range = passageRange(body.current, passage.from, passage.to);
    const area = range.getBoundingClientRect();
    const first = range.getClientRects()[0] ?? area;
    setPlace({
      top: area.top - bounds.top,
      bottom: area.bottom - bounds.top,
      left: first.left - bounds.left,
    });
  }, [passage]);

  useLayoutEffect(() => {
    if (!body.current) return;
    const root = body.current;
    const marks = [...drafts, ...(passage && writing ? [passage] : [])];
    highlighted.set(
      messageId,
      marks.map(({ from, to }) => passageRange(root, from, to)),
    );
    paintHighlights();
    return () => {
      highlighted.delete(messageId);
      paintHighlights();
    };
  }, [messageId, drafts, passage, writing]);

  const add = () => {
    if (!passage || !text.trim()) return;
    onComment({ ...passage, id: crypto.randomUUID(), messageId, text: text.trim() });
    close();
  };
  return (
    <div className="chat-commentable" ref={frame}>
      <div className="chat-comment-source" ref={body}>
        {children}
      </div>
      {passage && !writing && (
        <button
          type="button"
          className="chat-comment-open"
          style={{ insetBlockStart: place.top, insetInlineStart: place.left }}
          onPointerUp={(event) => event.stopPropagation()}
          onMouseDown={(event) => event.preventDefault()}
          onClick={() => setWriting(true)}
        >
          <MessageSquarePlus size={14} strokeWidth={1.6} aria-hidden="true" />
          Comment
        </button>
      )}
      {passage && writing && (
        <div
          className="chat-comment-field"
          style={{
            insetBlockStart: place.bottom,
            insetInlineStart: `max(0px, min(${place.left}px, 100% - 320px))`,
          }}
        >
          <span className="task-prose" data-value={text || "Comment"}>
            <textarea
              aria-label="Comment"
              placeholder="Comment"
              rows={1}
              autoFocus
              maxLength={4000}
              value={text}
              onChange={(event) => setText(event.target.value)}
              onBlur={() => {
                if (!text.trim()) close();
              }}
              onKeyDown={(event) => {
                if (event.nativeEvent.isComposing) return;
                if (event.key === "Enter" && !event.shiftKey) {
                  event.preventDefault();
                  add();
                }
                if (event.key === "Escape") {
                  event.stopPropagation();
                  close();
                }
              }}
            />
          </span>
          <div>
            <Button className="task-button" onPress={close}>
              Cancel
            </Button>
            <Button className="task-button" isDisabled={!text.trim()} onPress={add}>
              Add comment
            </Button>
          </div>
        </div>
      )}
    </div>
  );
}

export function CommentList<Item extends ChatComment>({
  comments,
  onRemove,
}: {
  comments: Item[];
  onRemove?: (comment: Item) => void;
}) {
  return (
    <ul className="chat-comments" aria-label="Comments">
      {comments.map((comment, index) => (
        <li key={index}>
          <div>
            <blockquote title={comment.quote}>{comment.quote}</blockquote>
            <p>{comment.text}</p>
          </div>
          {onRemove && (
            <IconButton
              icon={X}
              appearance="glyph"
              label="Remove comment"
              onPress={() => onRemove(comment)}
            />
          )}
        </li>
      ))}
    </ul>
  );
}
