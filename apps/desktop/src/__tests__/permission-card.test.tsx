import { act } from "react";
import { createRoot } from "react-dom/client";
import { expect, it } from "vitest";
import { PermissionCard } from "@/components/codex-chat/permission-card";
import { useCodexChatStore } from "@/stores/codex-chat-store";

it("renders nothing, without looping, when the active tab has no approvals list", async () => {
  (globalThis as any).IS_REACT_ACT_ENVIRONMENT = true;
  // Tabs saved before 1.6.8 have no `approvals` field at all.
  useCodexChatStore.setState({
    activeTabId: "t1",
    tabs: [{ id: "t1" } as any],
  });
  const host = document.createElement("div");
  document.body.append(host);
  const root = createRoot(host);
  await act(async () => root.render(<PermissionCard />));
  expect(host.innerHTML).toBe("");
  await act(async () => useCodexChatStore.setState({ isStreaming: true }));
  expect(host.innerHTML).toBe("");
  await act(async () => root.unmount());
});
