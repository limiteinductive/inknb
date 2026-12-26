import { invoke } from "@tauri-apps/api/core";
import { previewInfoSchema, textFingerprint } from "../preview-model";
import { toolSchemas } from "../tool-contract";
import type { ControlContext } from "./context";

async function pageRead(
  context: ControlContext,
  parameters: unknown,
): Promise<unknown> {
  toolSchemas.page_read.parse(parameters);
  const page = context.state.metadata.page;
  if (!page) return { documentId: context.state.metadata.documentId, page: null };
  const information = previewInfoSchema.parse(
    await invoke("preview_info", { artifactId: page.artifactId }),
  );
  const bindings = information.manifest.page?.bindings ?? [];
  const identities = new Set<string>();
  context.model.state.doc.descendants((node) => {
    if (node.attrs.identity) identities.add(String(node.attrs.identity));
  });
  identities.add(String(context.model.state.doc.attrs.identity));
  return {
    documentId: context.state.metadata.documentId,
    page,
    information,
    missing: bindings.filter((binding) => !identities.has(binding.identity)),
  };
}

async function pagePublish(
  context: ControlContext,
  parameters: unknown,
): Promise<unknown> {
  const parsed = toolSchemas.page_publish.parse(parameters);
  const epoch = context.state.epoch;
  if (
    parsed.documentId !== context.state.metadata.documentId ||
    parsed.revision !== context.state.metadata.revision
  )
    throw Error("The document changed. Read document_read again.");
  const information = previewInfoSchema.parse(
    await invoke("register_preview", { path: parsed.path }),
  );
  if (
    context.state.epoch !== epoch ||
    parsed.documentId !== context.state.metadata.documentId ||
    parsed.revision !== context.state.metadata.revision
  )
    throw Error("The document changed while registering the page.");
  if (
    information.manifest.documentId !== parsed.documentId ||
    information.sourceHash !== (await textFingerprint(context.state.text))
  )
    throw Error("The page source snapshot does not match the document.");
  const page = information.manifest.page;
  if (!page) throw Error("The package needs document page bindings.");
  const encoded = await invoke<string>("preview_file", {
    artifactId: information.artifactId,
    name: information.manifest.entry,
  });
  if (
    context.state.epoch !== epoch ||
    parsed.documentId !== context.state.metadata.documentId ||
    parsed.revision !== context.state.metadata.revision
  )
    throw Error("The document changed while registering the page.");
  const html = new TextDecoder().decode(
    Uint8Array.from(atob(encoded), (value) => value.charCodeAt(0)),
  );
  const document = new DOMParser().parseFromString(html, "text/html");
  const elements = [...document.querySelectorAll("[id]")].map(
    (element) => element.id,
  );
  if (
    page.bindings.some(
      (binding) =>
        elements.filter((identity) => identity === binding.elementId).length !==
        1,
    )
  )
    throw Error("Each bound page element must exist exactly once.");
  const bound = new Set(page.bindings.map((binding) => binding.identity));
  for (const binding of page.bindings) {
    const target = context.model.node(binding.identity).node;
    if (binding.role === "text" && !target.isTextblock)
      throw Error("Text bindings need a document text block.");
    if (target.isTextblock && binding.role !== "text")
      throw Error("Document text blocks need text bindings.");
  }
  context.model.state.doc.descendants((node) => {
    if (node.isTextblock && !bound.has(String(node.attrs.identity)))
      throw Error("The page must bind every document text block.");
  });
  if (
    context.state.epoch !== epoch ||
    parsed.documentId !== context.state.metadata.documentId ||
    parsed.revision !== context.state.metadata.revision
  )
    throw Error("The document changed while registering the page.");
  context.changed({
    ...context.state.metadata,
    version: 14,
    page: {
      artifactId: information.artifactId,
      title: information.manifest.title,
    },
  });
  return { documentId: parsed.documentId, page: context.state.metadata.page };
}

async function imageRead(
  context: ControlContext,
  parameters: unknown,
): Promise<unknown> {
  const parsed = toolSchemas.image_read.parse(parameters);
  const thread = context.state.metadata.threads.find(
    (candidate) => candidate.id === parsed.threadId,
  );
  const image = thread?.messages
    .flatMap((message) => message.images)
    .find((candidate) => candidate.id === parsed.imageId);
  if (!image) throw Error("This aside has no matching pasted image.");
  const data = await invoke<string>("image_read", {
    imageId: image.id,
    mediaType: image.mediaType,
  });
  return {
    data,
    mediaType: image.mediaType,
    state: {
      documentId: context.state.metadata.documentId,
      threadId: parsed.threadId,
      image,
    },
  };
}

