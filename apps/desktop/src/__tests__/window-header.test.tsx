import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { WindowHeader } from "@/components/window-header";
import { useDocumentStore } from "@/stores/document-store";

const native = vi.hoisted(() => ({
  fullscreen: false,
  resized: undefined as undefined | (() => void),
}));
vi.mock("@tauri-apps/api/window", () => ({
  getCurrentWindow: () => ({
    isFullscreen: async () => native.fullscreen,
    onResized: async (handler: () => void) => {
      native.resized = handler;
      return () => {};
    },
  }),
}));

let root: Root;
let host: HTMLElement;
async function render(platform: string) {
  vi.spyOn(navigator, "userAgent", "get").mockReturnValue(platform);
  await act(async () => root.render(<WindowHeader />));
  return host.querySelector("header");
}
beforeEach(() => {
  (
    globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }
  ).IS_REACT_ACT_ENVIRONMENT = true;
  native.fullscreen = false;
  useDocumentStore.setState({ files: [], projectRoot: null });
  host = document.createElement("div");
  root = createRoot(host);
});
afterEach(async () => {
  await act(async () => root.unmount());
  vi.restoreAllMocks();
});

it("leaves room for the Mac window buttons instead of drawing its own", async () => {
  const header = await render("Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15)");
  expect(header?.classList).toContain("app-window-header-mac");
  expect(header?.querySelector("[aria-label='Settings']")).not.toBeNull();
  expect(header?.querySelector("[aria-label='Close window']")).toBeNull();
});

it("uses the full width when a Mac window is full screen", async () => {
  const header = await render("Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15)");
  expect(header?.classList).not.toContain("app-window-header-fullscreen");
  native.fullscreen = true;
  await act(async () => native.resized?.());
  expect(header?.classList).toContain("app-window-header-fullscreen");
});

it("keeps its own window buttons on Windows", async () => {
  const header = await render("Mozilla/5.0 (Windows NT 10.0; Win64; x64)");
  expect(header?.classList).not.toContain("app-window-header-mac");
  expect(header?.querySelector("[aria-label='Close window']")).not.toBeNull();
});
