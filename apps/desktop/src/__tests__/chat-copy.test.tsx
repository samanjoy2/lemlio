import { act } from "react";
import { createRoot } from "react-dom/client";
import { expect, it, vi } from "vitest";
import { ChatMessages } from "@/components/codex-chat/chat-messages";
import { isImageName, shownLabel } from "@/lib/chat-images";
import { useCodexChatStore } from "@/stores/codex-chat-store";

const text = (type: "user" | "assistant", value: string) => ({
  type,
  message: { content: [{ type: "text", text: value }] },
});

it("copies a prompt, a reply and its code, and keeps code in place as a reply grows", async () => {
  (
    globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }
  ).IS_REACT_ACT_ENVIRONMENT = true;
  const writeText = vi.fn(async (_: string) => {});
  Object.defineProperty(navigator, "clipboard", {
    value: { writeText },
    configurable: true,
  });
  Element.prototype.scrollTo = vi.fn() as never;
  const reply = "Use **this**:\n\n```latex\n\\section{A}\nText\n```\n";
  const show = (answer: string) =>
    act(async () =>
      useCodexChatStore.setState({
        messages: [
          text("user", "My prompt"),
          text("assistant", answer),
        ] as never,
      }),
    );
  const element = document.createElement("div");
  document.body.append(element);
  const root = createRoot(element);
  await show(reply);
  await act(async () => root.render(<ChatMessages />));
  const copy = async (label: string) => {
    await act(async () =>
      element
        .querySelector<HTMLButtonElement>(`button[aria-label="${label}"]`)!
        .click(),
    );
    return writeText.mock.lastCall?.[0];
  };
  try {
    expect(await copy("Copy message")).toBe("My prompt");
    expect(await copy("Copy reply")).toBe(reply);
    expect(await copy("Copy code")).toBe("\\section{A}\nText");
    const block = element.querySelector("pre");
    await show(`${reply}\nMore words.`);
    expect(element.textContent).toContain("More words.");
    expect(element.querySelector("pre")).toBe(block);
  } finally {
    await act(async () => root.unmount());
    element.remove();
    useCodexChatStore.setState({ messages: [] });
  }
});

it("shows a sent picture as a picture, without its file name", async () => {
  const picture = "data:image/png;base64,AAAA";
  const element = document.createElement("div");
  const root = createRoot(element);
  useCodexChatStore.setState({
    messages: [
      { ...text("user", "What is this?"), images: [picture] },
    ] as never,
  });
  await act(async () => root.render(<ChatMessages />));
  expect(element.querySelector("img")?.getAttribute("src")).toBe(picture);
  expect(element.textContent).not.toContain("attachments");
  await act(async () => root.unmount());
  useCodexChatStore.setState({ messages: [] });
});
it("hides the attachments folder and recognises pictures by name", () => {
  expect(shownLabel("@attachments/paper.pdf")).toBe("paper.pdf");
  expect(shownLabel("@main.tex:1:2-3:4")).toBe("@main.tex:1:2-3:4");
  expect(isImageName("attachments/Fig 1.JPG")).toBe(true);
  expect(isImageName("main.tex")).toBe(false);
});
