import { useState, useEffect, useRef, useCallback, useMemo } from "react";
import { ActivityOrb } from "@/components/activity-feedback";
import { setPreviewPage } from "@/lib/agent-context";
import {
  SearchIcon,
  PanelsTopLeftIcon,
  ExternalLinkIcon,
  FileTextIcon,
  SpellCheckIcon,
  AlertCircleIcon,
  LoaderIcon,
  RefreshCwIcon,
  MinusIcon,
  PlusIcon,
  DownloadIcon,
  HistoryIcon,
  MousePointerClickIcon,
  CrosshairIcon,
  ChevronUpIcon,
  ChevronDownIcon,
} from "lucide-react";
import { invoke } from "@tauri-apps/api/core";
import { toast } from "sonner";
import { writeFile, mkdir, exists } from "@tauri-apps/plugin-fs";
import { join } from "@tauri-apps/api/path";
import {
  useDocumentStore,
  getPdfBytes,
  getCurrentPdfBytes,
  hasPdfData,
} from "@/stores/document-store";
import { useHistoryStore } from "@/stores/history-store";
import { useCodexChatStore } from "@/stores/codex-chat-store";
import { useSettingsStore } from "@/stores/settings-store";
import { Button } from "@/components/ui/button";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectSeparator,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import {
  Popover,
  PopoverTrigger,
  PopoverContent,
} from "@/components/ui/popover";
import { HistoryPanel } from "@/components/workspace/history-panel";
import {
  compileLatex,
  synctexEdit,
  resolveCompileTarget,
  formatCompileError,
} from "@/lib/latex-compiler";
import { ErrorBoundary } from "react-error-boundary";
import {
  SelectionToolbar,
  type ToolbarAction,
} from "@/components/workspace/editor/selection-toolbar";
import { save } from "@tauri-apps/plugin-dialog";
import {
  PdfViewer,
  type PdfTextSelection,
  type CaptureResult,
} from "./pdf-viewer";
import { resolveTexRoot } from "@/stores/document-store";
import {
  type ClickedText,
  findInFiles,
  locateInSource,
  type SourceRange,
} from "@/lib/pdf-source";
import { createLogger } from "@/lib/debug/logger";

const log = createLogger("pdf-preview");

type FitMode = "fit-width" | "fit-height" | null;

/** Per-root zoom state cache: rootFileId → { scale, fitMode } */
const zoomCache = new Map<string, { scale: number; fitMode: FitMode }>();

/** Max number of PdfViewer instances kept alive simultaneously. */
const MAX_ALIVE_VIEWERS = 5;

/** Clear zoom cache (e.g., on project close). */
export function clearZoomCache(): void {
  zoomCache.clear();
}

const ZOOM_OPTIONS = [
  { value: "0.5", label: "50%" },
  { value: "0.75", label: "75%" },
  { value: "1", label: "100%" },
  { value: "1.25", label: "125%" },
  { value: "1.5", label: "150%" },
  { value: "2", label: "200%" },
  { value: "3", label: "300%" },
  { value: "4", label: "400%" },
];

