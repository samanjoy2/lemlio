import { act } from "react";
import { createRoot } from "react-dom/client";
import { beforeAll, expect, it, vi } from "vitest";
import { ChatMessages } from "@/components/codex-chat/chat-messages";
import { PdfViewer } from "@/components/workspace/preview/pdf-viewer";
import { useCodexChatStore } from "@/stores/codex-chat-store";

const drawn = vi.hoisted(() => vi.fn());
vi.mock("@/components/codex-chat/markdown-renderer", () => ({
  MarkdownRenderer: ({ content }: { content: string }) => {
    drawn(content);
    return <p>{content}</p>;
  },
}));

vi.mock("@tauri-apps/api/core", async (original) => ({
  ...(await original<object>()),
  invoke: vi.fn(async () => null),
}));

beforeAll(() => {
  (
    globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }
  ).IS_REACT_ACT_ENVIRONMENT = true;
  Element.prototype.scrollTo = vi.fn() as never;
});

it("draws only the growing reply again, and an edit once its result is in", async () => {
  const say = (type: string, ...content: object[]) => ({
    type,
    message: { content },
  });
  const text = (value: string) => ({ type: "text", text: value });
  const past = [
    say("user", text("Question")),
    say("assistant", text("Old answer"), {
      type: "tool_use",
      id: "a",
      name: "Edit",
      input: { file_path: "main.tex", diff: "@@ -1 +1 @@\n-a\n+b" },
    }),
  ];
  const show = (...more: object[]) =>
    act(async () =>
      useCodexChatStore.setState({ messages: [...past, ...more] as never }),
    );
  const element = document.createElement("div");
  const root = createRoot(element);
  await show(say("assistant", text("New")));
  await act(async () => root.render(<ChatMessages />));
  drawn.mockClear();
  await show(say("assistant", text("New words")));
  expect(drawn.mock.calls.flat()).toEqual(["New words"]);

  drawn.mockClear();
  const before = element.innerHTML;
  await show(
    say("assistant", text("New words")),
    say("user", { type: "tool_result", tool_use_id: "a", content: "ok" }),
  );
  expect(drawn.mock.calls.flat()).toContain("Old answer");
  expect(element.innerHTML).not.toBe(before);
  await act(async () => root.unmount());
  useCodexChatStore.setState({ messages: [] });
});

it("measures the PDF panel with one observer, however often it is drawn", async () => {
  let made = 0;
  let report = (_: number) => {};
  vi.stubGlobal(
    "ResizeObserver",
    class {
      constructor(callback: (entries: object[]) => void) {
        made++;
        report = (width) => callback([{ contentRect: { width, height: 10 } }]);
      }
      observe() {}
      unobserve() {}
      disconnect() {}
    },
  );
  vi.stubGlobal(
    "IntersectionObserver",
    class {
      observe() {}
      disconnect() {}
    },
  );
  const element = document.createElement("div");
  const root = createRoot(element);
  const data = new Uint8Array([1]);
  const draw = (onContainerResize: (width: number) => void, isActive = true) =>
    act(async () =>
      root.render(
        <PdfViewer
          data={data}
          scale={1}
          isActive={isActive}
          onContainerResize={onContainerResize}
        />,
      ),
    );
  await draw(() => {});
  const first = made;
  expect(first).toBeGreaterThan(0);
  const latest = vi.fn();
  await draw(() => {});
  await draw(latest);
  expect(made).toBe(first);
  report(500);
  expect(latest).toHaveBeenCalledWith(500, 10);
  // A panel that was hidden reports its size again when it is shown.
  await draw(latest, false);
  await draw(latest);
  expect(made).toBeGreaterThan(first);
  await act(async () => root.unmount());
  vi.unstubAllGlobals();
});
