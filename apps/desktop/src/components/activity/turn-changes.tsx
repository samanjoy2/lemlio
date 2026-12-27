import { useMemo } from "react";
import { ThinkingLoader } from "@/components/affectui/thinking-loader";
import { NumberTicker } from "@/components/affectui/number-ticker";
import { turnChanges } from "@/lib/activity";
import {
  type ContentBlock,
  useCodexChatStore,
} from "@/stores/codex-chat-store";
import { DiffSquares } from "./diff-squares";

const PHASES = [
  "Thinking",
  "Reading files",
  "Searching the project",
  "Editing files",
  "Running a command",
  "Using a tool",
];
function phaseOf(block: ContentBlock | undefined) {
  if (block?.type !== "tool_use") return 0;
  const name = block.name?.toLowerCase() ?? "";
  if (name === "read") return 1;
  if (name === "glob" || name === "grep") return 2;
  if (["edit", "write", "multiedit"].includes(name)) return 3;
  return name === "bash" ? 4 : 5;
}

/** Says what the assistant is doing right now. */
export function AgentStatus() {
  const phase = useCodexChatStore((state) => {
    // The newest step that has not come back yet; otherwise it is thinking.
    const finished = new Set<string | undefined>();
    for (let i = state.messages.length - 1; i >= 0; i--) {
      const { type, message } = state.messages[i];
      const content = message?.content;
      if (!Array.isArray(content)) continue;
      if (type === "user" && content.some((block) => block.type === "text"))
        return 0;
      for (let j = content.length - 1; j >= 0; j--) {
        const block = content[j];
        if (block.type === "tool_result") finished.add(block.tool_use_id);
        else if (block.type === "tool_use" && !finished.has(block.id))
          return phaseOf(block);
      }
      if (content.some((block) => block.type === "text")) return 0;
    }
    return 0;
  });
  return (
    <span role="status">
      <ThinkingLoader phases={PHASES} phase={phase} />
    </span>
  );
}

/** What the assistant changed since your last message, counting up live. */
export function TurnChanges() {
  const messages = useCodexChatStore((state) => state.messages);
  const { added, removed, files } = useMemo(
    () => turnChanges(messages ?? []),
    [messages],
  );
  if (!files.size) return null;
  return (
    <div className="turn-changes arrive-fade" title={[...files].join("\n")}>
      <span>
        Changed <NumberTicker value={files.size} duration={450} />{" "}
        {files.size === 1 ? "file" : "files"}
      </span>
      <DiffSquares added={added} removed={removed} />
    </div>
  );
}
