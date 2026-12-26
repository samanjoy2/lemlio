import { invoke } from "@tauri-apps/api/core";

export interface CleanupProject {
  projectId: string;
  name: string;
  ids: string[];
  bytes: number;
  kept: number;
}
export interface CleanupPreview {
  projects: CleanupProject[];
  revisions: number;
  bytes: number;
}

export const previewCleanup = () =>
  invoke<CleanupPreview>("drive_cleanup_preview");

/** Deletes only the revisions listed in `preview`, one project at a time. */
export async function runCleanup(
  preview: CleanupPreview,
  onProgress?: (done: number, total: number) => void,
) {
  let deleted = 0;
  let bytes = 0;
  for (const [index, project] of preview.projects.entries()) {
    onProgress?.(index, preview.projects.length);
    const result = await invoke<{ deleted: number; bytes: number }>(
      "drive_cleanup_project",
      { projectId: project.projectId, approved: project.ids },
    );
    deleted += result.deleted;
    bytes += result.bytes;
  }
  return { deleted, bytes };
}

export function formatBytes(bytes: number) {
  if (bytes >= 1e9) return `${(bytes / 1e9).toFixed(1)} GB`;
  if (bytes >= 1e6) return `${(bytes / 1e6).toFixed(1)} MB`;
  return `${Math.max(bytes ? 1 : 0, Math.round(bytes / 1e3))} KB`;
}
