import { invoke } from "@tauri-apps/api/core";

export interface ActivityHour {
  project: string;
  /** Start of the quarter of an hour, in seconds since 1970. */
  hour: number;
  mineAdded: number;
  mineRemoved: number;
  aiAdded: number;
  aiRemoved: number;
}
export type Author = "all" | "mine" | "ai";
export interface Cell {
  key: string;
  label: string;
  mine: number;
  ai: number;
  added: number;
  removed: number;
  /** Not reached yet: drawn faintly and not counted. */
  future: boolean;
}

const HOUR = 3600;
export const WEEKS = 53;

export function loadActivity(projectPaths: string[], now = new Date()) {
  const since = addDays(startOfWeek(now), -(WEEKS - 1) * 7);
  return invoke<ActivityHour[]>("project_activity", {
    projectPaths,
    since: Math.floor(since.getTime() / 1000),
  }).then((rows) => (Array.isArray(rows) ? rows : []));
}

export const addDays = (date: Date, days: number) =>
  new Date(date.getFullYear(), date.getMonth(), date.getDate() + days);
export const startOfDay = (date: Date) => addDays(date, 0);
export const startOfWeek = (date: Date) =>
  addDays(date, -((date.getDay() + 6) % 7));
const dayKey = (date: Date) =>
  `${date.getFullYear()}-${date.getMonth()}-${date.getDate()}`;

const emptyCell = (key: string, label: string, future = false): Cell => ({
  key,
  label,
  mine: 0,
  ai: 0,
  added: 0,
  removed: 0,
  future,
});
function addTo(cell: Cell | undefined, row: ActivityHour) {
  if (!cell) return;
  cell.mine += row.mineAdded + row.mineRemoved;
  cell.ai += row.aiAdded + row.aiRemoved;
  cell.added += row.mineAdded + row.aiAdded;
  cell.removed += row.mineRemoved + row.aiRemoved;
}
export const amount = (cell: Cell, author: Author) =>
  author === "mine"
    ? cell.mine
    : author === "ai"
      ? cell.ai
      : cell.mine + cell.ai;

const dayLabel = (date: Date) =>
  date.toLocaleDateString(undefined, {
    weekday: "short",
    day: "numeric",
    month: "short",
    year: "numeric",
  });

/** A year as columns of weeks, Monday first, like the graph on GitHub. */
export function yearGrid(rows: ActivityHour[], now = new Date()) {
  const first = addDays(startOfWeek(now), -(WEEKS - 1) * 7);
  const today = startOfDay(now);
  const cells = Array.from({ length: WEEKS * 7 }, (_, i) => {
    const date = addDays(first, i);
    return emptyCell(dayKey(date), dayLabel(date), date > today);
  });
  const byDay = new Map(cells.map((cell) => [cell.key, cell]));
  for (const row of rows)
    addTo(byDay.get(dayKey(new Date(row.hour * 1000))), row);
  const months: { column: number; label: string }[] = [];
  for (let week = 0; week < WEEKS; week++) {
    const date = addDays(first, week * 7);
    const label = date.toLocaleDateString(undefined, { month: "short" });
    if (date.getDate() <= 7 && week < WEEKS - 1)
      months.push({ column: week, label });
  }
  return { cells, months };
}

/** Rows of 24 hours: the last seven days, or today for each project. */
export function hourGrid(
  rows: ActivityHour[],
  lines: { label: string; day: Date; project?: string }[],
  now = new Date(),
) {
  return lines.map(({ label, day, project }) => {
    const cells = Array.from({ length: 24 }, (_, hour) => {
      const start = new Date(
        day.getFullYear(),
        day.getMonth(),
        day.getDate(),
        hour,
      );
      return emptyCell(
        `${label}-${hour}`,
        `${label} · ${String(hour).padStart(2, "0")}:00`,
        start > now,
      );
    });
    const key = dayKey(day);
    for (const row of rows) {
      const date = new Date(row.hour * 1000);
      if (dayKey(date) === key && (!project || row.project === project))
        addTo(cells[date.getHours()], row);
    }
    return { label, cells };
  });
}

/** Four steps relative to the user's own busy days, so any pace shows well. */
export function levels(values: number[]) {
  const busy = values.filter((v) => v > 0).sort((a, b) => a - b);
  const at = (part: number) =>
    busy[Math.min(busy.length - 1, Math.floor(busy.length * part))] ?? 0;
  const steps = [at(0.25), at(0.5), at(0.8)];
  return (value: number) =>
    value <= 0 ? 0 : 1 + steps.filter((step) => value > step).length;
}

