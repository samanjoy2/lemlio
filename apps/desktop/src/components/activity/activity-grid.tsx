import { animate, stagger } from "animejs";
import Ola from "ola";
import {
  type KeyboardEvent,
  type PointerEvent,
  useEffect,
  useMemo,
  useRef,
  useState,
} from "react";
import { amount, type Author, type Cell, levels } from "@/lib/activity";

const calm = () =>
  window.matchMedia?.("(prefers-reduced-motion: reduce)").matches ?? true;
const lines = (count: number) =>
  `${count.toLocaleString()} ${count === 1 ? "line" : "lines"}`;

/** Boxes shaded by how much was written, with a card that follows the pointer. */
export function ActivityGrid({
  cells,
  columns,
  rows,
  flow,
  author,
  label,
  now,
}: {
  cells: Cell[];
  columns: number;
  rows: number;
  /** Which way the cells run: down each week, or across the hours. */
  flow: "column" | "row";
  author: Author;
  label: string;
  /** Column of the current hour, marked with a line. */
  now?: number;
}) {
  const grid = useRef<HTMLDivElement>(null);
  const card = useRef<HTMLDivElement>(null);
  const place = useRef<{ x: number; y: number } | null>(null);
  const frame = useRef(0);
  const [active, setActive] = useState<number | null>(null);
  const level = useMemo(
    () => levels(cells.map((cell) => amount(cell, author))),
    [cells, author],
  );
  const cell = active === null ? undefined : cells[active];

  // The boxes light up in a wave from the most recent end.
  const shapeKey = `${flow}-${columns}-${rows}-${author}`;
  useEffect(() => {
    const boxes = grid.current?.querySelectorAll(".activity-cell");
    if (!boxes?.length || calm()) return;
    const wave = animate(boxes, {
      opacity: [0, 1],
      scale: [0.3, 1],
      duration: 420,
      ease: "outBack(1.6)",
      delay: stagger(flow === "column" ? 11 : 16, {
        grid: flow === "column" ? [rows, columns] : [columns, rows],
        from: "last",
      }),
    });
    return () => {
      wave.revert();
    };
  }, [shapeKey]);

  const follow = (x: number, y: number) => {
    const target = card.current;
    if (!target) return;
    const jump = !place.current || calm();
    if (!place.current) place.current = Ola({ x, y }, 170);
    const smooth = place.current;
    smooth.x = x;
    smooth.y = y;
    cancelAnimationFrame(frame.current);
    const until = performance.now() + 220;
    const step = () => {
      const px = jump ? x : smooth.x;
      const py = jump ? y : smooth.y;
      target.style.transform = `translate(${px}px, ${py}px) translate(-50%, -100%)`;
      if (!jump && performance.now() < until)
        frame.current = requestAnimationFrame(step);
    };
    step();
  };
  useEffect(() => () => cancelAnimationFrame(frame.current), []);

  const show = (index: number | null) => {
    if (index === null || !cells[index] || cells[index].future) {
      place.current = null;
      setActive(null);
      return;
    }
    const box = grid.current?.querySelector<HTMLElement>(
      `[data-index="${index}"]`,
    );
    if (!box || !grid.current) return;
    setActive(index);
    const half = 112;
    const middle = box.offsetLeft + box.offsetWidth / 2;
    follow(
      Math.min(Math.max(middle, half), grid.current.offsetWidth - half),
      box.offsetTop - 10,
    );
  };
  const point = (event: PointerEvent) => {
    const index = (event.target as HTMLElement).dataset.index;
    if (index !== undefined) show(Number(index));
  };
  const press = (event: KeyboardEvent) => {
    const down = flow === "column" ? 1 : columns;
    const across = flow === "column" ? rows : 1;
    const move = {
      ArrowRight: across,
      ArrowLeft: -across,
      ArrowDown: down,
      ArrowUp: -down,
    }[event.key];
    if (event.key === "Escape") show(null);
    if (!move) return;
    event.preventDefault();
    const next =
      active === null
        ? cells.reduce((last, c, i) => (c.future ? last : i), 0)
        : active + move;
    if (cells[next] && !cells[next].future) show(next);
  };
  const total = cell ? cell.mine + cell.ai : 0;
  return (
    <div
      className="activity-grid-wrap"
      onPointerLeave={() => show(null)}
      data-author={author}
    >
      <div
        ref={grid}
        className="activity-grid"
        data-flow={flow}
        role="application"
        aria-label={`${label}. Use the arrow keys to read each box.`}
        // biome-ignore lint/a11y/noNoninteractiveTabindex: the arrow keys move through the boxes
        tabIndex={0}
        onPointerOver={point}
        onKeyDown={press}
        onBlur={() => show(null)}
        style={
          flow === "column"
            ? {
                gridTemplateRows: `repeat(${rows}, auto)`,
                gridAutoColumns: "minmax(0, 1fr)",
                gridAutoFlow: "column",
              }
            : { gridTemplateColumns: `repeat(${columns}, minmax(0, 1fr))` }
        }
      >
        {cells.map((item, index) => (
          <span
            key={item.key}
            data-index={index}
            data-level={item.future ? "future" : level(amount(item, author))}
            data-active={index === active || undefined}
            className="activity-cell"
          />
        ))}
        {now !== undefined && (
          <span
            aria-hidden="true"
            className="activity-now"
            style={{ left: `${(now / columns) * 100}%` }}
          >
            now
          </span>
        )}
      </div>
      <div
        ref={card}
        className="activity-tip"
        data-open={cell ? true : undefined}
        role="status"
      >
        {cell && (
          <>
            <small>{cell.label}</small>
            <strong>{total ? `${lines(total)} changed` : "No changes"}</strong>
            {total > 0 && (
              <>
                <span className="activity-split" aria-hidden="true">
                  {cell.mine > 0 && (
                    <i className="is-mine" style={{ flexGrow: cell.mine }} />
                  )}
                  {cell.ai > 0 && (
                    <i className="is-ai" style={{ flexGrow: cell.ai }} />
                  )}
                </span>
                <span className="activity-tip-row">
                  <span>
                    <i className="activity-dot is-mine" /> You{" "}
                    <b>{cell.mine.toLocaleString()}</b>
                  </span>
                  <span>
                    <i className="activity-dot is-ai" /> AI{" "}
                    <b>{cell.ai.toLocaleString()}</b>
                  </span>
                </span>
                <small>
                  {lines(cell.added)} added, {cell.removed.toLocaleString()}{" "}
                  removed
                </small>
              </>
            )}
          </>
        )}
      </div>
    </div>
  );
}
