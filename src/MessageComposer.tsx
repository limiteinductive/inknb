import { useLayoutEffect, useRef, useState } from "react";
import type { ReactNode } from "react";
import { Button } from "react-aria-components";
import { ArrowUp } from "lucide-react";
import { workspace } from "./window-workspace";
import { matchCommand } from "./composer-command";
import "./message-composer.css";

const drafts = new Map<string, string>();

export function MessageComposer({
  draftKey,
  label,
  action,
  autoFocus,
  detail,
  recipient,
  command,
  onSend,
  onCancel,
}: {
  draftKey: string;
  label: string;
  action: string;
  autoFocus?: boolean;
  detail?: string;
  recipient?: ReactNode;
  command?: { names: readonly string[]; description: string; disabled?: boolean; run: () => Promise<unknown> };
  onSend: (text: string) => Promise<unknown>;
  onCancel?: () => void;
}) {
  const [text, setText] = useState(drafts.get(draftKey) ?? "");
  const [sending, setSending] = useState(false);
  const [failed, setFailed] = useState(false);
  const [wrapped, setWrapped] = useState(false);
  const field = useRef<HTMLTextAreaElement>(null);
  const suggestion = matchCommand(text, command?.names);
  const selected = suggestion?.complete ? command : undefined;
  const canSend = Boolean(text.trim()) && !sending && (!suggestion || !!selected && !selected.disabled);
  const write = (value: string) => {
    if (value) drafts.set(draftKey, value);
    else drafts.delete(draftKey);
    setFailed(false);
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
    setFailed(false);
    setSending(true);
    if (!onCancel) field.current?.focus();
    void (selected ? selected.run() : onSend(text.trim()))
      .then(() => {
        if (drafts.get(draftKey) === text) drafts.delete(draftKey);
        setText((current) => (current === text ? "" : current));
      })
      .catch((error) => {
        setFailed(true);
        workspace.fail(error);
      })
      .finally(() => setSending(false));
  };
  return (
    <div
      className="message-composer"
      aria-busy={sending}
      data-wrapped={wrapped || Boolean(onCancel) || undefined}
      onMouseDown={(event) => {
        if (!(event.target instanceof Element) || event.target.closest("textarea, button")) return;
        event.preventDefault();
        field.current?.focus();
      }}
    >
      {command && suggestion && (
        <Button className="composer-command" isDisabled={command.disabled} onPress={() => {
          write(suggestion.name);
          field.current?.focus();
        }}>
          <strong>{suggestion.name}</strong>
          <span>{command.description}</span>
        </Button>
      )}
      <span className="task-prose" data-value={text || label}>
        <textarea
          ref={field}
          readOnly={sending}
          aria-label={label}
          placeholder={label}
          rows={1}
          autoFocus={autoFocus}
          value={text}
          onChange={(event) => write(event.target.value)}
          onKeyDown={(event) => {
            if (event.nativeEvent.isComposing) return;
            if (command && suggestion && !selected && !command.disabled &&
                !event.shiftKey && (event.key === "Tab" || event.key === "Enter")) {
              event.preventDefault();
              write(suggestion.name);
              return;
            }
            if (event.key === "Enter" && !event.shiftKey) {
              event.preventDefault();
              send();
            }
            if (event.key === "Escape") {
              event.stopPropagation();
              if (suggestion) {
                write("");
                return;
              }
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
            aria-label={sending ? "Sending" : selected ? selected.description : action}
            isDisabled={!canSend}
            onPress={send}
          >
            <ArrowUp size={16} strokeWidth={2} aria-hidden="true" />
          </Button>
        )}
      </div>
      {failed && (
        <small className="message-error" role="alert">
          {text.trim().length > 4000 ? "Shorten your message to 4,000 characters." : "Send failed. Your draft is here. Try again."}
        </small>
      )}
    </div>
  );
}
