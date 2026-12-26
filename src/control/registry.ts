import { agentControls } from "./agents";
import { annotationControls } from "./annotations";
import { componentControls } from "./components";
import type { ControlHandler, DocumentControlMethod } from "./context";
import { conversationControls } from "./conversations";
import { decisionControls } from "./decisions";
import { documentControls } from "./document";
import { editControls } from "./edits";
import { previewControls } from "./preview";

export const controlHandlers = {
  ...agentControls,
  ...annotationControls,
  ...componentControls,
  ...conversationControls,
  ...decisionControls,
  ...documentControls,
  ...editControls,
  ...previewControls,
} satisfies Record<DocumentControlMethod, ControlHandler>;

export function controlHandlerFor(method: string): ControlHandler | undefined {
  return Object.hasOwn(controlHandlers, method)
    ? controlHandlers[method as DocumentControlMethod]
    : undefined;
}
