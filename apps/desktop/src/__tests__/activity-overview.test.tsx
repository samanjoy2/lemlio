import { act } from "react";
import { createRoot } from "react-dom/client";
import { invoke } from "@tauri-apps/api/core";
import { beforeEach, expect, it, vi } from "vitest";
import { ActivityOverview } from "@/components/activity/activity-overview";

const project = {
  path: "C:/A",
  name: "My paper",
  lastOpened: 0,
  imported: true,
  category: "other",
} as never;

async function show(onOpen = () => {}) {
  const element = document.createElement("div");
  document.body.append(element);
  const root = createRoot(element);
  await act(async () =>
    root.render(<ActivityOverview projects={[project]} onOpen={onOpen} />),
  );
  return { element, close: () => act(async () => root.unmount()) };
}

beforeEach(() => {
  (
    globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }
  ).IS_REACT_ACT_ENVIRONMENT = true;
  localStorage.clear();
  vi.stubGlobal(
    "ResizeObserver",
    class {
      observe() {}
      unobserve() {}
      disconnect() {}
    },
  );
  // As if animations are turned off in the system settings.
  vi.stubGlobal("matchMedia", () => ({
    matches: true,
    addEventListener() {},
    removeEventListener() {},
  }));
  const today = new Date();
  today.setHours(0, 0, 0, 0);
  vi.mocked(invoke).mockImplementation(async (command) =>
    command === "project_activity"
      ? [
          {
            project: "C:/A",
            hour: today.getTime() / 1000,
            mineAdded: 7,
            mineRemoved: 1,
            aiAdded: 30,
            aiRemoved: 2,
          },
        ]
      : undefined,
  );
});

it("shows who changed what today, box by box", async () => {
  const onOpen = vi.fn();
  const { element, close } = await show(onOpen);
  expect(element.textContent).toContain("You 8 · AI 32");
  const grid = element.querySelector(".activity-grid")!;
  expect(grid.querySelectorAll('[data-level="1"]')).toHaveLength(1);
  await act(async () =>
    grid.dispatchEvent(
      new KeyboardEvent("keydown", { key: "ArrowRight", bubbles: true }),
    ),
  );
  const card = element.querySelector(".activity-tip")!.textContent;
  expect(card).toContain("40 lines changed");
  expect(card).toContain("37 lines added, 3 removed");
  const open = element.querySelector<HTMLButtonElement>(
    ".activity-side li button",
  );
  await act(async () => open?.click());
  expect(onOpen).toHaveBeenCalledWith(project);
  await close();
});

it("stays folded away once hidden", async () => {
  const first = await show();
  const toggle = (element: Element) =>
    element.querySelector<HTMLButtonElement>(".activity-toggle")!;
  expect(toggle(first.element).getAttribute("aria-expanded")).toBe("true");
  await act(async () => toggle(first.element).click());
  await first.close();
  const second = await show();
  expect(toggle(second.element).getAttribute("aria-expanded")).toBe("false");
  await second.close();
});
