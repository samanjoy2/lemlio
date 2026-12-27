import { diffSquares } from "@/lib/activity";
import "./activity.css";

/** "+12 −3" and five small boxes: how big a change was, at a glance. */
export function DiffSquares({
  added,
  removed,
}: {
  added: number;
  removed: number;
}) {
  if (!added && !removed) return null;
  const squares = diffSquares(added, removed);
  return (
    <span
      className="diff-squares"
      role="img"
      aria-label={`${added} lines added, ${removed} removed`}
    >
      <b className="is-added">+{added.toLocaleString()}</b>
      <b className="is-removed">−{removed.toLocaleString()}</b>
      <span>
        {[0, 1, 2, 3, 4].map((index) => (
          <i
            key={index}
            className={
              index < squares.added
                ? "is-added"
                : index < squares.added + squares.removed
                  ? "is-removed"
                  : ""
            }
          />
        ))}
      </span>
    </span>
  );
}
