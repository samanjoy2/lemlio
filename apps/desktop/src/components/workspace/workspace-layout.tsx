import { useContext } from "react";
import { GroupComposerContext } from "@/lib/group-composer-context";
import { useProjectGroups } from "@/stores/project-groups-store";
import { ProjectGroups } from "@/components/project-groups";
import { Panel, PanelGroup, PanelResizeHandle } from "react-resizable-panels";
import { useCollaborationStore } from "@/lib/collaboration/runtime";
import { CollaborationBar } from "@/components/collaboration-dialog";
import { Sidebar } from "./sidebar";
import { LatexEditor } from "./editor/latex-editor";
import { PdfPreview } from "./preview/pdf-preview";
import { useDocumentStore } from "@/stores/document-store";
import { Spinner } from "@/components/panelui/spinner";
import { DriveStatus } from "@/components/drive-status";
import { ProjectPulse } from "@/components/activity/project-pulse";

export function WorkspaceLayout() {
  const composer = useContext(GroupComposerContext);
  const grouped = useProjectGroups((s) => !!s.activeGroupId);
  const initialized = useDocumentStore((s) => s.initialized);
  const projectRoot = useDocumentStore((s) => s.projectRoot);

  const loadingShared = useCollaborationStore(
    (s) => s.loading && s.path === projectRoot,
  );
  if (!initialized || loadingShared) {
    return (
      <div className="flex h-full items-center justify-center">
        <div className="flex items-center gap-3 text-muted-foreground text-sm">
          <Spinner />
          Loading project…
        </div>
      </div>
    );
  }

  return (
    <div className="flex h-full min-h-0 flex-col">
      <CollaborationBar />
      {!grouped && <ProjectGroups />}
      <PanelGroup direction="horizontal" className="min-h-0 flex-1">
        <Panel defaultSize={15} minSize={10} maxSize={25}>
          <Sidebar />
        </Panel>

        <PanelResizeHandle className="w-px bg-border transition-[background-color,box-shadow] hover:bg-primary hover:shadow-[0_0_0_1.5px_var(--primary)]" />

        <Panel defaultSize={85} minSize={50}>
          <div className="flex h-full min-h-0 flex-col">
            <PanelGroup direction="horizontal" className="min-h-0 flex-1">
              <Panel defaultSize={50} minSize={30}>
                <div className="flex h-full flex-col">
                  <div className="min-h-0 flex-1">
                    <LatexEditor />
                  </div>
                  <div className="workspace-footer">
                    <DriveStatus projectPath={projectRoot} />
                    {projectRoot && <ProjectPulse projectPath={projectRoot} />}
                  </div>
                </div>
              </Panel>

              <PanelResizeHandle className="w-px bg-border transition-[background-color,box-shadow] hover:bg-primary hover:shadow-[0_0_0_1.5px_var(--primary)]" />

              <Panel defaultSize={50} minSize={30}>
                <PdfPreview />
              </Panel>
            </PanelGroup>
            {composer}
          </div>
        </Panel>
      </PanelGroup>
    </div>
  );
}
