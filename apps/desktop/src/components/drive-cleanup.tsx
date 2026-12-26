import { useState } from "react";
import { ActivityOrb } from "./activity-feedback";
import { Switch } from "./panelui/switch";
import { Button } from "./ui/button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
} from "./ui/dialog";
import {
  type CleanupPreview,
  formatBytes,
  previewCleanup,
  runCleanup,
} from "@/lib/drive-cleanup";
import { useSettingsStore } from "@/stores/settings-store";

const plural = (count: number) =>
  `${count} old backup${count === 1 ? "" : "s"}`;

/** Automatic cleanup only starts once the user has confirmed a preview. */
export function DriveCleanup({ disabled }: { disabled: boolean }) {
  const automatic = useSettingsStore((s) => s.autoCleanBackups);
  const setAutomatic = useSettingsStore((s) => s.setAutoCleanBackups);
  const [preview, setPreview] = useState<CleanupPreview>();
  const [keepClean, setKeepClean] = useState(true);
  const [busy, setBusy] = useState("");
  const [message, setMessage] = useState("");
  const [error, setError] = useState("");

  const check = async (enable: boolean) => {
    setBusy("Checking old backups…");
    setError("");
    setMessage("");
    try {
      const found = await previewCleanup();
      if (found.revisions) {
        setKeepClean(enable || automatic);
        setPreview(found);
      } else {
        if (enable) setAutomatic(true);
        setMessage("There are no old backups to delete.");
      }
    } catch (e) {
      setError(String(e));
    } finally {
      setBusy("");
    }
  };
  const confirm = async () => {
    if (!preview) return;
    setError("");
    setBusy("Deleting old backups…");
    try {
      const result = await runCleanup(preview, (done, total) =>
        setBusy(`Deleting old backups: project ${done + 1} of ${total}…`),
      );
      setAutomatic(keepClean);
      setMessage(
        `Deleted ${plural(result.deleted)} and freed ${formatBytes(result.bytes)}.`,
      );
      setPreview(undefined);
    } catch (e) {
      setError(
        String(e).includes("insufficient_space")
          ? "Your storage is completely full, so Lemlio cannot update its backup records. Delete something else first, such as a “Lemlio Backups (reset …)” folder, then try again."
          : `Cleanup stopped, and your remaining backups are safe. ${String(e)}`,
      );
    } finally {
      setBusy("");
    }
  };

  return (
    <div className="space-y-2 rounded-lg border p-4">
      <strong className="block">Storage</strong>
      <label htmlFor="drive-auto-clean" className="flex items-center gap-2">
        <Switch
          size="sm"
          id="drive-auto-clean"
          checked={automatic}
          disabled={!!busy || (disabled && !automatic)}
          onCheckedChange={(on) =>
            on ? void check(true) : setAutomatic(false)
          }
          label="Delete old backups automatically"
        />
        Delete old backups automatically
      </label>
      <p className="text-muted-foreground text-xs">
        Every backup is a full copy of the project. Cleanup keeps the last 10
        backups of each project, one per day for the past 30 days, and any
        version still waiting for your review. Older ones are deleted.
      </p>
      <Button
        variant="outline"
        disabled={disabled || !!busy}
        onClick={() => void check(false)}
      >
        Free up space…
      </Button>
      {busy && !preview && <ActivityOrb compact label={busy} />}
      {message && (
        <p role="status" className="text-xs">
          {message}
        </p>
      )}
      {error && !preview && (
        <p role="alert" className="text-destructive text-xs">
          {error}
        </p>
      )}
      <Dialog
        open={!!preview}
        onOpenChange={(open) => {
          if (!open && !busy) setPreview(undefined);
        }}
      >
        <DialogContent>
          <DialogHeader>
            <DialogTitle>Delete {plural(preview?.revisions ?? 0)}?</DialogTitle>
            <DialogDescription>
              This frees {formatBytes(preview?.bytes ?? 0)}. The current version
              of every project stays, and the files on this computer are not
              touched. Lemlio cannot bring deleted backups back.
            </DialogDescription>
          </DialogHeader>
          <ul className="max-h-64 space-y-2 overflow-y-auto text-sm">
            {preview?.projects.map((project) => (
              <li
                key={project.projectId}
                className="flex justify-between gap-4"
              >
                <span className="min-w-0 truncate" title={project.name}>
                  {project.name}
                </span>
                <span className="shrink-0 text-muted-foreground text-xs">
                  delete {project.ids.length}, keep {project.kept} ·{" "}
                  {formatBytes(project.bytes)}
                </span>
              </li>
            ))}
          </ul>
          <label
            htmlFor="drive-keep-clean"
            className="flex items-center gap-2 text-sm"
          >
            <Switch
              size="sm"
              id="drive-keep-clean"
              checked={keepClean}
              disabled={!!busy}
              onCheckedChange={setKeepClean}
              label="Keep doing this automatically"
            />
            Keep doing this automatically
          </label>
          {busy && <ActivityOrb compact label={busy} />}
          {error && (
            <p role="alert" className="text-destructive text-sm">
              {error}
            </p>
          )}
          <div className="flex gap-2">
            <Button
              variant="outline"
              disabled={!!busy}
              onClick={() => setPreview(undefined)}
            >
              Cancel
            </Button>
            <Button
              variant="destructive"
              disabled={!!busy}
              onClick={() => void confirm()}
            >
              Delete old backups
            </Button>
          </div>
        </DialogContent>
      </Dialog>
    </div>
  );
}
