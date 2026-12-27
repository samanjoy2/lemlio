import { PermissionCard } from "./permission-card";
import { type FC, memo, useEffect, useMemo, useRef } from "react";
import { AlertCircleIcon } from "lucide-react";
import {
  useCodexChatStore,
  type CodexStreamMessage,
  type ContentBlock,
} from "@/stores/codex-chat-store";
import { CopyButton } from "@/components/ui/copy-button";
import { MarkdownRenderer } from "./markdown-renderer";
import { ThinkingWidget, ToolWidget } from "./tool-widgets";

export const ChatMessages: FC = () => {
  const messages = useCodexChatStore((s) => s.messages) ?? [];
  const isStreaming = useCodexChatStore((s) => s.isStreaming);
  const viewportRef = useRef<HTMLDivElement>(null);
  const shouldAutoScrollRef = useRef(true);
  const userHasScrolledRef = useRef(false);

  // Build a map of tool_use_id → tool_result for inline display
  const toolResultMap = useMemo(() => {
    const map = new Map<string, ContentBlock>();
    for (const msg of messages) {
      if (msg.type === "user" && Array.isArray(msg.message?.content)) {
        for (const block of msg.message.content) {
          if (block.type === "tool_result" && block.tool_use_id) {
            map.set(block.tool_use_id, block);
          }
        }
      }
    }
    return map;
  }, [messages]);

  // Filter displayable messages
  const displayMessages = useMemo(() => {
    // Collect all assistant text for dedup against result
    const assistantTexts = new Set<string>();
    for (const msg of messages) {
      if (msg.type === "assistant" && Array.isArray(msg.message?.content)) {
        for (const block of msg.message.content) {
          if (block.type === "text" && block.text) {
            assistantTexts.add(block.text.trim());
          }
        }
      }
    }

    return messages.filter((msg) => {
      if (msg.type === "system" && msg.subtype === "init") return false;
      if (
        msg.type !== "user" &&
        msg.type !== "assistant" &&
        msg.type !== "result"
      )
        return false;
      if (msg.type === "user" && msg.message?.content) {
        if (Array.isArray(msg.message.content)) {
          const hasOnlyToolResults = msg.message.content.every(
            (b: any) => b.type === "tool_result",
          );
          if (hasOnlyToolResults) return false;
        }
      }
      if (msg.type === "result" && msg.result) {
        if (assistantTexts.has(msg.result.trim())) return false;
      }
      return true;
    });
  }, [messages]);

  // Auto-scroll to bottom (only if user hasn't scrolled up)
  useEffect(() => {
    // A message the user just sent is always shown, even after scrolling up.
    if (displayMessages[displayMessages.length - 1]?.type === "user") {
      shouldAutoScrollRef.current = true;
      userHasScrolledRef.current = false;
    }
    // Do not move the text away while the user is selecting some of it.
    const selection = window.getSelection();
    const selecting =
      selection &&
      !selection.isCollapsed &&
      viewportRef.current?.contains(selection.anchorNode);
    if (shouldAutoScrollRef.current && viewportRef.current && !selecting) {
      viewportRef.current.scrollTo({
        top: viewportRef.current.scrollHeight,
        behavior: "smooth",
      });
    }
  }, [displayMessages]);

  // Reset auto-scroll when streaming stops
  useEffect(() => {
    if (!isStreaming) {
      shouldAutoScrollRef.current = true;
      userHasScrolledRef.current = false;
    }
  }, [isStreaming]);

  const handleScroll = () => {
    if (!viewportRef.current) return;
    const el = viewportRef.current;
    const isAtBottom =
      Math.abs(el.scrollHeight - el.scrollTop - el.clientHeight) < 50;
    if (!isAtBottom) {
      userHasScrolledRef.current = true;
      shouldAutoScrollRef.current = false;
    } else if (userHasScrolledRef.current) {
      shouldAutoScrollRef.current = true;
      userHasScrolledRef.current = false;
    }
  };

  return (
    <div
      ref={viewportRef}
      onScroll={handleScroll}
      className="chat-text absolute inset-0 overflow-y-auto scroll-smooth px-4 py-2"
    >
      {displayMessages.length === 0 && !isStreaming && (
        <div className="flex h-full items-center justify-center text-muted-foreground text-sm">
          Ask Codex about your LaTeX document...
        </div>
      )}

      {displayMessages.map((msg, idx) => (
        <MessageBubble key={idx} message={msg} toolResultMap={toolResultMap} />
      ))}
      <PermissionCard />
    </div>
  );
};

