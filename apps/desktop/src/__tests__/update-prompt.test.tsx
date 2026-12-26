import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { invoke } from "@tauri-apps/api/core";
import { open } from "@tauri-apps/plugin-shell";
import { UpdatePrompt } from "@/components/update-prompt";

vi.mock("@tauri-apps/plugin-shell", () => ({ open: vi.fn(async () => {}) }));
const url =
  "https://github.com/samanjoy2/lemlio/releases/download/lemlio-v9.0.0/Lemlio_9.0.0_x64-setup.exe";
let host: HTMLElement;
let root: Root;
async function start() {
  root = createRoot(host);
  await act(async () => root.render(<UpdatePrompt />));
  await act(async () => vi.advanceTimersByTimeAsync(7000));
}
const button = (name: string) =>
  [...host.querySelectorAll("button")].find((b) => b.textContent === name)!;
beforeEach(() => {
  (
    globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }
  ).IS_REACT_ACT_ENVIRONMENT = true;
  vi.useFakeTimers();
  localStorage.clear();
  vi.mocked(open).mockClear();
  host = document.createElement("div");
  vi.mocked(invoke).mockResolvedValue({
    available: true,
    currentVersion: "1.7.0",
    latestVersion: "9.0.0",
    downloadUrl: url,
    releaseUrl:
      "https://github.com/samanjoy2/lemlio/releases/tag/lemlio-v9.0.0",
  });
});
afterEach(async () => {
  await act(async () => root.unmount());
  vi.useRealTimers();
});

it("announces a new release and downloads it only when asked", async () => {
  await start();
  expect(host.textContent).toContain("Lemlio 9.0.0 is here");
  expect(open).not.toHaveBeenCalled();
  await act(async () => button("Update").click());
  expect(open).toHaveBeenCalledWith(url);
  expect(host.textContent).toContain("Finish the update");
});
it("stays quiet for a day after Later", async () => {
  await start();
  await act(async () => button("Later").click());
  await act(async () => root.unmount());
  host = document.createElement("div");
  await start();
  expect(host.textContent).toBe("");
  await act(async () => root.unmount());
  vi.setSystemTime(Date.now() + 25 * 60 * 60 * 1000);
  await start();
  expect(host.textContent).toContain("Lemlio 9.0.0 is here");
});
it("shows nothing when offline or up to date", async () => {
  vi.mocked(invoke).mockRejectedValue("Cannot reach GitHub");
  await start();
  expect(host.textContent).toBe("");
});
