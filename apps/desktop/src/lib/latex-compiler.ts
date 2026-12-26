import { toast } from "sonner";
import { invoke } from "@tauri-apps/api/core";
import { resolveTexRoot, type ProjectFile } from "@/stores/document-store";
import { createLogger } from "@/lib/debug/logger";
import {
  refreshProjectThumbnail,
  failedProjectThumbnail,
  thumbnailGeneration,
} from "./project-thumbnails";

const log = createLogger("latex");

/** Resolve which file to compile and the root ID for caching.
 *  resolveTexRoot now handles \documentclass detection and main.tex fallback,
 *  so the only remaining fallback here is for projects with no .tex files.
 *  Returns `null` when the project has no compilable .tex file. */
export function resolveCompileTarget(
  activeFileId: string,
  files: ProjectFile[],
  mainFileId?: string,
): { rootId: string; targetPath: string } | null {
  const rootId = files.some((f) => f.id === mainFileId && f.type === "tex")
    ? mainFileId!
    : resolveTexRoot(activeFileId, files);
  const rootEntry = files.find((f) => f.id === rootId);
  if (rootEntry?.type === "tex") {
    return { rootId, targetPath: rootEntry.relativePath };
  }
  // No .tex file exists — cannot compile
  const anyTex = files.find((f) => f.type === "tex");
  if (anyTex) {
    return { rootId: anyTex.id, targetPath: anyTex.relativePath };
  }
  return null;
}

/** Extract a human-readable error message from an unknown catch value. */
export function formatCompileError(error: unknown): string {
  return error instanceof Error
    ? error.message
    : typeof error === "string"
      ? error
      : "Compilation failed";
}

export async function compileLatex(
  projectDir: string,
  mainFile: string = "main.tex",
  useTexlive: boolean = true,
): Promise<Uint8Array> {
  log.info(
    `Compiling ${mainFile} (backend: ${useTexlive ? "texlive" : "tectonic"})`,
  );
  const start = performance.now();
  const thumbnailStartedAt = thumbnailGeneration();
  // compile_latex returns raw PDF bytes via Tauri IPC Response
  let buffer: ArrayBuffer;
  try {
    buffer = await invoke<ArrayBuffer>("compile_latex", {
      projectDir,
      mainFile,
      useTexlive,
    });
  } catch (error) {
    void failedProjectThumbnail(projectDir, thumbnailStartedAt).catch(() => {});
    throw error;
  }

  // Show font substitutions and automatic engine fallback without hiding a usable PDF.
  try {
    const report = await invoke<{ backend: string; warnings: string[] }>(
      "compiler_report",
      { projectDir },
    );
    if (report.warnings?.length || report.backend?.includes("automatically")) {
      toast.warning("Check PDF typography", {
        id: `compiler-warning:${projectDir}`,
        description: [
          report.backend,
          ...(report.warnings ?? []).slice(0, 3),
        ].join("\n"),
        duration: 10000,
      });
    }
  } catch {
    /* Older native builds may not expose compiler diagnostics. */
  }
  const result = new Uint8Array(buffer);
  void refreshProjectThumbnail(projectDir, result, thumbnailStartedAt).catch(
    () => {},
  );
  log.info(
    `Compiled ${mainFile} in ${(performance.now() - start).toFixed(0)}ms (${(result.byteLength / 1024).toFixed(0)} KB)`,
  );
  return result;
}

export interface TexliveStatus {
  available: boolean;
  engines: string[];
  version: string | null;
}

export async function detectTexlive(): Promise<TexliveStatus> {
  return invoke<TexliveStatus>("detect_texlive");
}

export interface SynctexResult {
  file: string;
  line: number;
  column: number;
}

export async function synctexEdit(
  projectDir: string,
  page: number,
  x: number,
  y: number,
  /** The document on screen; without it the project's latest compile is used. */
  mainFile?: string,
): Promise<SynctexResult | null> {
  try {
    const result = await invoke<SynctexResult>("synctex_edit", {
      projectDir,
      mainFile: mainFile ?? null,
      page,
      x,
      y,
    });
    if (result)
      log.debug(`SyncTeX: page ${page} → ${result.file}:${result.line}`);
    return result;
  } catch (err) {
    log.debug("SyncTeX lookup failed", { page, error: String(err) });
    return null;
  }
}
