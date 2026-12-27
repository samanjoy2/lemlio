import { useMemo } from "react";
import { useActivity } from "@/hooks/use-activity";
import { amount, levels, summarize } from "@/lib/activity";
import { useHistoryStore } from "@/stores/history-store";
import "./activity.css";

/** The last two weeks of the open project, as a row of boxes under the editor. */
export function ProjectPulse({ projectPath }: { projectPath: string }) {
  const paths = useMemo(() => [projectPath], [projectPath]);
  // Every saved version brings new numbers.
  const latest = useHistoryStore((state) => state.snapshots[0]?.id);
  const rows = useActivity(paths, latest);
  // Until the numbers of a newly opened project are there, show none.
  const summary = useMemo(
    () => summarize((rows ?? []).filter((r) => r.project === projectPath)),
    [rows, projectPath],
  );
  if (!summary.year) return null;
  const level = levels(summary.recent.map((cell) => amount(cell, "all")));
  const { mine, ai } = summary.today;
  return (
    <div className="project-pulse" data-author="all">
      <span className="project-pulse-boxes" aria-hidden="true">
        {summary.recent.map((cell) => (
          <i
            key={cell.key}
            className="activity-cell"
            data-level={level(amount(cell, "all"))}
            title={`${cell.label}: ${amount(cell, "all").toLocaleString()} lines`}
          />
        ))}
      </span>
      <span title="Lines added or removed today">
        {mine + ai
          ? `Today: you ${mine.toLocaleString()} · AI ${ai.toLocaleString()}`
          : "Nothing changed today"}
      </span>
    </div>
  );
}
