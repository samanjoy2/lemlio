import { ChevronRightIcon } from "lucide-react";
import { AnimatePresence, motion, useReducedMotion } from "motion/react";
import { type ReactNode, useEffect, useId, useState } from "react";
import { cn } from "@/lib/utils";

/** The arrow of anything that expands. It turns down as the content opens. */
export function ExpandChevron({
  open,
  className,
}: {
  open: boolean;
  className?: string;
}) {
  return (
    <ChevronRightIcon
      aria-hidden="true"
      data-open={open}
      className={cn(
        "expand-chevron size-3.5 shrink-0 text-muted-foreground",
        className,
      )}
    />
  );
}

/** Opens and closes its content by height. Closed content is not mounted. */
export function Reveal({
  open,
  id,
  className,
  children,
}: {
  open: boolean;
  id?: string;
  className?: string;
  children: ReactNode;
}) {
  // Height changes only while opening or closing; menus and focus rings inside
  // must not be cut off afterwards.
  const [settled, setSettled] = useState(open);
  const still = useReducedMotion();
  useEffect(() => {
    if (!open) setSettled(false);
  }, [open]);
  return (
    <AnimatePresence initial={false}>
      {open && (
        <motion.div
          key="content"
          id={id}
          initial={{ height: 0, opacity: 0 }}
          animate={{ height: "auto", opacity: 1 }}
          exit={{ height: 0, opacity: 0 }}
          transition={
            still
              ? { duration: 0 }
              : {
                  height: { type: "spring", bounce: 0, duration: 0.42 },
                  opacity: { duration: 0.22, ease: "easeOut" },
                }
          }
          onAnimationComplete={() => setSettled(open)}
          className={cn(!settled && "overflow-hidden", className)}
        >
          {children}
        </motion.div>
      )}
    </AnimatePresence>
  );
}

/** A titled section that expands, in place of the browser's own `<details>`. */
export function Disclosure({
  title,
  defaultOpen = false,
  open: controlled,
  onOpenChange,
  className,
  titleClassName,
  children,
}: {
  title: ReactNode;
  defaultOpen?: boolean;
  open?: boolean;
  onOpenChange?: (open: boolean) => void;
  className?: string;
  titleClassName?: string;
  children: ReactNode;
}) {
  const id = useId();
  const [own, setOwn] = useState(defaultOpen);
  const open = controlled ?? own;
  return (
    <div className={className}>
      <button
        type="button"
        aria-expanded={open}
        aria-controls={open ? id : undefined}
        onClick={() => {
          setOwn(!open);
          onOpenChange?.(!open);
        }}
        className={cn(
          "group -mx-1.5 flex w-[calc(100%+0.75rem)] items-center gap-2 rounded-lg px-1.5 py-1 text-left outline-none transition-colors hover:bg-foreground/5 focus-visible:ring-2 focus-visible:ring-ring/50",
          titleClassName,
        )}
      >
        <ExpandChevron open={open} />
        <span className="min-w-0 flex-1">{title}</span>
      </button>
      <Reveal open={open} id={id}>
        {children}
      </Reveal>
    </div>
  );
}