async function previewCaptureRead(
  context: ControlContext,
  parameters: unknown,
): Promise<unknown> {
  const parsed = toolSchemas.preview_capture_read.parse(parameters);
  const thread = context.state.metadata.threads.find(
    (candidate) => candidate.id === parsed.threadId,
  );
  const anchor = thread?.previewAnchor;
  if (!anchor?.capture) throw Error("This aside has no preview screenshot.");
  const data = await invoke<string>("preview_capture_read", {
    captureId: anchor.capture.id,
  });
  return {
    data,
    state: {
      documentId: context.state.metadata.documentId,
      threadId: parsed.threadId,
      anchor,
    },
  };
}

async function previewRead(
  context: ControlContext,
  parameters: unknown,
): Promise<unknown> {
  const parsed = toolSchemas.preview_read.parse(parameters);
  const reference = context.state.metadata.preview;
  const artifactId = parsed.artifactId ?? reference?.artifactId;
  const info = artifactId
    ? previewInfoSchema.parse(await invoke("preview_info", { artifactId }))
    : null;
  if (info && info.manifest.documentId !== context.state.metadata.documentId)
    throw Error("This preview belongs to another document.");
  return {
    preview: reference,
    lastGood: context.state.metadata.previewLastGood,
    artifact: info,
    sourceHash: await textFingerprint(context.state.text),
    build: context.state.metadata.previewBuild,
    runtime: context.state.previewRuntime,
  };
}

async function previewBuild(
  context: ControlContext,
  parameters: unknown,
): Promise<unknown> {
  const parsed = toolSchemas.preview_build.parse(parameters);
  const build = {
    sourceHash: parsed.sourceHash,
    status: parsed.status,
    message: parsed.message,
  };
  context.changed({ ...context.state.metadata, previewBuild: build });
  await context.recover();
  return build;
}

async function previewPublish(
  context: ControlContext,
  parameters: unknown,
): Promise<unknown> {
  const parsed = toolSchemas.preview_publish.parse(parameters);
  const epoch = context.state.epoch;
  if (
    (context.state.metadata.preview?.artifactId ?? null) !==
    parsed.expectedArtifactId
  )
    throw Error(
      "Another preview was published. Read preview_read before publishing again.",
    );
  const info = previewInfoSchema.parse(
    await invoke("register_preview", { path: parsed.path }),
  );
  if (info.manifest.documentId !== context.state.metadata.documentId)
    throw Error("The preview package belongs to another document.");
  if (info.manifest.kind === "html") {
    const encoded = await invoke<string>("preview_file", {
      artifactId: info.artifactId,
      name: info.manifest.entry,
    });
    const text = new TextDecoder().decode(
      Uint8Array.from(atob(encoded), (value) => value.charCodeAt(0)),
    );
    const document = new DOMParser().parseFromString(text, "text/html");
    const identities = [...document.querySelectorAll("[id]")].map(
      (element) => element.id,
    );
    if (
      info.manifest.sourceMap.some(
        (mapping) =>
          mapping.target.kind === "element" &&
          identities.filter(
            (identity) =>
              mapping.target.kind === "element" &&
              identity === mapping.target.elementId,
          ).length !== 1,
      )
    )
      throw Error("Each mapped HTML element must exist exactly once.");
  }
  if (
    epoch !== context.state.epoch ||
    (context.state.metadata.preview?.artifactId ?? null) !==
      parsed.expectedArtifactId
  )
    throw Error(
      "The document or published preview changed during registration. Read preview_read again.",
    );
  const reference = {
    artifactId: info.artifactId,
    sourceHash: info.sourceHash,
    kind: info.manifest.kind,
    title: info.manifest.title,
    publishedAt: new Date().toISOString(),
  };
  context.changed({
    ...context.state.metadata,
    preview: reference,
    previewBuild: null,
  });
  await context.recover();
  return {
    ...reference,
    currentSourceHash: await textFingerprint(context.state.text),
  };
}

export const previewControls = {
  page_read: pageRead,
  page_publish: pagePublish,
  image_read: imageRead,
  preview_capture_read: previewCaptureRead,
  preview_read: previewRead,
  preview_build: previewBuild,
  preview_publish: previewPublish,
};