export function PdfPreview() {
  const autoCompile = useSettingsStore((s) => s.autoCompile);
  const setAutoCompile = useSettingsStore((s) => s.setAutoCompile);
  const compilerBackend = useSettingsStore((s) => s.compilerBackend);

  const pdfRevision = useDocumentStore((s) => s.pdfRevision);
  const compileError = useDocumentStore((s) => s.compileError);
  const isCompiling = useDocumentStore((s) => s.isCompiling);
  const isSaving = useDocumentStore((s) => s.isSaving);
  const setPdfData = useDocumentStore((s) => s.setPdfData);
  const setCompileError = useDocumentStore((s) => s.setCompileError);
  const setIsCompiling = useDocumentStore((s) => s.setIsCompiling);
  const content = useDocumentStore((s) => s.content);
  const projectRoot = useDocumentStore((s) => s.projectRoot);
  const [projectCompiler, setProjectCompiler] = useState("default");
  const [compilerReady, setCompilerReady] = useState(false);
  const [compilerSaving, setCompilerSaving] = useState(false);
  const compilerProjectRef = useRef(projectRoot);
  compilerProjectRef.current = projectRoot;
  useEffect(() => {
    let cancelled = false;
    setCompilerReady(false);
    setCompilerSaving(false);
    if (projectRoot) {
      invoke<string>("project_compiler", { projectDir: projectRoot })
        .then((choice) => {
          if (!cancelled) {
            setProjectCompiler(choice);
            setCompilerReady(true);
          }
        })
        .catch((error) => {
          if (!cancelled) toast.error(String(error));
        });
    }
    return () => {
      cancelled = true;
    };
  }, [projectRoot]);
  const saveCompiler = async (compiler: string) => {
    if (!projectRoot) return;
    const savingProject = projectRoot;
    setCompilerSaving(true);
    try {
      await invoke("project_compiler", { projectDir: projectRoot, compiler });
      if (compilerProjectRef.current !== savingProject) return;
      setProjectCompiler(compiler);
      toast.success("Compiler saved for this project. Recompile to apply.");
    } catch (error) {
      if (compilerProjectRef.current === savingProject)
        toast.error(String(error));
    } finally {
      if (compilerProjectRef.current === savingProject)
        setCompilerSaving(false);
    }
  };
  const files = useDocumentStore((s) => s.files);
  const mainFileId = useDocumentStore((s) => s.mainFileId);
  const setMainFile = useDocumentStore((s) => s.setMainFile);
  const saveAllFiles = useDocumentStore((s) => s.saveAllFiles);
  const setActiveFile = useDocumentStore((s) => s.setActiveFile);
  const activeFile = useDocumentStore((s) => {
    return s.files.find((f) => f.id === s.activeFileId) ?? null;
  });
  const activeFileType = activeFile?.type ?? "tex";
  const isTexActive =
    files.some((f) => f.id === mainFileId && f.type === "tex") ||
    activeFileType === "tex";
  const requestJumpToPosition = useDocumentStore(
    (s) => s.requestJumpToPosition,
  );

  const [pdfError, setPdfError] = useState<string | null>(null);
  const [numPages, setNumPages] = useState<number>(0);
  const [currentPage, setCurrentPage] = useState<number>(1);
  const [pageInputValue, setPageInputValue] = useState<string>("1");
  useEffect(() => setPreviewPage(currentPage), [currentPage]);
  const [isEditingPage, setIsEditingPage] = useState(false);
  const scrollToPageRef = useRef<((page: number) => void) | null>(null);
  const [scale, setScale] = useState<number>(1.0);
  const [captureMode, setCaptureMode] = useState(false);
  const [fitMode, setFitMode] = useState<FitMode>("fit-width");
  const [containerSize, setContainerSize] = useState<{
    width: number;
    height: number;
  } | null>(null);
  const [firstPageSize, setFirstPageSize] = useState<{
    width: number;
    height: number;
  } | null>(null);
  const hasInitialCompile = useRef(false);
  const initialized = useDocumentStore((s) => s.initialized);

  // Derive pdfData from external cache, re-read whenever pdfRevision bumps
  const pdfData = useMemo(() => getCurrentPdfBytes(), [pdfRevision]); // eslint-disable-line react-hooks/exhaustive-deps

  // Keep-alive: track which root files have PdfViewer instances alive (LRU order)
  const currentRootFileId =
    mainFileId || resolveTexRoot(activeFile?.id ?? "", files);
  const [aliveOrder, setAliveOrder] = useState<string[]>([]);
  const prevRootRef = useRef(currentRootFileId);

  // Save/restore zoom state per root file on switch
  useEffect(() => {
    const prev = prevRootRef.current;
    if (prev && prev !== currentRootFileId) {
      // Save previous root's zoom
      zoomCache.set(prev, { scale, fitMode });
    }
    // Restore new root's zoom
    const cached = zoomCache.get(currentRootFileId);
    if (cached) {
      setScale(cached.scale);
      setFitMode(cached.fitMode);
    }
    prevRootRef.current = currentRootFileId;
  }, [currentRootFileId]); // eslint-disable-line react-hooks/exhaustive-deps

  // Update alive set when active root changes and has PDF data
  useEffect(() => {
    if (!currentRootFileId || !pdfData) return;
    setAliveOrder((prev) => {
      if (prev[0] === currentRootFileId) return prev; // already at front
      const without = prev.filter((id) => id !== currentRootFileId);
      return [currentRootFileId, ...without].slice(0, MAX_ALIVE_VIEWERS);
    });
  }, [currentRootFileId, pdfData]);

  // PDF text selection toolbar
  const [pdfSelection, setPdfSelection] = useState<PdfTextSelection | null>(
    null,
  );
  const previewContainerRef = useRef<HTMLDivElement>(null);

  const handleTextClick = useCallback(
    (text: string) => {
      let index = content.indexOf(text);
      if (index === -1) {
        const cleanText = text.replace(/[{}\\$]/g, "");
        if (cleanText.length > 2) index = content.indexOf(cleanText);
      }
      if (index === -1 && text.length > 5) {
        const words = text.split(/\s+/).filter((w) => w.length > 3);
        for (const word of words) {
          index = content.indexOf(word);
          if (index !== -1) break;
        }
      }
      if (index !== -1) requestJumpToPosition(index);
    },
    [content, requestJumpToPosition],
  );

  const jumpInFile = useCallback(
    (id: string, { from, to }: SourceRange) => {
      if (useDocumentStore.getState().activeFileId !== id) {
        setActiveFile(id);
        // The editor for the other file is created first.
        setTimeout(() => requestJumpToPosition(from, to), 100);
      } else {
        requestJumpToPosition(from, to);
      }
    },
    [setActiveFile, requestJumpToPosition],
  );

  /** Open a source location in the editor, at the clicked word if it is there. */
  const openSource = useCallback(
    async (file: string, line: number, clicked?: ClickedText) => {
      const normalize = (path: string) =>
        path.replace(/\\/g, "/").replace(/^\.\//, "");
      const wanted = normalize(file);
      const target =
        files.find((f) => normalize(f.relativePath) === wanted) ??
        files.find(
          (f) =>
            normalize(f.relativePath).toLowerCase() === wanted.toLowerCase(),
        );
      if (!target) {
        const found = clicked && findInFiles(files, clicked);
        if (!found) return false;
        jumpInFile(found.id, found.range);
        return true;
      }
      const store = useDocumentStore.getState();
      if (target.content === undefined) await store.loadFileContent(target.id);
      const content =
        useDocumentStore.getState().files.find((f) => f.id === target.id)
          ?.content ?? "";
      const range = locateInSource(content, line, clicked);
      const reference =
        clicked && !range.matched
          ? findInFiles(
              files.filter((f) => f.relativePath.endsWith(".bib")),
              clicked,
            )
          : null;
      if (reference) jumpInFile(reference.id, reference.range);
      else jumpInFile(target.id, range);
      return true;
    },
    [files, jumpInFile],
  );

  const currentRootPath = files.find(
    (f) => f.id === currentRootFileId,
  )?.relativePath;

  const handleSynctexClick = useCallback(
    async (page: number, x: number, y: number, clicked: ClickedText) => {
      if (!projectRoot) return;
      const result = await synctexEdit(
        projectRoot,
        page,
        x,
        y,
        currentRootPath,
      );
      if (result && (await openSource(result.file, result.line, clicked)))
        return;
      toast.info(
        result
          ? `This text comes from ${result.file}, which is not one of the project's files.`
          : "Recompile once to link this PDF to its source.",
        { id: "pdf-source" },
      );
    },
    [projectRoot, currentRootPath, openSource],
  );

  // Resolved source location from synctex
  const [resolvedSource, setResolvedSource] = useState<{
    file: string;
    line: number;
    column: number;
  } | null>(null);

  const handleTextSelect = useCallback((selection: PdfTextSelection | null) => {
    setPdfSelection(selection);
    setResolvedSource(null);
  }, []);

  // When PDF selection changes, resolve source via synctex
  useEffect(() => {
    if (!pdfSelection || !projectRoot) return;
    let cancelled = false;
    synctexEdit(
      projectRoot,
      pdfSelection.pageNumber,
      pdfSelection.pdfX,
      pdfSelection.pdfY,
      currentRootPath,
    )
      .then((result) => {
        if (cancelled || !result) return;
        setResolvedSource(result);
      })
      .catch(() => {});
    return () => {
      cancelled = true;
    };
  }, [pdfSelection, projectRoot, currentRootPath]);

  const pdfContextLabel = resolvedSource
    ? `~@${resolvedSource.file}:${resolvedSource.line}`
    : pdfSelection
      ? `~@PDF page ${pdfSelection.pageNumber}`
      : "";

  const navigateToSource = useCallback(() => {
    if (resolvedSource)
      void openSource(resolvedSource.file, resolvedSource.line);
  }, [resolvedSource, openSource]);

  const buildPdfContext = useCallback(
    (text: string) => {
      const locationNote = resolvedSource
        ? `near ${resolvedSource.file}:${resolvedSource.line}`
        : pdfSelection
          ? `PDF page ${pdfSelection.pageNumber}`
          : "PDF";
      return `[Selected from PDF output, approximate source location: ${locationNote}]\n${text}`;
    },
    [resolvedSource, pdfSelection],
  );

  const handlePdfToolbarSendPrompt = useCallback(
    (prompt: string) => {
      if (!pdfSelection) return;
      const label = pdfContextLabel;
      const sel = pdfSelection;
      setPdfSelection(null);
      window.getSelection()?.removeAllRanges();
      useCodexChatStore.getState().sendPrompt(prompt, {
        label,
        filePath: resolvedSource?.file ?? "document.pdf",
        selectedText: buildPdfContext(sel.text),
      });
    },
    [pdfSelection, pdfContextLabel, resolvedSource, buildPdfContext],
  );

  const pdfToolbarActions: ToolbarAction[] = useMemo(
    () => [
      {
        id: "proofread",
        label: "Proofread",
        icon: <SpellCheckIcon className="size-4" />,
      },
      {
        id: "navigate",
        label: "Navigate to source",
        icon: <FileTextIcon className="size-4" />,
        hint: "dbl-click",
      },
    ],
    [],
  );

  const handlePdfToolbarAction = useCallback(
    (actionId: string) => {
      if (!pdfSelection) return;
      const label = pdfContextLabel;
      const sel = pdfSelection;
      setPdfSelection(null);
      window.getSelection()?.removeAllRanges();
      if (actionId === "proofread") {
        useCodexChatStore
          .getState()
          .sendPrompt("Proofread and fix any errors in this text", {
            label,
            filePath: resolvedSource?.file ?? "document.pdf",
            selectedText: buildPdfContext(sel.text),
          });
      } else if (actionId === "navigate") {
        navigateToSource();
      }
    },
    [
      pdfSelection,
      pdfContextLabel,
      resolvedSource,
      navigateToSource,
      buildPdfContext,
    ],
  );

  const handlePdfToolbarDismiss = useCallback(() => {
    setPdfSelection(null);
    window.getSelection()?.removeAllRanges();
  }, []);

  const pdfToolbarPosition = (() => {
    if (!pdfSelection || !previewContainerRef.current) return null;
    const containerRect = previewContainerRef.current.getBoundingClientRect();
    const relTop = pdfSelection.position.top - containerRect.top + 4;
    const relLeft = Math.max(
      8,
      Math.min(
        pdfSelection.position.left - containerRect.left,
        containerRect.width - 272,
      ),
    );
    return { top: relTop, left: relLeft };
  })();

  useEffect(() => {
    if (!autoCompile || hasInitialCompile.current) return;
    if (!initialized || !projectRoot) return;
    if (pdfData || isCompiling || compileError) return;

    hasInitialCompile.current = true;

    const compile = async () => {
      setIsCompiling(true);
      try {
        await saveAllFiles();
        const { files: allFiles, activeFileId } = useDocumentStore.getState();
        const resolved = resolveCompileTarget(
          activeFileId,
          allFiles,
          useDocumentStore.getState().mainFileId,
        );
        if (!resolved) {
          setCompileError(
            "No .tex file found in this project. Create a main.tex file to compile.",
          );
          return;
        }
        const { rootId, targetPath } = resolved;
        const texlive =
          useSettingsStore.getState().compilerBackend === "texlive";
        const data = await compileLatex(projectRoot, targetPath, texlive);
        setPdfData(data, rootId);
      } catch (error) {
        setCompileError(formatCompileError(error));
      } finally {
        setIsCompiling(false);
      }
    };
    compile();
  }, [
    initialized,
    projectRoot,
    pdfData,
    isCompiling,
    autoCompile,
    compileError,
    setIsCompiling,
    setPdfData,
    setCompileError,
    saveAllFiles,
    files,
    activeFile,
  ]);

  useEffect(() => {
    if (!autoCompile || !initialized) return;
    const timer = setTimeout(() => {
      void handleCompile();
    }, 1500);
    return () => clearTimeout(timer);
  }, [autoCompile, files, initialized, mainFileId]);

  // Recompute scale when fit mode is active and container/page size changes
  useEffect(() => {
    if (!fitMode || !containerSize || !firstPageSize) return;
    const PADDING = 32; // p-4 on each side
    if (fitMode === "fit-width") {
      const newScale = (containerSize.width - PADDING) / firstPageSize.width;
      setScale(Math.max(0.25, Math.min(4, newScale)));
    } else if (fitMode === "fit-height") {
      const newScale = (containerSize.height - PADDING) / firstPageSize.height;
      setScale(Math.max(0.25, Math.min(4, newScale)));
    }
  }, [fitMode, containerSize, firstPageSize]);

  const zoomIn = () => {
    setFitMode(null);
    setScale((s) => Math.min(4, s + 0.1));
  };
  const zoomOut = () => {
    setFitMode(null);
    setScale((s) => Math.max(0.25, s - 0.1));
  };

  const handleExport = async () => {
    const currentPdf = getCurrentPdfBytes();
    if (!currentPdf) return;
    const mainFile = files.find((f) => f.id === mainFileId);
    const defaultName = mainFile
      ? mainFile.name.replace(/\.tex$/, ".pdf")
      : "document.pdf";
    const filePath = await save({
      title: "Export PDF",
      defaultPath: defaultName,
      filters: [{ name: "PDF", extensions: ["pdf"] }],
    });
    if (!filePath) return;
    await writeFile(filePath, new Uint8Array(currentPdf));
  };

  const handleCurrentPageChange = useCallback(
    (page: number) => {
      setCurrentPage((prev) => {
        if (prev === page) return prev;
        if (!isEditingPage) setPageInputValue(String(page));
        return page;
      });
    },
    [isEditingPage],
  );

  const goToPage = useCallback(
    (page: number) => {
      const clamped = Math.max(1, Math.min(numPages, page));
      scrollToPageRef.current?.(clamped);
    },
    [numPages],
  );

  const handlePageInputCommit = useCallback(() => {
    setIsEditingPage(false);
    const parsed = parseInt(pageInputValue, 10);
    if (!Number.isNaN(parsed) && parsed >= 1 && parsed <= numPages) {
      goToPage(parsed);
    } else {
      setPageInputValue(String(currentPage));
    }
  }, [pageInputValue, numPages, currentPage, goToPage]);

  const handleLoadSuccess = (pages: number) => setNumPages(pages);
  const handleScaleChange = (newScale: number) => {
    setFitMode(null);
    setScale(newScale);
  };

  const handleCompile = async (force = false) => {
    // Read all guard values from the store to avoid stale closures
    const state = useDocumentStore.getState();
    if (!state.projectRoot) return;
    if (state.isCompiling) {
      // Queue a recompile after the current one finishes
      state.setPendingRecompile(true);
      return;
    }
    const allFiles = state.files;
    const activeFileId = state.activeFileId;
    const activeEntry = allFiles.find((f) => f.id === activeFileId);
    if (!activeEntry || activeEntry.type !== "tex") return;
    const resolved = resolveCompileTarget(
      activeFileId,
      allFiles,
      state.mainFileId,
    );
    if (!resolved) {
      setCompileError(
        "No .tex file found in this project. Create a main.tex file to compile.",
      );
      return;
    }
    const { rootId, targetPath: targetFile } = resolved;
    // Skip recompile if no edits since last successful compile of this root
    // (unless force=true, e.g. user clicked Recompile button)
    if (!force) {
      const lastGen = state.lastCompiledGenerations.get(rootId);
      if (
        hasPdfData() &&
        lastGen !== undefined &&
        state.contentGeneration === lastGen
      )
        return;
    }
    useHistoryStore.getState().stopReview();
    setIsCompiling(true);
    state.setPendingRecompile(false);
    setPdfError(null);
    const compileStart = Date.now();
    try {
      await saveAllFiles();
      const texlive = useSettingsStore.getState().compilerBackend === "texlive";
      const data = await compileLatex(state.projectRoot, targetFile, texlive);
      setPdfData(data, rootId);
    } catch (error) {
      setCompileError(formatCompileError(error), rootId);
    } finally {
      // Ensure the spinner is visible for at least 500ms for visual feedback
      const elapsed = Date.now() - compileStart;
      if (elapsed < 500) {
        await new Promise((r) => setTimeout(r, 500 - elapsed));
      }
      setIsCompiling(false);
      // If a recompile was requested while we were compiling, trigger it now
      // Use setTimeout to avoid unbounded recursion on the call stack
      if (useDocumentStore.getState().pendingRecompile) {
        setTimeout(() => handleCompile(), 0);
      }
    }
  };

  const handleCapture = async (result: CaptureResult) => {
    setCaptureMode(false);
    if (!projectRoot) return;

    const fileName = `capture-p${result.pageNumber}-${Date.now()}.png`;
    const relativePath = `attachments/${fileName}`;

    try {
      const attachmentsDir = await join(projectRoot, "attachments");
      if (!(await exists(attachmentsDir))) {
        await mkdir(attachmentsDir, { recursive: true });
      }
      const fullPath = await join(projectRoot, relativePath);

      const base64 = result.dataUrl.split(",")[1];
      const binary = atob(base64);
      const bytes = new Uint8Array(binary.length);
      for (let i = 0; i < binary.length; i++) bytes[i] = binary.charCodeAt(i);
      await writeFile(fullPath, bytes);

      await useDocumentStore.getState().refreshFiles();

      useCodexChatStore.getState().addPendingAttachment({
        label: `@${relativePath}`,
        filePath: relativePath,
        selectedText: `[Captured region from PDF page ${result.pageNumber}]`,
        imageDataUrl: result.dataUrl,
      });
    } catch (err) {
      log.error("Capture failed to save", { error: String(err) });
    }
  };

  // Listen for global Capture & Ask shortcut (Cmd+X / Ctrl+X)
  useEffect(() => {
    const handleToggleCapture = () => {
      if (pdfData) setCaptureMode((prev) => !prev);
    };
    window.addEventListener("toggle-capture-mode", handleToggleCapture);
    return () =>
      window.removeEventListener("toggle-capture-mode", handleToggleCapture);
  }, [pdfData]);

  useEffect(() => {
    const compile = () => void handleCompile(true);
    window.addEventListener("lemlio-compile-preview", compile);
    return () => window.removeEventListener("lemlio-compile-preview", compile);
  }, [handleCompile]);

  const renderContent = () => {
    if (isCompiling && !pdfData)
      return (
        <div className="grid min-h-0 flex-1 place-items-center">
          <div className="rounded-lg border bg-background/95 px-3 py-2 shadow-sm">
            <ActivityOrb compact label="Compiling PDF…" />
          </div>
        </div>
      );
    if (compileError) {
      const errors = [
        ...new Set(
          compileError
            .split(/\s*!\s*/)
            .map((s) => s.trim())
            .filter((s) => s.length > 0 && s !== "Compilation failed"),
        ),
      ];

      const handleFixWithChat = () => {
        const errorList = errors.map((e) => `- ${e}`).join("\n");
        useCodexChatStore
          .getState()
          .sendPrompt(
            `[Compilation errors]\n${errorList}\n\nFix these LaTeX compilation errors.`,
          );
      };

      return (
        <div className="flex flex-1 flex-col items-center justify-center bg-muted/30 p-6">
          <div className="w-full max-w-lg">
            <div className="mb-4 flex items-center gap-2 text-destructive">
              <AlertCircleIcon className="size-5" />
              <h2 className="font-semibold text-base">Compilation Failed</h2>
              <span className="ml-auto rounded-full bg-destructive/15 px-2 py-0.5 font-medium text-xs">
                {errors.length} {errors.length === 1 ? "error" : "errors"}
              </span>
            </div>
            <div className="rounded-lg border border-destructive/20 bg-background">
              <div className="max-h-60 divide-y divide-border overflow-y-auto">
                {errors.map((error, i) => (
                  <div key={i} className="flex items-start gap-2.5 px-3 py-2.5">
                    <AlertCircleIcon className="mt-0.5 size-3.5 shrink-0 text-destructive/70" />
                    <span className="text-foreground text-sm">{error}</span>
                  </div>
                ))}
              </div>
            </div>
            <div className="mt-3 flex items-center gap-2">
              <button
                onClick={handleFixWithChat}
                className="flex items-center gap-1.5 rounded-lg bg-primary px-3 py-1.5 font-medium text-primary-foreground text-xs shadow-sm transition-colors hover:bg-primary/90"
              >
                <MousePointerClickIcon className="size-3.5" />
                Fix with Chat
              </button>
              <button
                onClick={() => handleCompile(true)}
                className="flex items-center gap-1.5 rounded-lg border border-border bg-background px-3 py-1.5 font-medium text-foreground text-xs transition-colors hover:bg-muted"
              >
                <RefreshCwIcon className="size-3.5" />
                Retry
              </button>
            </div>
          </div>
        </div>
      );
    }
    if (!pdfData) {
      return (
        <div className="flex flex-1 flex-col items-center justify-center bg-muted/30 p-8">
          <FileTextIcon className="mb-4 size-16 text-muted-foreground/50" />
          <h2 className="mb-2 font-medium text-lg text-muted-foreground">
            PDF Preview
          </h2>
          <p className="mb-4 text-center text-muted-foreground text-sm">
            Press ⌘+Enter to compile your document
          </p>
          {isTexActive && (
            <Button
              variant="outline"
              size="sm"
              className="gap-1.5"
              onClick={() => handleCompile(true)}
            >
              <RefreshCwIcon className="size-3.5" />
              Compile
            </Button>
          )}
        </div>
      );
    }
    if (pdfError) {
      return (
        <div className="flex flex-1 flex-col items-center justify-center bg-muted/30 p-8">
          <AlertCircleIcon className="mb-4 size-12 text-destructive" />
          <h2 className="mb-2 font-medium text-destructive text-lg">
            PDF Load Error
          </h2>
          <p className="max-w-md text-center text-muted-foreground text-sm">
            {pdfError}
          </p>
        </div>
      );
    }

    // Keep-alive rendering: one PdfViewer per root file, toggle via CSS.
    // Use visibility:hidden + absolute positioning instead of display:none
    // so that the browser preserves scrollTop on the overflow container.
    return (
      <div className="relative flex min-h-0 flex-1">
        {aliveOrder.map((rootId) => {
          const data = getPdfBytes(rootId);
          if (!data) return null;
          const isActive = rootId === currentRootFileId;
          return (
            <ErrorBoundary
              key={rootId}
              fallback={
                <div className="flex h-full flex-col items-center justify-center gap-3 bg-muted/30 p-8">
                  <AlertCircleIcon className="size-10 text-destructive" />
                  <p className="text-muted-foreground text-sm">
                    PDF viewer crashed. Try recompiling.
                  </p>
                  <Button
                    variant="outline"
                    size="sm"
                    className="gap-1.5"
                    onClick={() => handleCompile(true)}
                  >
                    <RefreshCwIcon className="size-3.5" />
                    Recompile
                  </Button>
                </div>
              }
            >
              <div
                className={
                  isActive
                    ? "absolute inset-0 flex flex-col"
                    : "pointer-events-none invisible absolute inset-0 flex flex-col"
                }
              >
                <PdfViewer
                  data={data}
                  scale={scale}
                  rootFileId={rootId}
                  isActive={isActive}
                  onError={isActive ? setPdfError : undefined}
                  onLoadSuccess={isActive ? handleLoadSuccess : undefined}
                  onScaleChange={isActive ? handleScaleChange : undefined}
                  onTextClick={isActive ? handleTextClick : undefined}
                  onSynctexClick={isActive ? handleSynctexClick : undefined}
                  onTextSelect={isActive ? handleTextSelect : undefined}
                  onFirstPageSize={
                    isActive
                      ? (w, h) => setFirstPageSize({ width: w, height: h })
                      : undefined
                  }
                  onContainerResize={
                    isActive
                      ? (w, h) => setContainerSize({ width: w, height: h })
                      : undefined
                  }
                  onCurrentPageChange={
                    isActive ? handleCurrentPageChange : undefined
                  }
                  scrollToPageRef={isActive ? scrollToPageRef : undefined}
                  captureMode={isActive ? captureMode : false}
                  onCapture={isActive ? handleCapture : undefined}
                  onCancelCapture={
                    isActive ? () => setCaptureMode(false) : undefined
                  }
                />
              </div>
            </ErrorBoundary>
          );
        })}
      </div>
    );
  };

  return (
    <div
      ref={previewContainerRef}
      className="@container/pv relative flex h-full flex-col bg-muted/50"
    >
      <div className="flex shrink-0 items-center gap-2 border-b bg-background px-3 py-1.5 text-xs">
        <label
          htmlFor="compile-main-file"
          className="shrink-0 text-muted-foreground"
        >
          Compile file
        </label>
        <select
          id="compile-main-file"
          className="min-w-0 flex-1 rounded border bg-background px-2 py-1 text-foreground"
          value={mainFileId}
          onChange={(event) => setMainFile(event.target.value)}
        >
          {files
            .filter((f) => f.type === "tex")
            .map((f) => (
              <option key={f.id} value={f.id}>
                {f.relativePath}
              </option>
            ))}
        </select>
      </div>
      <div
        data-pdf-toolbar
        className="flex min-h-10 shrink-0 flex-wrap items-center gap-x-2 gap-y-1 border-border border-b bg-background px-2 py-1.5"
      >
        <div className="flex min-w-0 flex-wrap items-center gap-1">
          <button
            type="button"
            className="rounded border px-2 py-1 text-xs"
            aria-pressed={autoCompile}
            onClick={() => setAutoCompile(!autoCompile)}
          >
            {autoCompile ? "Auto" : "Manual"}
          </button>
          <Select
            value={projectCompiler}
            disabled={!compilerReady || compilerSaving || isCompiling}
            onValueChange={(value) => {
              void saveCompiler(value);
            }}
          >
            <SelectTrigger size="sm" className="h-7! w-auto text-xs">
              <SelectValue />
            </SelectTrigger>
            <SelectContent>
              <SelectItem value="default">
                App default (
                {compilerBackend === "tectonic" ? "Tectonic" : "System LaTeX"})
              </SelectItem>
              <SelectItem value="tectonic">Tectonic · XeTeX</SelectItem>
              <SelectItem value="pdflatex">
                pdfLaTeX · MiKTeX / TeX Live
              </SelectItem>
              <SelectItem value="xelatex">
                XeLaTeX · MiKTeX / TeX Live
              </SelectItem>
              <SelectItem value="lualatex">
                LuaLaTeX · MiKTeX / TeX Live
              </SelectItem>
            </SelectContent>
          </Select>
          <Button
            variant="ghost"
            size="sm"
            disabled={!projectRoot || isCompiling}
            onClick={async () => {
              try {
                const report = await invoke<{
                  backend: string;
                  version: string;
                  warnings: string[];
                }>("compiler_report", { projectDir: projectRoot });
                toast.info(report.backend, {
                  description: [
                    report.version,
                    ...report.warnings,
                    "Full details: .prism/build/lemlio-build-report.json",
                  ]
                    .filter(Boolean)
                    .join("\n"),
                  duration: 15000,
                });
              } catch {
                toast.info(
                  "Recompile this project to create a compiler report.",
                );
              }
            }}
          >
            Build info
          </Button>
          {isSaving && (
            <div className="flex items-center gap-1.5 rounded-md bg-muted/50 px-2 py-1">
              <LoaderIcon className="size-3.5 animate-spin text-muted-foreground" />
              <span className="font-medium text-muted-foreground text-xs">
                Saving...
              </span>
            </div>
          )}
          {!isSaving && isCompiling && (
            <div className="flex items-center gap-1.5 rounded-md bg-muted/50 px-2 py-1">
              <LoaderIcon className="size-3.5 animate-spin text-muted-foreground" />
              <span className="font-medium text-muted-foreground text-xs">
                Compiling...
              </span>
            </div>
          )}
          {!isSaving && !isCompiling && !compileError && isTexActive && (
            <Button
              variant="ghost"
              size="sm"
              className="h-7 gap-1.5 px-2.5 text-xs"
              onClick={() => handleCompile(true)}
            >
              <RefreshCwIcon className="size-3.5" />
              {pdfData ? "Recompile" : "Compile"}
            </Button>
          )}
          {!isSaving && !isCompiling && compileError && (
            <Button
              variant="ghost"
              size="sm"
              className="h-7 gap-1.5 px-2.5 text-destructive text-xs hover:text-destructive"
              onClick={() => handleCompile(true)}
              disabled={!isTexActive}
            >
              <RefreshCwIcon className="size-3.5" />
              Retry
            </Button>
          )}
        </div>
        <div className="contents">
          {pdfData && (
            <>
              <Button
                variant="ghost"
                size="icon"
                className="size-7 shrink-0"
                onClick={() => goToPage(currentPage - 1)}
                disabled={currentPage <= 1}
                title="Page Up"
              >
                <ChevronUpIcon className="size-3.5" />
              </Button>
              {isEditingPage ? (
                <input
                  type="text"
                  inputMode="numeric"
                  className="h-6 w-8 shrink-0 rounded border border-border bg-background text-center text-foreground text-xs outline-none focus:ring-1 focus:ring-ring"
                  value={pageInputValue}
                  onChange={(e) => setPageInputValue(e.target.value)}
                  onBlur={handlePageInputCommit}
                  onKeyDown={(e) => {
                    if (e.key === "Enter") handlePageInputCommit();
                    if (e.key === "Escape") {
                      setIsEditingPage(false);
                      setPageInputValue(String(currentPage));
                    }
                  }}
                />
              ) : (
                <button
                  className="flex h-6 min-w-[2rem] shrink-0 items-center justify-center rounded px-1 text-muted-foreground text-xs tabular-nums hover:bg-muted"
                  onClick={() => {
                    setIsEditingPage(true);
                    setPageInputValue(String(currentPage));
                  }}
                  title="Click to jump to page"
                >
                  {currentPage}
                </button>
              )}
              <span className="shrink-0 whitespace-nowrap text-muted-foreground text-xs">
                / {numPages}
              </span>
              <Button
                variant="ghost"
                size="icon"
                className="size-7"
                onClick={() => goToPage(currentPage + 1)}
                disabled={currentPage >= numPages}
                title="Page Down"
              >
                <ChevronDownIcon className="size-3.5" />
              </Button>
              <div className="mx-1 h-4 w-px bg-border" />
              <Button
                variant="ghost"
                size="icon"
                className="size-7"
                onClick={zoomOut}
                disabled={scale <= 0.25}
              >
                <MinusIcon className="size-3.5" />
              </Button>
              <Button
                variant="ghost"
                size="icon"
                className="size-7"
                onClick={zoomIn}
                disabled={scale >= 4}
              >
                <PlusIcon className="size-3.5" />
              </Button>
              <Select
                value={fitMode ?? scale.toString()}
                onValueChange={(v) => {
                  if (v === "fit-width" || v === "fit-height") {
                    setFitMode(v);
                  } else {
                    setFitMode(null);
                    setScale(Number(v));
                  }
                }}
              >
                <SelectTrigger size="sm" className="h-7! w-auto text-xs">
                  <SelectValue>
                    {fitMode === "fit-width"
                      ? "Fit width"
                      : fitMode === "fit-height"
                        ? "Fit height"
                        : `${Math.round(scale * 100)}%`}
                  </SelectValue>
                </SelectTrigger>
                <SelectContent position="popper" align="end">
                  <SelectItem value="fit-width">Fit to width</SelectItem>
                  <SelectItem value="fit-height">Fit to height</SelectItem>
                  <SelectSeparator />
                  {ZOOM_OPTIONS.map((opt) => (
                    <SelectItem key={opt.value} value={opt.value}>
                      {opt.label}
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
              <div className="mx-1 h-4 w-px bg-border" />
              {/* Capture mode */}
              <Button
                variant={captureMode ? "default" : "secondary"}
                size="sm"
                className={`h-7 gap-1.5 px-2 text-xs ${
                  captureMode
                    ? "ring-2 ring-primary/30"
                    : "bg-foreground text-background hover:bg-foreground/90"
                }`}
                onClick={() => setCaptureMode(!captureMode)}
                title={`Capture & Ask (${navigator.userAgent.includes("Mac") ? "⌘X" : "Ctrl+X"})`}
              >
                <CrosshairIcon className="size-3.5 shrink-0" />
                <span className="inline">Capture & Ask</span>
                <kbd className="pointer-events-none ml-0.5 inline rounded border border-background/30 bg-background/20 px-1 py-0.5 font-medium text-[10px] text-background leading-none">
                  {navigator.userAgent.includes("Mac") ? "⌘X" : "Ctrl+X"}
                </kbd>
              </Button>
              <Button
                variant="ghost"
                size="icon"
                className="size-7"
                title="Find in PDF (Ctrl/Cmd+F)"
                aria-label="Find in PDF"
                onClick={() =>
                  window.dispatchEvent(new Event("lemlio-pdf-find"))
                }
              >
                <SearchIcon className="size-3.5" />
              </Button>
              <Button
                variant="ghost"
                size="icon"
                className="size-7"
                title="Page thumbnails"
                aria-label="Page thumbnails"
                onClick={() =>
                  window.dispatchEvent(new Event("lemlio-pdf-pages"))
                }
              >
                <PanelsTopLeftIcon className="size-3.5" />
              </Button>
              <Button
                variant="ghost"
                size="icon"
                className="size-7"
                title="Open PDF in your system reader to print"
                aria-label="Open PDF in system reader"
                onClick={() =>
                  invoke("open_compiled_pdf", {
                    projectDir: projectRoot,
                    mainFile: currentRootFileId,
                  }).catch((error) =>
                    toast.error("Could not open PDF", {
                      description: String(error),
                    }),
                  )
                }
              >
                <ExternalLinkIcon className="size-3.5" />
              </Button>
              <div className="mx-1 h-4 w-px bg-border" />
              <Button
                variant="ghost"
                size="icon"
                className="size-7"
                onClick={handleExport}
                title="Export PDF"
              >
                <DownloadIcon className="size-3.5" />
              </Button>
            </>
          )}
          <Popover>
            <PopoverTrigger asChild>
              <Button
                variant="ghost"
                size="icon"
                className="size-7"
                title="History"
              >
                <HistoryIcon className="size-3.5" />
              </Button>
            </PopoverTrigger>
            <PopoverContent align="end" className="w-96">
              <HistoryPanel maxHeight="max-h-[32rem]" />
            </PopoverContent>
          </Popover>
        </div>
      </div>
      <div
        className="relative flex min-h-0 flex-1 flex-col"
        data-pdf-preview-body
      >
        {renderContent()}
        {isCompiling && !!pdfData && (
          <div
            className="pointer-events-none absolute inset-x-0 top-3 z-20 flex justify-center"
            data-pdf-compilation-overlay
          >
            <div className="rounded-lg border bg-background/95 px-3 py-2 shadow-sm">
              <ActivityOrb compact label="Compiling PDF…" />
            </div>
          </div>
        )}
      </div>
      {/* PDF selection toolbar */}
      {pdfToolbarPosition && pdfSelection && (
        <SelectionToolbar
          position={pdfToolbarPosition}
          contextLabel={pdfContextLabel}
          actions={pdfToolbarActions}
          onSendPrompt={handlePdfToolbarSendPrompt}
          onAction={handlePdfToolbarAction}
          onDismiss={handlePdfToolbarDismiss}
        />
      )}
      {/* Capture mode floating banner */}
      {captureMode && (
        <div className="pointer-events-none absolute inset-x-0 bottom-4 flex justify-center">
          <div className="pointer-events-auto flex items-center gap-2 rounded-lg border border-border bg-background/95 px-3 py-2 shadow-lg backdrop-blur-sm">
            <CrosshairIcon className="size-3.5 text-primary" />
            <span className="text-foreground text-xs">
              Drag to select a region
            </span>
            <kbd className="rounded border border-border bg-muted px-1.5 py-0.5 font-medium text-[10px] text-muted-foreground">
              ESC
            </kbd>
            <span className="text-[10px] text-muted-foreground">or</span>
            <kbd className="rounded border border-border bg-muted px-1.5 py-0.5 font-medium text-[10px] text-muted-foreground">
              {navigator.userAgent.includes("Mac") ? "⌘" : "Ctrl+"}X
            </kbd>
            <span className="text-[10px] text-muted-foreground">to cancel</span>
          </div>
        </div>
      )}
    </div>
  );
}
