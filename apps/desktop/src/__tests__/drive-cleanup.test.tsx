import { act } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { invoke } from "@tauri-apps/api/core";
import { DriveCleanup } from "@/components/drive-cleanup";
import { useDriveBackup } from "@/hooks/use-drive-backup";
import { useCodexChatStore } from "@/stores/codex-chat-store";
import { useDocumentStore } from "@/stores/document-store";
import { useSettingsStore } from "@/stores/settings-store";

// Browser features the test environment lacks.
vi.stubGlobal("PointerEvent", MouseEvent);
vi.stubGlobal("matchMedia", () => ({
  matches: true,
  addEventListener: () => {},
  removeEventListener: () => {},
}));

const preview = {
  projects: [
    { projectId: "p1", name: "Thesis", ids: ["a", "b"], bytes: 3e6, kept: 12 },
    { projectId: "p2", name: "CV", ids: ["c"], bytes: 5e5, kept: 10 },
  ],
  revisions: 3,
  bytes: 3.5e6,
};
const calls = (command: string) =>
  vi.mocked(invoke).mock.calls.filter(([name]) => name === command);
const button = (text: string) =>
  [...document.querySelectorAll("button")].find((b) =>
    b.textContent?.includes(text),
  )!;
let cleanup: () => Promise<void>;
async function mount(node: React.ReactNode) {
  const element = document.createElement("div");
  document.body.append(element);
  const root = createRoot(element);
  cleanup = async () => {
    await act(async () => root.unmount());
    element.remove();
  };
  await act(async () => root.render(node));
}
function Listener() {
  useDriveBackup();
  return null;
}

beforeEach(() => {
  (
    globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }
  ).IS_REACT_ACT_ENVIRONMENT = true;
  localStorage.clear();
  useSettingsStore.setState({ autoDriveBackup: true, autoCleanBackups: false });
  useDocumentStore.setState({ projectRoot: null, files: [] });
  useCodexChatStore.setState({ tabs: [] });
  vi.mocked(invoke).mockReset();
});
afterEach(async () => {
  await cleanup();
  vi.useRealTimers();
});

it("shows what will be deleted and deletes only that after confirmation", async () => {
  vi.mocked(invoke).mockImplementation(async (command, args) => {
    if (command === "drive_cleanup_preview") return preview;
    const ids = (args as { approved: string[] }).approved;
    return { deleted: ids.length, bytes: ids.length * 1e6 };
  });
  await mount(<DriveCleanup disabled={false} />);
  await act(async () => button("Free up space").click());
  expect(document.body.textContent).toContain("Delete 3 old backups?");
  expect(document.body.textContent).toContain("Thesis");
  expect(document.body.textContent).toContain("3.5 MB");
  expect(calls("drive_cleanup_project")).toHaveLength(0);
  await act(async () => button("Delete old backups").click());
  expect(calls("drive_cleanup_project").map(([, args]) => args)).toEqual([
    { projectId: "p1", approved: ["a", "b"] },
    { projectId: "p2", approved: ["c"] },
  ]);
  expect(document.body.textContent).toContain(
    "Deleted 3 old backups and freed 3.0 MB.",
  );
});

it("turning on automatic cleanup asks first, and cancelling leaves it off", async () => {
  vi.mocked(invoke).mockResolvedValue(preview);
  await mount(<DriveCleanup disabled={false} />);
  const toggle = document.querySelector<HTMLElement>(
    '[role="switch"][aria-label="Delete old backups automatically"], #drive-auto-clean',
  )!;
  await act(async () => toggle.click());
  expect(document.body.textContent).toContain("Delete 3 old backups?");
  expect(useSettingsStore.getState().autoCleanBackups).toBe(false);
  await act(async () => button("Cancel").click());
  expect(useSettingsStore.getState().autoCleanBackups).toBe(false);
  expect(calls("drive_cleanup_project")).toHaveLength(0);
});

it("says the storage is full when even the backup records cannot be updated", async () => {
  vi.mocked(invoke).mockImplementation(async (command) => {
    if (command === "drive_cleanup_preview") return preview;
    throw "Dropbox returned HTTP 409: path/insufficient_space/..";
  });
  await mount(<DriveCleanup disabled={false} />);
  await act(async () => button("Free up space").click());
  await act(async () => button("Delete old backups").click());
  expect(document.body.textContent).toContain("completely full");
  expect(useSettingsStore.getState().autoCleanBackups).toBe(false);
});

it("groups continuous editing into one upload every ten minutes", async () => {
  vi.useFakeTimers();
  vi.mocked(invoke).mockImplementation(async (command) => {
    if (command === "drive_status") return { connected: true };
    if (command === "drive_backup_project")
      return { uploadedFiles: 1, projectId: "p1", lastBackup: 1 };
    return undefined;
  });
  await mount(<Listener />);
  const save = async (seconds: number) => {
    window.dispatchEvent(
      new CustomEvent("lemlio-project-saved", { detail: "C:/Paper" }),
    );
    await act(async () => {
      await vi.advanceTimersByTimeAsync(seconds * 1000);
    });
  };
  await save(20);
  expect(calls("drive_backup_project")).toHaveLength(1);
  for (let i = 0; i < 9; i++) await save(60);
  expect(calls("drive_backup_project")).toHaveLength(1);
  // The waiting edit is still uploaded, without needing another save.
  await act(async () => {
    await vi.advanceTimersByTimeAsync(2 * 60 * 1000);
  });
  expect(calls("drive_backup_project")).toHaveLength(2);
  expect(calls("drive_cleanup_project")).toHaveLength(0);
});

it.each([
  false,
  true,
])("cleans up after an upload only when the user turned it on (%s)", async (on) => {
  useSettingsStore.setState({ autoCleanBackups: on });
  localStorage.setItem(
    "lemlio-drive-pending",
    JSON.stringify([{ path: "C:/Paper", version: "1" }]),
  );
  vi.mocked(invoke).mockImplementation(async (command) => {
    if (command === "drive_status") return { connected: true };
    if (command === "drive_backup_project")
      return { uploadedFiles: 1, projectId: "p1", lastBackup: 1 };
    if (command === "drive_cleanup_project") throw new Error("offline");
    return undefined;
  });
  await mount(<Listener />);
  expect(calls("drive_cleanup_project").map(([, args]) => args)).toEqual(
    on ? [{ projectId: "p1" }] : [],
  );
  // A failed cleanup never marks the backup as failed.
  expect(localStorage.getItem("lemlio-drive-pending")).toBe("[]");
  expect(localStorage.getItem("lemlio-drive-backup-error")).toBeNull();
});

it.each([
  false,
  true,
])("makes room when Dropbox is full only with automatic cleanup on (%s)", async (on) => {
  useSettingsStore.setState({ autoCleanBackups: on });
  localStorage.setItem(
    "lemlio-drive-pending",
    JSON.stringify([{ path: "C:/Paper", version: "1" }]),
  );
  vi.mocked(invoke).mockImplementation(async (command) => {
    if (command === "drive_status") return { connected: true };
    if (command === "drive_backup_project")
      throw "Dropbox returned HTTP 409: path/insufficient_space/..";
    if (command === "drive_cleanup_preview") return preview;
    return { deleted: 1, bytes: 1 };
  });
  await mount(<Listener />);
  expect(calls("drive_cleanup_project")).toHaveLength(on ? 2 : 0);
  // The backup stays queued and is retried.
  expect(localStorage.getItem("lemlio-drive-pending")).toContain("C:/Paper");
});
