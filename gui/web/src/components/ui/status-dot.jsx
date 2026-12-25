import { cn } from "../../lib/utils.js";

// Status indicator dot: a tiny static dot for completed, a ping aura for
// pending, rose for errored, a hollow neutral ring for a step a Stop cancelled.
// Sized within a 12px frame so it lines up with surrounding text. Used in the
// step timeline and the in-thread StepsCard.
const SETTLED_DOT_CLASS = {
  completed: "bg-foreground",
  error: "bg-destructive",
  cancelled: "border border-muted-foreground",
};

export function StatusDot({ status, className }) {
  const settledClass = SETTLED_DOT_CLASS[status];
  return (
    <span
      className={cn("relative inline-flex size-3 items-center justify-center", className)}
      aria-hidden="true"
    >
      {settledClass ? (
        <span className={cn("size-1.5 rounded-full", settledClass)} />
      ) : (
        <>
          <span className="absolute inline-flex size-3 animate-ping rounded-full bg-foreground/30" />
          <span className="relative inline-flex size-1.5 rounded-full bg-foreground" />
        </>
      )}
    </span>
  );
}