// ─── Message Bubble ───

type BubbleProps = {
  message: CodexStreamMessage;
  toolResultMap: Map<string, ContentBlock>;
};

/** The map is new with every bit of a reply. Only a message that changed, or
    whose own tool results changed, is drawn again; not the whole chat. */
function sameBubble(before: BubbleProps, after: BubbleProps) {
  if (before.message !== after.message) return false;
  const content = after.message.message?.content;
  return (
    !Array.isArray(content) ||
    content.every(
      (block) =>
        !block.id ||
        before.toolResultMap.get(block.id) ===
          after.toolResultMap.get(block.id),
    )
  );
}

const MessageBubble: FC<BubbleProps> = memo(({ message, toolResultMap }) => {
  if (message.type === "user") {
    return <UserMessage message={message} />;
  }
  if (message.type === "assistant") {
    return <AssistantMessage message={message} toolResultMap={toolResultMap} />;
  }
  if (message.type === "result") {
    return <ResultMessage message={message} />;
  }
  return null;
}, sameBubble);

// ─── User Message ───

const UserMessage: FC<{ message: CodexStreamMessage }> = ({ message }) => {
  const rawContent = message.message?.content;
  const textContent = Array.isArray(rawContent)
    ? rawContent
        .filter((b) => b.type === "text")
        .map((b) => b.text)
        .join("\n")
    : typeof rawContent === "string"
      ? rawContent
      : "";

  if (!textContent) return null;

  // Parse leading @file:line:col or ~@file:line context reference
  const contextMatch = textContent.match(/^(~?@[^\n]+)\n([\s\S]*)$/);
  const contextLabel = contextMatch?.[1] ?? null;
  const bodyText = contextMatch ? contextMatch[2] : textContent;

  // Parse error block patterns for styled rendering:
  // Lint single: "[Lint error in FILE:LINE]\n[Error: MSG]\n\nPrompt"
  // Lint multi:  "[Lint errors in FILE]\n- FILE:LINE — MSG\n...\n\nPrompt"
  // Compile:     "[Compilation errors]\n- error1\n- error2\n...\n\nPrompt"
  const lintSingleMatch = bodyText.match(
    /^\[Lint error in ([^\]]+)\]\n\[Error: ([^\]]+)\]\n\n([\s\S]*)$/,
  );
  const lintMultiMatch = bodyText.match(
    /^\[Lint errors in ([^\]]+)\]\n((?:- .+\n?)+)\n([\s\S]*)$/,
  );
  const compileErrorMatch = bodyText.match(
    /^\[Compilation errors\]\n((?:- .+\n?)+)\n([\s\S]*)$/,
  );

  // Shared error block renderer
  const renderErrorBlock = (
    title: string,
    errors: { message: string; location?: string }[],
    prompt: string,
  ) => (
    <div className="arrive-message flex w-full flex-col items-end py-1.5">
      <div className="max-w-[85%] rounded-[20px] rounded-br-md bg-muted px-3.5 py-2.5 text-foreground text-sm">
        <div className="mb-2 rounded-lg border border-red-500/20 bg-red-500/10 px-2.5 py-2">
          <div className="mb-1.5 font-medium text-red-400 text-xs">{title}</div>
          <div className="space-y-1">
            {errors.map((e, i) => (
              <div key={i} className="flex items-start gap-1.5">
                <AlertCircleIcon className="mt-0.5 size-3 shrink-0 text-red-400/70" />
                <span className="flex-1 text-foreground/80 text-xs">
                  {e.message}
                </span>
                {e.location && (
                  <span className="shrink-0 font-mono text-muted-foreground text-xs">
                    {e.location}
                  </span>
                )}
              </div>
            ))}
          </div>
        </div>
        <span className="text-muted-foreground">{prompt}</span>
      </div>
      <CopyButton text={bodyText} label="Copy message" className="mt-0.5" />
    </div>
  );

  if (lintSingleMatch) {
    const [, location, errorMsg, prompt] = lintSingleMatch;
    return renderErrorBlock(
      `Lint Error`,
      [{ message: errorMsg, location }],
      prompt,
    );
  }

  if (lintMultiMatch) {
    const [, fileName, errorLines, prompt] = lintMultiMatch;
    const errors = errorLines
      .trim()
      .split("\n")
      .map((line) => {
        const m = line.match(/^- (.+?):(\d+) — (.+)$/);
        return m
          ? { message: m[3], location: `${m[1]}:${m[2]}` }
          : { message: line.replace(/^- /, "") };
      });
    return renderErrorBlock(`Lint Errors — ${fileName}`, errors, prompt);
  }

  if (compileErrorMatch) {
    const [, errorLines, prompt] = compileErrorMatch;
    const errors = errorLines
      .trim()
      .split("\n")
      .map((line) => ({
        message: line.replace(/^- /, ""),
      }));
    return renderErrorBlock(
      `Compilation ${errors.length === 1 ? "Error" : "Errors"}`,
      errors,
      prompt,
    );
  }

  return (
    <div className="arrive-message flex w-full flex-col items-end py-1.5">
      {!!message.images?.length && (
        <div className="mb-1 flex max-w-[85%] flex-wrap justify-end gap-1.5">
          {message.images.map((url, i) => (
            <img
              key={i}
              src={url}
              alt={`Attached ${i + 1}`}
              className="h-16 w-auto max-w-40 rounded-xl border border-border object-cover"
            />
          ))}
        </div>
      )}
      <div className="chat-own max-w-[85%] rounded-[20px] rounded-br-md bg-primary px-3.5 py-2 text-primary-foreground text-sm shadow-sm [&_a]:text-primary-foreground [&_a]:underline [&_code]:bg-white/20 [&_code]:text-primary-foreground">
        {contextLabel && (
          <span className="mb-1 inline-flex items-center rounded-md bg-white/20 px-1.5 py-0.5 font-mono text-primary-foreground/90 text-xs">
            {contextLabel}
          </span>
        )}
        {contextLabel && bodyText && <br />}
        <MarkdownRenderer
          content={bodyText}
          className="prose prose-sm dark:prose-invert max-w-none [&>*:first-child]:mt-0 [&>*:last-child]:mb-0"
        />
      </div>
      <CopyButton text={bodyText} label="Copy message" className="mt-0.5" />
    </div>
  );
};

