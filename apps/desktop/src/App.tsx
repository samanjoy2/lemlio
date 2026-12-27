import { ProjectGroupWorkspace } from "@/components/project-group-workspace";
import { useProjectGroups } from "@/stores/project-groups-store";
import { useCollaboration } from "@/hooks/use-collaboration";
import { CollaborationDialog } from "@/components/collaboration-dialog";
import { ThemeProvider } from "next-themes";
import { WindowHeader } from "@/components/window-header";
import { AppContextMenu } from "@/components/app-context-menu";
import { CloneProjectDialog } from "@/components/clone-project-dialog";
import { DeleteProjectDialog } from "@/components/delete-project-dialog";
import { UpdatePrompt } from "@/components/update-prompt";
import { CloseConfirmation } from "@/components/close-confirmation";
import { DriveRestoreDialog } from "@/components/drive-restore-dialog";
import { ExternalLinkDialog } from "@/components/workspace/preview/external-link-dialog";
import { ErrorBoundary } from "react-error-boundary";
import { MotionConfig } from "motion/react";
import { Toaster } from "@/components/ui/sonner";
import { useKeyboardShortcuts } from "@/hooks/use-keyboard-shortcuts";

import { useDocumentStore } from "@/stores/document-store";
import { useCodexChatStore } from "@/stores/codex-chat-store";
import { ProjectPicker } from "@/components/project-picker";
import { useDriveBackup } from "@/hooks/use-drive-backup";
import { useAppearance } from "@/lib/appearance";
import { checkTemplateUpdatesInBackground } from "@/lib/templates";
import { WorkspaceLayout } from "@/components/workspace/workspace-layout";
import { lazy, Suspense, useEffect, useState } from "react";
import { getCurrentWindow } from "@tauri-apps/api/window";
import { TooltipProvider } from "@/components/ui/tooltip";
import { ErrorFallback } from "@/components/error-fallback";
import { createLogger } from "@/lib/debug/logger";

const log = createLogger("app");

const LazyDebugPage = lazy(() =>
  import("@/components/debug/debug-page").then((m) => ({
    default: m.DebugPage,
  })),
);

function WorkspaceWithCodex() {
  const projectRoot = useDocumentStore((s) => s.projectRoot);
  const initialized = useDocumentStore((s) => s.initialized);

  // Update window title
  useEffect(() => {
    if (projectRoot) {
      const name = projectRoot.split(/[/\\]/).pop() || "Lemlio";
      getCurrentWindow().setTitle(`${name} - Lemlio`);
    }
  }, [projectRoot]);

  // Consume pending initial prompt from project wizard
  useEffect(() => {
    if (!initialized) return;
    // Delay to let CodexChatDrawer mount and register event listeners
    const timer = setTimeout(() => {
      const prompt = useCodexChatStore.getState().consumePendingInitialPrompt();
      if (prompt) {
        useCodexChatStore.getState().sendPrompt(prompt);
      }
    }, 500);
    return () => clearTimeout(timer);
  }, [initialized]);

  return <WorkspaceLayout />;
}

export function App({ onReady }: { onReady?: () => void }) {
  useAppearance();
  useEffect(() => checkTemplateUpdatesInBackground(), []);
  useDriveBackup();
  useCollaboration();
  const projectRoot = useDocumentStore((s) => s.projectRoot);
  const activeGroupId = useProjectGroups((s) => s.activeGroupId);
  const [showDebug, setShowDebug] = useState(false);

  // Register global keyboard shortcuts (Cmd+S, Cmd+N) at the app level
  useKeyboardShortcuts();

  useEffect(() => {
    onReady?.();
  }, [onReady]);

  // Listen for debug panel toggle (Ctrl+Shift+D)
  useEffect(() => {
    const handler = () => setShowDebug((prev) => !prev);
    window.addEventListener("toggle-debug-panel", handler);
    return () => window.removeEventListener("toggle-debug-panel", handler);
  }, []);

  return (
    <ErrorBoundary FallbackComponent={ErrorFallback}>
      <ThemeProvider attribute="class" defaultTheme="dark" enableSystem>
        <MotionConfig reducedMotion="user">
          <TooltipProvider>
            <AppContextMenu>
              <div className="flex h-full min-h-0 flex-col">
                <WindowHeader />
                <div className="min-h-0 flex-1">
                  {activeGroupId ? (
                    <div key="group" className="arrive-view h-full">
                      <ProjectGroupWorkspace>
                        {projectRoot ? <WorkspaceWithCodex /> : null}
                      </ProjectGroupWorkspace>
                    </div>
                  ) : projectRoot ? (
                    <div key="project" className="arrive-view h-full">
                      <WorkspaceWithCodex />
                    </div>
                  ) : (
                    <div key="home" className="arrive-view h-full">
                      <ProjectPicker />
                    </div>
                  )}
                </div>
              </div>
            </AppContextMenu>
            <DeleteProjectDialog />
            <CloneProjectDialog />
            <CollaborationDialog />
            <UpdatePrompt />
            <CloseConfirmation />
            <DriveRestoreDialog />
            <ExternalLinkDialog />
            {showDebug && (
              <div className="fixed inset-0 z-[9998] flex items-end justify-center">
                <div
                  className="absolute inset-0 bg-black/20"
                  onClick={() => setShowDebug(false)}
                />
                <div className="relative h-[60vh] w-full border-border border-t bg-background shadow-lg">
                  <div className="flex h-8 items-center justify-between border-border border-b bg-muted/50 px-3">
                    <span className="font-medium text-xs">Debug Panel</span>
                    <button
                      className="text-muted-foreground text-xs hover:text-foreground"
                      onClick={() => setShowDebug(false)}
                    >
                      Close (Ctrl+Shift+D)
                    </button>
                  </div>
                  <div className="h-[calc(60vh-2rem)] overflow-auto">
                    <Suspense
                      fallback={
                        <div className="p-4 text-muted-foreground text-sm">
                          Loading...
                        </div>
                      }
                    >
                      <LazyDebugPage />
                    </Suspense>
                  </div>
                </div>
              </div>
            )}
            <Toaster />
          </TooltipProvider>
        </MotionConfig>
      </ThemeProvider>
    </ErrorBoundary>
  );
}
