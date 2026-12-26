import { useLayoutEffect, useRef, useState } from "react";
import type { ReactNode } from "react";
import { Button } from "react-aria-components";
import { ArrowUp } from "lucide-react";
import { workspace } from "./window-workspace";
import "./message-composer.css";

const drafts = new Map<string, string>();

export function MessageComposer({
  draftKey,
  label,
  action,
  autoFocus,
  detail,
  recipient,
  ready = false,
  onSend,
  onCancel,
}: {
  draftKey: string;
  label: string;
  action: string;
  autoFocus?: boolean;
  detail?: string;
  recipient?: ReactNode;
  ready?: boolean;
  onSend: (text: string) => Promise<unknown>;
  onCancel?: () => void;
}) {
  const [text, setText] = useState(drafts.get(draftKey) ?? "");
  const [sending, setSending] = useState(false);
  const [wrapped, setWrapped] = useState(false);
  const field = useRef<HTMLTextAreaElement>(null);
  const canSend = (Boolean(text.trim()) || ready) && !sending;
  const write = (value: string) => {
    if (value) drafts.set(draftKey, value);
    else drafts.delete(draftKey);
    setText(value);
  };

  useLayoutEffect(() => {
    const end = field.current?.value.length ?? 0;
    field.current?.setSelectionRange(end, end);
  }, []);

  useLayoutEffect(() => {
    if (!field.current) return;
    if (!text) setWrapped(false);
    else if (field.current.offsetHeight > 1.5 * parseFloat(getComputedStyle(field.current).lineHeight))
      setWrapped(true);
  }, [text]);

  const send = () => {
    if (!canSend) return;
    setSending(true);
    if (!onCancel) field.current?.focus();
    void onSend(text.trim())
      .then(() => {
        drafts.delete(draftKey);
        setText((current) => (current === text ? "" : current));
      })
      .catch((error) => workspace.fail(error))
      .finally(() => setSending(false));
  };
  return (
    <div
      className="message-composer"
      data-wrapped={wrapped || Boolean(onCancel) || undefined}
      onMouseDown={(event) => {
        if (!(event.target instanceof Element) || event.target.closest("textarea, button")) return;
        event.preventDefault();
        field.current?.focus();
      }}
    >
      <span className="task-prose" data-value={text || label}>
        <textarea
          ref={field}
          aria-label={label}
          placeholder={label}
          rows={1}
          autoFocus={autoFocus}
          value={text}
          onChange={(event) => write(event.target.value)}
          onKeyDown={(event) => {
            if (event.nativeEvent.isComposing) return;
            if (event.key === "Enter" && !event.shiftKey) {
              event.preventDefault();
              send();
            }
            if (event.key === "Escape") {
              event.stopPropagation();
              onCancel?.();
              event.currentTarget.blur();
            }
          }}
        />
      </span>
      <div className="message-composer-controls">
        {detail && <small>{detail}</small>}
        {recipient}
        {onCancel ? (
          <>
            <Button className="task-button" onPress={onCancel}>
              Cancel
            </Button>
            <Button className="task-button task-primary" isDisabled={!canSend} onPress={send}>
              {action}
            </Button>
          </>
        ) : (
          <Button
            className="message-composer-send"
            aria-label={action}
            isDisabled={!canSend}
            onPress={send}
          >
            <ArrowUp size={16} strokeWidth={2} aria-hidden="true" />
          </Button>
        )}
      </div>
    </div>
  );
}