// ─── Assistant Message ───

const AssistantMessage: FC<{
  message: CodexStreamMessage;
  toolResultMap: Map<string, ContentBlock>;
}> = ({ message, toolResultMap }) => {
  const content = message.message?.content;
  if (!Array.isArray(content) || content.length === 0) return null;

  const hasRenderableContent = content.some(
    (block) =>
      (block.type === "text" && block.text) ||
      (block.type === "thinking" && block.thinking) ||
      (block.type === "tool_use" && block.id),
  );

  if (!hasRenderableContent) return null;

  const answer = content
    .filter((block) => block.type === "text" && block.text)
    .map((block) => block.text)
    .join("\n\n");

  return (
    <div className="arrive-message w-full py-1.5">
      <div className="px-1 text-foreground text-sm leading-relaxed">
        {content.map((block, idx) => {
          if (block.type === "thinking" && block.thinking) {
            return (
              <ThinkingWidget
                key={idx}
                thinking={block.thinking}
                signature={block.signature}
              />
            );
          }
          if (block.type === "text" && block.text) {
            return (
              <MarkdownRenderer
                key={idx}
                content={block.text}
                className="prose prose-sm dark:prose-invert max-w-none"
              />
            );
          }
          if (block.type === "tool_use" && block.id) {
            const result = toolResultMap.get(block.id);
            return <ToolWidget key={idx} toolUse={block} toolResult={result} />;
          }
          return null;
        })}
      </div>
      {answer && <CopyButton text={answer} label="Copy reply" />}
    </div>
  );
};

// ─── Result Message ───

const ResultMessage: FC<{ message: CodexStreamMessage }> = ({ message }) => {
  const isError = message.is_error || message.subtype === "error";
  const resultText = message.result;

  if (!resultText) return null;

  return (
    <div className="arrive-message w-full py-1.5">
      <div className="px-1 text-foreground text-sm leading-relaxed">
        {isError ? (
          <div className="rounded-lg border border-destructive/30 bg-destructive/10 px-3 py-2 text-destructive text-sm">
            {resultText}
          </div>
        ) : (
          <MarkdownRenderer
            content={resultText}
            className="prose prose-sm dark:prose-invert max-w-none"
          />
        )}
      </div>
      <CopyButton text={resultText} label="Copy reply" />
      {message.cost_usd != null && (
        <div className="mt-1 px-1 text-right text-muted-foreground text-xs">
          Cost: ${message.cost_usd.toFixed(4)}
        </div>
      )}
    </div>
  );
};
