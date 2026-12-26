import { afterEach, beforeEach, expect, test, vi } from "vitest";
import { invoke } from "@tauri-apps/api/core";
import { metadataSchema } from "./domain";
import { nearestPassage, passageOccurrences } from "./pdf-passage";
import { checkPdf } from "./pdf-document";
import { previewInfoSchema } from "./preview-model";
import { DocumentLibrary } from "./workspace";
import { documentState } from "./document-publication";
import type { DocumentHost, SessionState } from "./session";
import { documentViewSchema } from "./spaces";
import { WindowDocument } from "./window-document";

vi.mock("@tauri-apps/api/core", () => ({ invoke: vi.fn() }));
vi.mock("./pdf-document", () => ({ checkPdf: vi.fn() }));

const fileHash = "a".repeat(64);
const artifactId = "b".repeat(64);
const storedPath = "/library/previews/document.pdf";

function information(documentId: string) {
  return previewInfoSchema.parse({
    artifactId,
    sourceHash: fileHash,
    sourceText: "",
    path: storedPath,
    fileHash,
    manifest: {
      version: 1,
      documentId,
      kind: "pdf",
      title: "Gardens",
      entry: "document.pdf",
      source: "source.txt",
      sourceMap: [],
    },
  });
}

beforeEach(() => {
  vi.mocked(checkPdf).mockResolvedValue(undefined);
  vi.mocked(invoke).mockImplementation(async (command, payload) => {
    if (command === "read_pdf") return { data: "", fileHash };
    if (command === "register_pdf") return information((payload as { documentId: string }).documentId);
    if (command === "allocate_document")
      return `/library/${(payload as { documentId: string }).documentId}.md`;
    if (command === "persist_document")
      return { hash: "saved", sidecarHash: "saved" };
    if (command === "inspect_files") return { document: null, sources: {} };
    return undefined;
  });
});
afterEach(() => {
  vi.unstubAllGlobals();
  vi.resetAllMocks();
});

function registrations(): number {
  return vi
    .mocked(invoke)
    .mock.calls.filter(([command]) => command === "register_pdf").length;
}

test("imports a paper once however often the agent retries", async () => {
  const library = new DocumentLibrary(async () => undefined);
  const first = await library.importPdf("/tmp/a.pdf", "Gardens", () => true);
  const retry = await library.importPdf("/tmp/b.pdf", "Again", () => true);

  expect(first.alreadyImported).toBe(false);
  expect(retry).toEqual({
    documentId: first.documentId,
    alreadyImported: true,
  });
  expect(registrations()).toBe(1);
  expect(library.getSnapshot().documents).toMatchObject([
    { id: first.documentId, title: "Gardens" },
  ]);
  const { metadata, text } = library.sessions
    .get(first.documentId)!
    .getSnapshot();
  expect(text).toBe("");
  expect(metadata.preview).toMatchObject({
    artifactId,
    fileHash,
    path: storedPath,
    kind: "pdf",
  });
  expect(metadataSchema.parse(metadata).preview).toEqual(metadata.preview);

  const elsewhere = await library.importPdf(
    "/tmp/a.pdf",
    "Gardens",
    () => false,
  );
  expect(elsewhere.documentId).not.toBe(first.documentId);
});

test("leaves nothing behind when the PDF cannot be opened", async () => {
  vi.mocked(checkPdf).mockRejectedValue(Error("This PDF is damaged."));
  const library = new DocumentLibrary(async () => undefined);
  await expect(
    library.importPdf("/tmp/a.pdf", "Gardens", () => true),
  ).rejects.toThrow("damaged");
  expect(registrations()).toBe(0);
  expect(library.getSnapshot().documents).toEqual([]);
});

test("gives agents the passage, the page and the PDF behind an aside", async () => {
  const library = new DocumentLibrary(async () => undefined);
  const { documentId } = await library.importPdf(
    "/tmp/a.pdf",
    "Gardens",
    () => true,
  );
  const session = library.sessions.get(documentId)!;
  const anchor = {
    artifactId,
    sourceHash: fileHash,
    quote: "Shade slows\ngrowth.",
    target: {
      kind: "pdf" as const,
      regions: [
        {
          page: 3,
          rectangle: { left: 0.1, top: 0.2, width: 0.3, height: 0.1 },
        },
      ],
    },
    capture: null,
  };
  session.update({
    mainPreview: {
      artifactId: null,
      location: null,
      selection: {
        information: information(documentId),
        anchor,
        bounds: { left: 0, top: 0, right: 1, bottom: 1 },
      },
    },
  });
  session.startComment();
  expect(session.getSnapshot()).toMatchObject({
    composer: true,
    composerAnchor: null,
    composerPreviewAnchor: anchor,
    mainPreview: { selection: null },
  });
  vi.stubGlobal("window", { getSelection: () => null });
  const { threadId } = await session.comment("Is this true in winter?");

  const expected = {
    preview: { path: storedPath },
    thread: { id: threadId, previewAnchor: anchor },
  };
  expect(await session.control("requests_list", {})).toMatchObject([expected]);
  expect(
    await session.control("aside_read", { documentId, threadId }),
  ).toMatchObject(expected);
});

function openWindow(state: SessionState, detachPreview = vi.fn()) {
  const session = new WindowDocument(
    { detachPreview } as unknown as DocumentHost,
    {
      reset: true,
      epoch: crypto.randomUUID(),
      version: 0,
      publication: 0,
      steps: [],
      clients: [],
      state: {
        ...documentState(state),
        metadata: {
          ...state.metadata,
          nativeDocument: state.metadata.nativeDocument!,
        },
      },
    },
    documentViewSchema.parse({}),
    crypto.randomUUID(),
    async () => undefined,
    async () => undefined,
  );
  return session;
}

test("opens a published preview in place of a document without text", async () => {
  const library = new DocumentLibrary(async () => undefined);
  const { documentId } = await library.importPdf(
    "/tmp/a.pdf",
    "Gardens",
    () => true,
  );
  const session = library.sessions.get(documentId)!;
  session.prepareModel();
  const state = session.getSnapshot();
  const detach = vi.fn(async () => undefined);
  const opened = openWindow(state, detach);
  const earlier = {
    artifactId: "c".repeat(64),
    sourceHash: fileHash,
    quote: "",
    target: { kind: "pdf" as const, regions: [] },
    capture: null,
  };

  expect(opened.opensPreview).toBe(true);
  opened.revealPreview(earlier as never);
  expect(opened.getSnapshot().mainPreview.artifactId).toBe(earlier.artifactId);
  opened.revealPreview({ ...earlier, artifactId } as never);
  expect(opened.getSnapshot().mainPreview.artifactId).toBeNull();
  expect(detach).not.toHaveBeenCalled();

  expect(
    openWindow({ ...state, metadata: { ...state.metadata, preview: null } })
      .opensPreview,
  ).toBe(false);

  opened.update({ text: "A first line." });
  opened.update({ text: "" });
  expect(opened.opensPreview).toBe(false);
});

test("picks the repeated passage closest to where the human selected it", () => {
  expect(passageOccurrences("shade,shade,shade", "shade")).toEqual([0, 6, 12]);
  expect(passageOccurrences("shade", "")).toEqual([]);
  const positions = [
    { left: 10, top: 10 },
    { left: 300, top: 12 },
    { left: 10, top: 400 },
  ];
  const pick = (left: number, top: number) =>
    nearestPassage(positions, (position) => position, { left, top });
  expect(pick(295, 20)).toBe(positions[1]);
  expect(pick(20, 390)).toBe(positions[2]);
  expect(nearestPassage([], () => positions[0], positions[0])).toBeNull();
});
