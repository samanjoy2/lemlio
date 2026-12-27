import { expect, it } from "vitest";
import {
  type ActivityHour,
  amount,
  diffSquares,
  editSize,
  hourGrid,
  levels,
  summarize,
  topProjects,
  turnChanges,
  WEEKS,
  yearGrid,
} from "@/lib/activity";

const now = new Date(2026, 11, 23, 15, 20); // a Wednesday
const row = (
  daysAgo: number,
  mine: number,
  ai = 0,
  project = "C:/A",
  hour = 9,
): ActivityHour => ({
  project,
  hour: new Date(2026, 11, 23 - daysAgo, hour).getTime() / 1000,
  mineAdded: mine,
  mineRemoved: 0,
  aiAdded: ai,
  aiRemoved: 0,
});

it("puts each day in its own box and leaves the coming days out", () => {
  const { cells, months } = yearGrid([row(0, 5, 2), row(1, 3)], now);
  expect(cells).toHaveLength(WEEKS * 7);
  const today = (WEEKS - 1) * 7 + 2;
  expect(cells[today]).toMatchObject({ mine: 5, ai: 2, future: false });
  expect(cells[today - 1].mine).toBe(3);
  expect(cells.filter((c) => c.future)).toHaveLength(4);
  expect(months.length).toBeGreaterThanOrEqual(11);
});
it("counts a streak that today has not broken yet", () => {
  const result = summarize(
    [row(1, 4), row(2, 4, 12), row(3, 4), row(9, 1)],
    now,
  );
  expect(result).toMatchObject({ streak: 3, best: 3, activeDays: 4, week: 24 });
  expect(result.lastWeek).toBe(1);
  expect(result.aiShare).toBeCloseTo(12 / 25);
  expect(summarize([row(0, 1), row(1, 1)], now).streak).toBe(2);
  expect(summarize([], now)).toMatchObject({ streak: 0, aiShare: 0, year: 0 });
});
it("spreads the shades over the user's own pace", () => {
  const level = levels([0, 1, 2, 3, 4, 5, 6, 7, 8, 9, 500]);
  expect([0, 1, 5, 7, 500].map(level)).toEqual([0, 1, 2, 3, 4]);
  expect(levels([7])(7)).toBe(1);
});
it("shows today by hour for each project", () => {
  const lines = [
    { label: "A", day: now, project: "C:/A" },
    { label: "B", day: now, project: "C:/B" },
  ];
  const [a, b] = hourGrid([row(0, 4), row(0, 0, 9, "C:/B", 14)], lines, now);
  expect(amount(a.cells[9], "mine")).toBe(4);
  expect(amount(a.cells[14], "all")).toBe(0);
  expect(amount(b.cells[14], "ai")).toBe(9);
  expect(b.cells[16].future).toBe(true);
  expect(
    topProjects([row(0, 1), row(2, 0, 9, "C:/B")], new Map(), now)[0].name,
  ).toBe("B");
});
it("measures the assistant's edits in each form they come in", () => {
  expect(
    editSize("Edit", { diff: "--- a\n+++ b\n@@ -1 +1,2 @@\n-x\n+y\n+z\n c" }),
  ).toEqual({ added: 2, removed: 1 });
  expect(editSize("Edit", { old_string: "a\nb", new_string: "c" })).toEqual({
    added: 1,
    removed: 2,
  });
  expect(editSize("Write", { content: "a\nb\n" })).toEqual({
    added: 2,
    removed: 0,
  });
  expect(
    editSize("MultiEdit", {
      edits: [
        { old_string: "", new_string: "a" },
        { old_string: "b", new_string: "c" },
      ],
    }),
  ).toEqual({ added: 2, removed: 1 });
  const edit = (path: string) => ({
    type: "assistant",
    message: {
      content: [
        {
          type: "tool_use",
          name: "Edit",
          input: { file_path: path, new_string: "a", old_string: "b" },
        },
      ],
    },
  });
  const user = {
    type: "user",
    message: { content: [{ type: "text", text: "Go" }] },
  };
  const changes = turnChanges([
    edit("old.tex"),
    user,
    edit("a.tex"),
    edit("a.tex"),
  ]);
  expect([changes.added, changes.removed, [...changes.files]]).toEqual([
    2,
    2,
    ["a.tex"],
  ]);
});
it("counts new files whole and leaves failed edits out", () => {
  const text = "- first item\n+ plus\nlast\n";
  expect(editSize("Edit", { kind: "add", diff: text })).toEqual({
    added: 3,
    removed: 0,
  });
  expect(editSize("Edit", { kind: "delete", diff: text })).toEqual({
    added: 0,
    removed: 3,
  });
  const changes = turnChanges([
    {
      type: "assistant",
      message: {
        content: [
          {
            type: "tool_use",
            id: "bad",
            name: "Edit",
            input: { file_path: "a.tex", new_string: "x" },
          },
        ],
      },
    },
    {
      type: "user",
      message: {
        content: [{ type: "tool_result", tool_use_id: "bad", is_error: true }],
      },
    },
  ]);
  expect([changes.added, changes.files.size]).toEqual([0, 0]);
});
it("fills the five squares like GitHub does", () => {
  expect(diffSquares(100, 1)).toEqual({ added: 4, removed: 1 });
  expect(diffSquares(1, 100)).toEqual({ added: 1, removed: 4 });
  expect(diffSquares(2, 0)).toEqual({ added: 2, removed: 0 });
  expect(diffSquares(0, 0)).toEqual({ added: 0, removed: 0 });
});
