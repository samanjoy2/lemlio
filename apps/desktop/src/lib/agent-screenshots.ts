import { getCurrentPdfBytes } from "@/stores/document-store";
import { getMupdfClient } from "./mupdf/mupdf-client";
import { getPreviewPage } from "./agent-context";

/** Renders the PDF page currently open in the preview. */
export async function capturePdfPage(): Promise<{
  dataUrl: string;
  page: number;
}> {
  const pdf = getCurrentPdfBytes();
  if (!pdf) throw new Error("Compile the project first to have a PDF page.");
  const client = getMupdfClient();
  const id = await client.openDocument(new Uint8Array(pdf).buffer);
  try {
    const pages = await client.countPages(id);
    const page = Math.min(Math.max(1, getPreviewPage()), pages);
    const size = await client.getPageSize(id, page - 1);
    const width = Math.min(700, (700 * size.width) / size.height);
    const bytes = new Uint8Array(
      await client.renderThumbnail(id, page - 1, width),
    );
    let binary = "";
    for (let i = 0; i < bytes.length; i += 8192)
      binary += String.fromCharCode(...bytes.subarray(i, i + 8192));
    return { dataUrl: `data:image/png;base64,${btoa(binary)}`, page };
  } finally {
    await client.closeDocument(id).catch(() => {});
  }
}
