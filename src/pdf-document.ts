import {
  getDocument,
  GlobalWorkerOptions,
} from "pdfjs-dist/legacy/build/pdf.mjs";
import type { PDFDocumentLoadingTask } from "pdfjs-dist/legacy/build/pdf.mjs";
import workerUrl from "pdfjs-dist/legacy/build/pdf.worker.min.mjs?url";

GlobalWorkerOptions.workerSrc = workerUrl;

export function openPdf(encoded: string): PDFDocumentLoadingTask {
  return getDocument({
    data: Uint8Array.from(atob(encoded), (value) => value.charCodeAt(0)),
    enableXfa: false,
    standardFontDataUrl: new URL("pdfjs/standard_fonts/", document.baseURI)
      .href,
    cMapUrl: new URL("pdfjs/cmaps/", document.baseURI).href,
    cMapPacked: true,
    iccUrl: new URL("pdfjs/iccs/", document.baseURI).href,
    wasmUrl: new URL("pdfjs/wasm/", document.baseURI).href,
    verbosity: 0,
  });
}

export function pdfProblem(error: unknown): string {
  const name = error instanceof Error ? error.name : "";
  if (name === "PasswordException")
    return "This PDF needs a password. Use a copy without one.";
  if (/Exception$/.test(name))
    return "This PDF is damaged and cannot be opened. Use another copy.";
  return error instanceof Error ? error.message : String(error);
}

export async function checkPdf(encoded: string): Promise<void> {
  const loading = openPdf(encoded);
  try {
    const document = await loading.promise;
    await document.getPage(1);
  } catch (error) {
    throw Error(pdfProblem(error));
  } finally {
    await loading.destroy();
  }
}
