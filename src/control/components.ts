import { invoke } from "@tauri-apps/api/core";
import { checkComponentValue, componentRuntimes } from "../component-bridge";
import { componentSchema } from "../domain";
import { toolSchemas } from "../tool-contract";
import type { ControlContext } from "./context";

async function componentRead(
  context: ControlContext,
  parameters: unknown,
): Promise<unknown> {
  const parsed = toolSchemas.component_read.parse(parameters);
  const component = context.state.metadata.threads
    .flatMap((thread) => thread.components)
    .find((candidate) => candidate.id === parsed.componentId);
  if (!component) throw new Error("This component no longer exists.");
  const runtime = componentRuntimes.get(component.id);
  return {
    component,
    status: component.hidden ? "hidden" : (runtime?.status ?? "closed"),
    error: runtime?.error ?? null,
  };
}

async function componentMount(
  context: ControlContext,
  parameters: unknown,
): Promise<unknown> {
  const parsed = toolSchemas.component_mount.parse(parameters);
  if (parsed.documentId !== context.state.metadata.documentId)
    throw new Error("The open document changed.");
  const epoch = context.state.epoch;
  const bundle = await invoke<{ manifest: { title: string } }>(
    "component_info",
    { bundleId: parsed.bundleId },
  );
  if (epoch !== context.state.epoch)
    throw new Error(
      "The open document changed while loading the component package.",
    );
  const existing = context.state.metadata.threads
    .flatMap((thread) => thread.components)
    .find((component) => component.id === parsed.componentId);
  if (existing) {
    if (
      existing.bundleId !== parsed.bundleId ||
      !context.state.metadata.threads
        .find((thread) => thread.id === parsed.threadId)
        ?.components.some((component) => component.id === parsed.componentId)
    )
      throw new Error("This component identity belongs to another instance.");
    return existing;
  }
  const thread = context.state.metadata.threads.find(
    (candidate) => candidate.id === parsed.threadId,
  );
  if (
    epoch !== context.state.epoch ||
    parsed.revision !== context.state.metadata.revision ||
    !thread ||
    thread.resolved
  )
    throw new Error(
      "Read the current document and an open aside before mounting a component.",
    );
  checkComponentValue(parsed.data);
  checkComponentValue(parsed.state);
  const component = componentSchema.parse({
    id: parsed.componentId,
    bundleId: parsed.bundleId,
    title: bundle.manifest.title,
    revision: 0,
    data: parsed.data,
    state: parsed.state,
    hidden: false,
  });
  context.changed({
    ...context.state.metadata,
    threads: context.state.metadata.threads.map((candidate) =>
      candidate.id === parsed.threadId
        ? { ...candidate, components: [...candidate.components, component] }
        : candidate,
    ),
  });
  await context.recover();
  return component;
}

async function componentMutate(
  method: "component_update" | "component_unmount",
  context: ControlContext,
  parameters: unknown,
): Promise<unknown> {
  const parsed = toolSchemas[method].parse(parameters);
  if (parsed.documentId !== context.state.metadata.documentId)
    throw new Error("The open document changed.");
  const epoch = context.state.epoch;
  const bundle = parsed.bundleId
    ? await invoke<{ manifest: { title: string } }>("component_info", {
        bundleId: parsed.bundleId,
      })
    : null;
  const component = context.state.metadata.threads
    .flatMap((thread) => thread.components)
    .find((candidate) => candidate.id === parsed.componentId);
  if (
    epoch !== context.state.epoch ||
    !component ||
    component.revision !== parsed.revision
  )
    throw new Error(
      "This component changed. Read its latest state before updating it.",
    );
  if (parsed.data !== undefined) checkComponentValue(parsed.data);
  if (parsed.state !== undefined) checkComponentValue(parsed.state);
  const updated = componentSchema.parse({
    ...component,
    bundleId: parsed.bundleId ?? component.bundleId,
    title: bundle?.manifest.title ?? component.title,
    data: parsed.data === undefined ? component.data : parsed.data,
    state: parsed.state === undefined ? component.state : parsed.state,
    hidden: parsed.hidden ?? component.hidden,
    revision: component.revision + 1,
  });
  context.changed({
    ...context.state.metadata,
    threads: context.state.metadata.threads.map((thread) => ({
      ...thread,
      components:
        method === "component_unmount"
          ? thread.components.filter(
              (candidate) => candidate.id !== component.id,
            )
          : thread.components.map((candidate) =>
              candidate.id === component.id ? updated : candidate,
            ),
    })),
  });
  await context.recover();
  return method === "component_unmount" ? { removed: true } : updated;
}

export const componentControls = {
  component_read: componentRead,
  component_mount: componentMount,
  component_update: (context: ControlContext, parameters: unknown) =>
    componentMutate("component_update", context, parameters),
  component_unmount: (context: ControlContext, parameters: unknown) =>
    componentMutate("component_unmount", context, parameters),
};