export function summarize(rows: ActivityHour[], now = new Date()) {
  const { cells } = yearGrid(rows, now);
  const past = cells.filter((cell) => !cell.future);
  const total = (part: Cell[], author: Author) =>
    part.reduce((sum, cell) => sum + amount(cell, author), 0);
  const today = past[past.length - 1];
  // Today may still be empty without breaking a streak.
  let index = past.length - 1;
  if (amount(today, "all") === 0) index--;
  let streak = 0;
  while (index >= 0 && amount(past[index], "all") > 0) {
    streak++;
    index--;
  }
  let best = 0;
  let run = 0;
  for (const cell of past) {
    run = amount(cell, "all") > 0 ? run + 1 : 0;
    best = Math.max(best, run);
  }
  const week = past.slice(-7);
  const lastWeek = past.slice(-14, -7);
  const month = past.slice(-30);
  const monthAll = total(month, "all");
  return {
    today,
    week: total(week, "all"),
    lastWeek: total(lastWeek, "all"),
    year: total(past, "all"),
    activeDays: past.filter((cell) => amount(cell, "all") > 0).length,
    streak,
    best,
    aiShare: monthAll ? total(month, "ai") / monthAll : 0,
    recent: past.slice(-14),
  };
}

export function topProjects(
  rows: ActivityHour[],
  names: Map<string, string>,
  now = new Date(),
  count = 5,
) {
  const since = addDays(now, -29).getTime() / 1000 - HOUR;
  const totals = new Map<string, { mine: number; ai: number }>();
  for (const row of rows) {
    if (row.hour < since) continue;
    const entry = totals.get(row.project) ?? { mine: 0, ai: 0 };
    entry.mine += row.mineAdded + row.mineRemoved;
    entry.ai += row.aiAdded + row.aiRemoved;
    totals.set(row.project, entry);
  }
  return [...totals]
    .map(([path, value]) => ({
      path,
      name: names.get(path) ?? path.split(/[/\\]/).pop() ?? path,
      ...value,
    }))
    .sort((a, b) => b.mine + b.ai - (a.mine + a.ai))
    .slice(0, count);
}

// ─── Changes the assistant makes in the chat ───

const lineCount = (text: unknown) =>
  typeof text === "string" && text
    ? text.replace(/\n$/, "").split("\n").length
    : 0;

/** Lines added and removed by one edit, from what the assistant sent. */
export function editSize(name: string | undefined, input: any) {
  const size = { added: 0, removed: 0 };
  if (!input) return size;
  if (typeof input.diff === "string") {
    // A new or deleted file comes as its plain text, without + and -.
    if (input.kind === "add") size.added = lineCount(input.diff);
    else if (input.kind === "delete") size.removed = lineCount(input.diff);
    else {
      let inside = false;
      for (const line of input.diff.split("\n")) {
        if (line.startsWith("@@")) inside = true;
        else if (inside && line.startsWith("+")) size.added++;
        else if (inside && line.startsWith("-")) size.removed++;
      }
    }
    return size;
  }
  if (name?.toLowerCase() === "write") {
    size.added = lineCount(input.content);
    return size;
  }
  for (const edit of input.edits ?? [input]) {
    size.added += lineCount(edit?.new_string);
    size.removed += lineCount(edit?.old_string);
  }
  return size;
}

/** What the assistant changed since the user's last message. */
export function turnChanges(
  messages: { type: string; message?: { content?: any } }[],
) {
  const total = { added: 0, removed: 0, files: new Set<string>() };
  const failed = new Set<string>();
  for (let i = messages.length - 1; i >= 0; i--) {
    const blocks = messages[i].message?.content;
    if (!Array.isArray(blocks)) continue;
    if (
      messages[i].type === "user" &&
      blocks.some((block) => block.type === "text")
    )
      break;
    for (const block of blocks) {
      if (block.type === "tool_result" && block.is_error)
        failed.add(block.tool_use_id);
      if (
        block.type !== "tool_use" ||
        failed.has(block.id) ||
        !/^(write|edit|multiedit)$/i.test(block.name ?? "")
      )
        continue;
      const size = editSize(block.name, block.input);
      total.added += size.added;
      total.removed += size.removed;
      if (block.input?.file_path) total.files.add(block.input.file_path);
    }
  }
  return total;
}

/** Five squares shared between added, removed and untouched, as on GitHub. */
export function diffSquares(added: number, removed: number) {
  const total = added + removed;
  if (!total) return { added: 0, removed: 0 };
  const filled = total < 5 ? total : 5;
  let green = Math.round((filled * added) / total);
  if (added && !green) green = 1;
  if (removed && green === filled) green = filled - 1;
  return { added: green, removed: filled - green };
}
